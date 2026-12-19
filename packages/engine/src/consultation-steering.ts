import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, inArray, schema, sql } from "@agenteschat/db";
import { runBrainOf } from "./brains/select";
import { deliverLive } from "./live-steer";
import type { Message } from "./messages";
import { enqueue } from "./outbox";
import { ACTIVE_RUN_STATUSES, pendingConsultationGuidanceId, queueOnRun } from "./run-inbox";
import type { AgentRun } from "./runs";
import { currentWaits, detachOf, detachWaits } from "./waits";

const { agentRuns, agents } = schema;

type RunIdentity = Pick<AgentRun, "id" | "orgId">;

/** Written and queued in the same transaction: a run that already ended cannot receive guidance. */
export async function queueConsultationGuidance(tx: Executor, recipient: RunIdentity, messageId: string) {
  const [run] = await tx
    .select()
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.orgId, recipient.orgId),
        eq(agentRuns.id, recipient.id),
        inArray(agentRuns.status, [...ACTIVE_RUN_STATUSES]),
      ),
    )
    .for("update");
  if (!run || !(await queueOnRun(tx, run.id, messageId))) return false;
  await wakeForGuidance(tx, run, messageId);
  return true;
}

/** Covers a run entering a wait just after the guidance was queued while it was running. */
export async function wakePendingConsultationGuidance(db: Database, recipient: RunIdentity) {
  await db.transaction(async (tx) => {
    const [pending] = await tx
      .select({ run: agentRuns, messageId: pendingConsultationGuidanceId })
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.orgId, recipient.orgId),
          eq(agentRuns.id, recipient.id),
          eq(agentRuns.status, "waiting_input"),
          sql`cardinality(${agentRuns.pendingMessageIds}) > 0`,
        ),
      )
      .for("update");
    if (pending?.messageId) await wakeForGuidance(tx, pending.run, pending.messageId);
  });
}

async function wakeForGuidance(tx: Executor, run: AgentRun, messageId: string) {
  if (run.status !== "waiting_input") return;
  const state = run.transcript as {
    waitingForBrain?: { code?: string; waitId?: string };
    outage?: { machineId?: string; waitId?: string };
  } | null;
  const parked = state?.waitingForBrain;
  if (run.waitingMachineId || parked || state?.outage) {
    // Plan, work and outage queues keep their place. A parked computer can try again against the same wait.
    if (parked?.code === "plan_limit" || parked?.code === "budget" || parked?.code === "usage_pause") return;
    if (parked?.code === "work_queue" || parked?.code === "busy") return;
    if (!run.waitingMachineId && !state?.outage?.machineId) return;
    const wait = parked?.waitId ?? state?.outage?.waitId;
    if (!wait) return;
    await enqueue(tx, {
      orgId: run.orgId,
      kind: "agent_run.execute",
      payload: { runId: run.id, wait },
      dedupeKey: `agent_run.execute:${run.id}:guidance:${messageId}`,
      maxAttempts: 4,
    });
    return;
  }
  const waits = await currentWaits(tx, run);
  // A consultation result can arrive later. Every other waiting card follows its own resume path.
  if (!waits.every((wait) => wait.kind === "consultation")) return;
  const detach = waits.flatMap((wait) => detachOf(wait) ?? []);
  await detachWaits(tx, run.id, detach);
}

/** Best-effort live delivery after commit. Other brains read the same inbox at their next step. */
export async function notifyConsultationGuidance(
  deps: { db: Database; pubsub?: PubSub },
  recipient: RunIdentity,
  message: Pick<Message, "id">,
) {
  if (!deps.pubsub) return;
  const [run] = await deps.db
    .select({ id: agentRuns.id, status: agentRuns.status, brain: agentRuns.brain, agentBrain: agents.brain })
    .from(agentRuns)
    .innerJoin(agents, and(eq(agents.orgId, agentRuns.orgId), eq(agents.id, agentRuns.agentId)))
    .where(
      and(
        eq(agentRuns.orgId, recipient.orgId),
        eq(agentRuns.id, recipient.id),
        eq(agentRuns.status, "running"),
        sql`${message.id}::uuid = any(${agentRuns.pendingMessageIds})`,
      ),
    );
  if (run && runBrainOf(run, { brain: run.agentBrain }) !== "model")
    await deliverLive({ db: deps.db, pubsub: deps.pubsub }, run, { messageId: message.id, urgent: false });
}
