import { and, type Executor, eq, inArray, isNotNull, isNull, schema } from "@agenteschat/db";
import { MAX_AUTHORITY_CHAIN, UUID } from "./authority";
import { taskRequester } from "./machine-tasks";
import { getMessage, type Message } from "./messages";
import type { Notice } from "./notices";
import type { ToolContext } from "./tools/types";

const { agentConsultations, agentRuns, messages, missions, missionParticipants } = schema;

/** The open mission a run works in: its thread's, when the mission is this agent's (ADR 0029). */
export type RunMission = Pick<
  typeof missions.$inferSelect,
  "id" | "orgId" | "agentId" | "ownerId" | "machineId" | "status" | "executor" | "threadRootId" | "channelId" | "title"
>;

export async function missionOfRun(
  ctx: Pick<ToolContext, "db" | "orgId" | "agentId" | "threadRootId">,
): Promise<RunMission | null> {
  if (!/^[0-9a-f-]{36}$/i.test(ctx.threadRootId)) return null;
  const [row] = await ctx.db
    .select({
      id: missions.id,
      orgId: missions.orgId,
      agentId: missions.agentId,
      ownerId: missions.ownerId,
      machineId: missions.machineId,
      status: missions.status,
      executor: missions.executor,
      threadRootId: missions.threadRootId,
      channelId: missions.channelId,
      title: missions.title,
    })
    .from(missions)
    .where(
      and(
        eq(missions.orgId, ctx.orgId),
        eq(missions.threadRootId, ctx.threadRootId),
        inArray(missions.status, ["proposed", "active", "paused", "awaiting_close"]),
      ),
    );
  return row && row.agentId === ctx.agentId ? row : null;
}

/** Owner or `decide` in the mission. */
export async function actsInMission(db: Executor, mission: Pick<RunMission, "id" | "ownerId">, userId: string | null) {
  if (!userId) return false;
  if (mission.ownerId === userId) return true;
  const [p] = await db
    .select({ role: missionParticipants.role })
    .from(missionParticipants)
    .where(and(eq(missionParticipants.missionId, mission.id), eq(missionParticipants.userId, userId)));
  return p?.role === "decide";
}

/** What a run that doesn't act for the mission (`runActsForMission`) is told when it tries to make it act. */
export const NOT_FOR_MISSION =
  "Only the mission's owner or someone who can decide can make the mission act. Tell the person; the owner can accept their suggestion.";

function missionWake(trigger: Message, missionId: string) {
  const inbox = trigger.meta.missionInbox as { missionId?: unknown } | undefined;
  const task = trigger.meta.machineTask as { missionId?: unknown } | undefined;
  return inbox?.missionId === missionId || task?.missionId === missionId;
}

/** An answer can continue the mission's own wake, within its main session (ADR 0032). */
async function returnedToMission(db: Executor, mission: RunMission, answer: Message) {
  const seen = new Set<string>();
  let trigger: Message | undefined = answer;
  while (trigger && seen.size <= MAX_AUTHORITY_CHAIN && !seen.has(trigger.id)) {
    if (
      trigger.authorType !== "agent" ||
      trigger.authorAgentId !== mission.agentId ||
      trigger.authorUserId !== null ||
      trigger.agentRunId !== null ||
      trigger.channelId !== mission.channelId ||
      trigger.threadId !== mission.threadRootId ||
      trigger.deletedAt !== null
    )
      return false;
    if (missionWake(trigger, mission.id)) return true;

    const notice = trigger.meta.notice as Notice | undefined;
    const { consultationId, runId, kind, wake } = notice?.refs ?? {};
    if (
      notice?.kind !== "consult_reply" ||
      kind !== undefined ||
      wake !== undefined ||
      typeof consultationId !== "string" ||
      !UUID.test(consultationId) ||
      typeof runId !== "string" ||
      !UUID.test(runId)
    )
      return false;
    const [source] = await db
      .select({ trigger: messages })
      .from(agentConsultations)
      .innerJoin(
        agentRuns,
        and(eq(agentRuns.orgId, agentConsultations.orgId), eq(agentRuns.id, agentConsultations.askerRunId)),
      )
      .innerJoin(messages, and(eq(messages.orgId, agentRuns.orgId), eq(messages.id, agentRuns.triggerMessageId)))
      .where(
        and(
          eq(agentConsultations.orgId, mission.orgId),
          eq(agentConsultations.id, consultationId),
          eq(agentConsultations.askerRunId, runId),
          eq(agentConsultations.askerAgentId, mission.agentId),
          eq(agentConsultations.kind, "question"),
          eq(agentConsultations.status, "answered"),
          isNotNull(agentConsultations.answer),
          isNotNull(agentConsultations.reportedAt),
          isNull(agentConsultations.forUserId),
          eq(agentRuns.agentId, mission.agentId),
          eq(agentRuns.channelId, mission.channelId),
          eq(agentRuns.threadRootId, mission.threadRootId),
          eq(agentRuns.background, false),
        ),
      );
    seen.add(trigger.id);
    trigger = source?.trigger;
  }
  return false;
}

/**
 * A run may do the mission's work (its tools, tasks on its computer, cancel
 * its tasks) when the person behind it is the owner or decides, or when the
 * mission woke it itself or an answer returned to a run it woke.
 */
export async function runActsForMission(ctx: ToolContext, mission: RunMission): Promise<boolean> {
  const trigger = await getMessage(ctx.db, ctx.orgId, ctx.triggerMessageId);
  if (trigger?.authorAgentId === ctx.agentId && trigger.authorUserId === null && missionWake(trigger, mission.id))
    return true;
  const requester = await taskRequester(ctx);
  if (requester) return actsInMission(ctx.db, mission, requester);
  return Boolean(
    mission.status === "active" &&
      ctx.orgId === mission.orgId &&
      ctx.agentId === mission.agentId &&
      ctx.channelId === mission.channelId &&
      ctx.threadRootId === mission.threadRootId &&
      !ctx.background &&
      trigger &&
      (await returnedToMission(ctx.db, mission, trigger)),
  );
}
