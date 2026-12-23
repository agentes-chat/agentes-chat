import type { AgentMailEvent } from "@agenteschat/adapters";
import { and, type Database, eq, inArray, schema } from "@agenteschat/db";
import { adminsOf } from "../notification-producers";
import { type NotificationDeps, notify, resolveNotifications } from "../notifications";
import { recordOperatorEvent } from "../operator-events";
import { type EnqueueInput, enqueue } from "../outbox";
import { AGENT_MAIL_RECEIVED_JOB } from "./ingest";
import { emailHealth, lockWorkspaceMail, SOFT_BOUNCE } from "./limits";

const { agentMailItems } = schema;

/** What became of an email that was sent: `{ emailId, kind, permanent? }`. */
export const AGENT_MAIL_STATUS_JOB = "agent_mail.status";
/** A workspace's sending is paused since the day `since`: its admins hear once, until it is over. */
export const AGENT_MAIL_PAUSED_JOB = "agent_mail.paused";

export interface SentStatus {
  emailId: string;
  kind: "delivered" | "bounced" | "complained";
  /** A bounce for good: the mailbox doesn't exist. */
  permanent?: boolean;
}

/** The job for what the provider's webhook tells; null when nothing here needs to know. */
export function mailEventJob(event: AgentMailEvent): EnqueueInput | null {
  if (event.kind === "other") return null;
  // No workspace's job, as the other jobs of agents' email: whose it is, only its rows say.
  if (event.kind === "received" || event.kind === "held") {
    const { inboxId, emailId, kind } = event;
    return {
      orgId: null,
      kind: AGENT_MAIL_RECEIVED_JOB,
      payload: { inboxId, emailId },
      dedupeKey: `${AGENT_MAIL_RECEIVED_JOB}:${emailId}:${inboxId}:${kind}`,
    };
  }
  return {
    orgId: null,
    kind: AGENT_MAIL_STATUS_JOB,
    payload: { ...event },
    dedupeKey: `${AGENT_MAIL_STATUS_JOB}:${event.emailId}:${event.kind}`,
  };
}

/** What each state may follow: webhooks come in any order, and none goes back. */
const AFTER = {
  delivered: ["sent"],
  bounced: ["sent", "delivered"],
  complained: ["sent", "delivered", "bounced"],
} as const;

/** Writes what became of a sent email. An id no agent here sent is somebody else's: nothing. */
export async function setSentStatus(db: Database, { emailId, kind, permanent }: SentStatus, now = new Date()) {
  const [sent] = await db
    .select({ orgId: agentMailItems.orgId })
    .from(agentMailItems)
    .where(and(eq(agentMailItems.providerEmailId, emailId), eq(agentMailItems.direction, "out")));
  if (!sent) return;
  const { orgId } = sent;
  await db.transaction(async (tx) => {
    await lockWorkspaceMail(tx, orgId);
    const before = kind === "delivered" ? null : await emailHealth(tx, orgId, now);
    const [item] = await tx
      .update(agentMailItems)
      .set({ state: kind, reason: kind === "bounced" && !permanent ? SOFT_BOUNCE : null })
      .where(
        and(
          eq(agentMailItems.providerEmailId, emailId),
          eq(agentMailItems.direction, "out"),
          inArray(agentMailItems.state, [...AFTER[kind]]),
        ),
      )
      .returning();
    if (!item || kind === "delivered") return;
    await recordOperatorEvent(tx, {
      type: `mail.${kind}`,
      orgId,
      data: { agentId: item.agentId, itemId: item.id, ...(kind === "bounced" && { permanent: Boolean(permanent) }) },
    });
    if (before?.status !== "paused" && (await emailHealth(tx, orgId, now)).status === "paused")
      await enqueue(tx, pausedJob(orgId, now.toISOString().slice(0, 10), now));
  });
}

const pausedJob = (orgId: string, since: string, runAt: Date): EnqueueInput => ({
  orgId,
  kind: AGENT_MAIL_PAUSED_JOB,
  payload: { since },
  dedupeKey: `${AGENT_MAIL_PAUSED_JOB}:${orgId}:${since}:${runAt.toISOString().slice(0, 10)}`,
  runAt,
});

/** Tells the workspace's admins that its agents can't send, once a pause; looks again when it should be over. */
export async function tellMailPaused(deps: NotificationDeps, orgId: string, since: string) {
  const now = deps.now?.() ?? new Date();
  const groupKey = `mail_paused:${since}`;
  const { status, metric, rate, resumesAt } = await emailHealth(deps.db, orgId, now);
  if (status !== "paused" || !resumesAt) {
    await resolveNotifications(deps, orgId, { groupKey });
    return;
  }
  await notify(deps, {
    orgId,
    userIds: await adminsOf(deps, orgId, "configure"),
    kind: "mail_paused",
    groupKey,
    source: {},
    latest: { reason: metric ?? undefined, percent: Math.round(rate * 10_000) / 100 },
  });
  await enqueue(deps.db, pausedJob(orgId, since, resumesAt));
}
