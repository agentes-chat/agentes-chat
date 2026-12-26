import { and, desc, type Executor, eq, inArray, isNull, or, schema, sql } from "@agenteschat/db";
import { enqueue } from "../outbox";

/**
 * What a person's Pockon is told (ADR 0341): `{grantId}` with `{messageId}` (`decided`: what it asks was),
 * `{approvalId, decided}`, `{runId}` (it stopped; `since`: words that joined it when it already waited) or `{agentsAt}` (one looks different now).
 */
export const POCKON_DELIVERY_JOB = "pockon.deliver";
/** Tries of one delivery: a gadget is told now or not at all, so far fewer than an integration app's. */
export const POCKON_DELIVERY_ATTEMPTS = 4;

/**
 * A job for each connection of the person whose DM this is; `everywhere`: also of who asked an agent to call them on
 * their Pockon, since what it asks them elsewhere goes there too. `key` tells this news from the others.
 */
async function queue(
  db: Executor,
  at: { orgId: string; channelId: string },
  key: string,
  payload: Record<string, unknown>,
  everywhere = false,
) {
  const { pockonLinks: l, channelMembers: m, channels: c } = schema;
  const links = await db
    .select({ grantId: l.grantId })
    .from(l)
    .innerJoin(m, and(eq(m.channelId, at.channelId), eq(m.userId, l.userId)))
    .innerJoin(c, and(eq(c.id, m.channelId), isNull(c.archivedAt)))
    .where(and(eq(l.orgId, at.orgId), or(eq(c.kind, "dm"), everywhere ? sql`${l.reach} <> '{}'::jsonb` : undefined)));
  for (const { grantId } of links) {
    await enqueue(db, {
      orgId: at.orgId,
      kind: POCKON_DELIVERY_JOB,
      payload: { grantId, ...payload },
      dedupeKey: `${POCKON_DELIVERY_JOB}:${grantId}:${key}`,
      maxAttempts: POCKON_DELIVERY_ATTEMPTS,
    });
  }
}

/** An approval asked or decided in a DM of someone whose Pockon is connected. */
export const queuePockonApproval = (
  db: Executor,
  approval: { id: string; orgId: string; channelId: string; status: string },
  type: "approval.created" | "approval.decided",
) =>
  queue(
    db,
    approval,
    `${approval.id}:${approval.status}`,
    { approvalId: approval.id, decided: type === "approval.decided" },
    true,
  );

/** The proposal of an agent on this message was decided, here or in the app, or a newer one took its place. */
export const queuePockonProposal = (
  db: Executor,
  message: { id: string; orgId: string; channelId: string },
  state: string,
) => queue(db, message, `${message.id}:${state}`, { messageId: message.id, decided: true }, true);

/** A turn stopped or waits: a gadget that shows the agent thinking has to hear of it when no words come. */
export const queuePockonRun = (
  db: Executor,
  run: { id: string; orgId: string; channelId: string; status: string; updatedAt: Date },
) => queue(db, run, `${run.id}:${run.status}:${run.updatedAt.getTime()}`, { runId: run.id });

/** What the person said joined a turn that already waits (its provider is down): no change of state will tell it. */
export async function queuePockonWaiting(db: Executor, orgId: string, runIds: unknown, since: string) {
  if (!Array.isArray(runIds) || runIds.length === 0) return;
  const r = schema.agentRuns;
  const waiting = await db
    .select({ id: r.id, orgId: r.orgId, channelId: r.channelId })
    .from(r)
    .where(and(eq(r.orgId, orgId), inArray(r.id, runIds.map(String)), eq(r.status, "waiting_input")));
  for (const run of waiting) await queue(db, run, `${run.id}:joined:${since}`, { runId: run.id, since });
}

/** An agent looks different: each connection of the workspace is told to ask for them again. */
export async function queuePockonAgents(db: Executor, orgId: string, at: Date) {
  const l = schema.pockonLinks;
  const agentsAt = at.getTime();
  for (const { grantId } of await db.select({ grantId: l.grantId }).from(l).where(eq(l.orgId, orgId))) {
    await enqueue(db, {
      orgId,
      kind: POCKON_DELIVERY_JOB,
      payload: { grantId, agentsAt },
      dedupeKey: `${POCKON_DELIVERY_JOB}:${grantId}:agents:${agentsAt}`,
      maxAttempts: POCKON_DELIVERY_ATTEMPTS,
    });
  }
}

/** The question of an agent on this message was closed: answered, skipped, taken back or too late. */
export const queuePockonQuestion = (
  db: Executor,
  q: { messageId: string | null; orgId: string; channelId: string; status: string },
) =>
  q.messageId && q.status !== "open"
    ? queue(db, q, `${q.messageId}:closed`, { messageId: q.messageId, decided: true }, true)
    : Promise.resolve();

/** A choice card was answered, or a poll closed or voted in (`by`, whose gadget alone lets it go): its message is the one that asked. */
export async function queuePockonChoices(
  db: Executor,
  card: { id: string; orgId: string; channelId: string },
  by?: string,
) {
  const { messages: m, pockonLinks: l } = schema;
  const [linked] = await db.select({ id: l.grantId }).from(l).where(eq(l.orgId, card.orgId)).limit(1);
  if (!linked) return;
  const [message] = await db
    .select({ id: m.id })
    .from(m)
    .where(
      and(
        eq(m.orgId, card.orgId),
        eq(m.channelId, card.channelId),
        eq(m.authorType, "agent"),
        sql`${m.meta} @> ${JSON.stringify({ artifacts: [{ id: card.id }] })}::jsonb`,
      ),
    )
    .orderBy(desc(m.createdAt))
    .limit(1);
  if (message) await queuePockonCard(db, { ...card, messageId: message.id }, by ? `voted:${by}` : "closed", by);
}

/** The card of an agent on this message was decided, in part or whole (`state`), here or in the app. */
export async function queuePockonCard(
  db: Executor,
  card: { messageId: string | null; orgId: string; channelId: string },
  state: string,
  by?: string,
) {
  if (!card.messageId) return;
  await queue(
    db,
    card,
    `${card.messageId}:${state}`,
    { messageId: card.messageId, decided: true, ...(by ? { by } : {}) },
    true,
  );
}
