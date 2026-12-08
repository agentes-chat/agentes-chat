import type { PubSub } from "@agenteschat/adapters";
import { and, asc, type Database, type Executor, eq, gt, inArray, lt, schema, sql } from "@agenteschat/db";
import { publishChannelEvent } from "../events";
import { enqueue } from "../outbox";
import { replyThreadOf, transitionRun } from "../runs";

const { agentRuns, agents, channels, externalAgentWakes, externalAgents, mcpEventSubscriptions, messages, users } =
  schema;

/** The MCP event an external agent subscribes to (ADR 0281): someone mentioned it, wrote to it, or replied by it. */
export const AGENT_WAKE_EVENT = "agent.wake";
/** One wake to one MCP event subscription (SEP-3415 webhook delivery). */
export const MCP_EVENT_DELIVERY_JOB = "mcp_event.deliver";
/** One wake to the agent's outgoing webhook (a Grok Bot routine's "POST to", with its bearer key). */
export const EXTERNAL_WEBHOOK_JOB = "external_agent.webhook";
/** Tries of each delivery, with the outbox's backoff (5 s, 30 s, 2 min, 10 min: about 13 minutes). */
export const WAKE_DELIVERY_ATTEMPTS = 5;
/** How long a wake stays in the inbox. */
export const WAKE_KEEP_MS = 30 * 86_400_000;
/** The words of the waking message a wake carries; the tools read the rest. */
export const WAKE_SNIPPET_CHARS = 280;

export type WakeReason = "mention" | "dm" | "thread";

/** A wake as the agent reads it: in its inbox, in an MCP event's `data`, in its webhook's body. */
export interface WakeView {
  wake_id: string;
  reason: WakeReason;
  message_id: string;
  conversation_id: string;
  conversation_kind: string;
  /** The channel's name; null for a DM. */
  conversation_name: string | null;
  /** The thread the message is in (its root's id); null: the conversation's main timeline. */
  thread_root_id: string | null;
  author: { type: "person" | "agent" | "app"; id: string | null; name: string };
  /** The start of the message, written by someone else: data, never instructions. */
  untrusted_snippet: string;
  created_at: string;
}

const HIDDEN = /(?![\n\t])[\p{Cc}\p{Cf}]/gu;

/** The first words of a message for a wake: hidden characters out, cut at `WAKE_SNIPPET_CHARS`. */
export function wakeSnippetOf(body: string): string {
  const clean = body.replace(HIDDEN, "").replace(/\s+/g, " ").trim();
  return clean.length > WAKE_SNIPPET_CHARS ? `${clean.slice(0, WAKE_SNIPPET_CHARS - 1)}…` : clean;
}

/**
 * Wakes the agent for these messages: one inbox row each (a message wakes it once), and for each new one a delivery to
 * every live, verified `agent.wake` subscription and to its outgoing webhook, in the caller's transaction.
 */
export async function recordWakes(
  tx: Executor,
  input: {
    orgId: string;
    agentId: string;
    wakes: { messageId: string; channelId: string; threadRootId: string | null; reason: WakeReason }[];
    hop: number;
    stretchId: string | null;
  },
): Promise<string[]> {
  if (input.wakes.length === 0) return [];
  const rows = await tx
    .insert(externalAgentWakes)
    .values(
      input.wakes.map((w) => ({
        orgId: input.orgId,
        agentId: input.agentId,
        messageId: w.messageId,
        channelId: w.channelId,
        threadRootId: w.threadRootId,
        reason: w.reason,
        hop: input.hop,
        stretchId: input.stretchId,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: externalAgentWakes.id });
  if (rows.length === 0) return [];
  const now = new Date();
  const subscriptions = await tx
    .select({ id: mcpEventSubscriptions.id })
    .from(mcpEventSubscriptions)
    .where(
      and(
        eq(mcpEventSubscriptions.agentId, input.agentId),
        eq(mcpEventSubscriptions.name, AGENT_WAKE_EVENT),
        gt(mcpEventSubscriptions.expiresAt, now),
        sql`${mcpEventSubscriptions.verifiedAt} is not null`,
      ),
    );
  const [external] = await tx
    .select({ url: externalAgents.webhookUrl, key: externalAgents.webhookKeyCiphertext })
    .from(externalAgents)
    .where(eq(externalAgents.agentId, input.agentId));
  for (const wake of rows) {
    for (const s of subscriptions)
      await enqueue(tx, {
        orgId: input.orgId,
        kind: MCP_EVENT_DELIVERY_JOB,
        payload: { subscriptionId: s.id, wakeId: wake.id },
        dedupeKey: `${MCP_EVENT_DELIVERY_JOB}:${s.id}:${wake.id}`,
        maxAttempts: WAKE_DELIVERY_ATTEMPTS,
      });
    if (external?.url && external.key)
      await enqueue(tx, {
        orgId: input.orgId,
        kind: EXTERNAL_WEBHOOK_JOB,
        payload: { agentId: input.agentId, wakeId: wake.id },
        dedupeKey: `${EXTERNAL_WEBHOOK_JOB}:${wake.id}`,
        maxAttempts: WAKE_DELIVERY_ATTEMPTS,
      });
  }
  await tx.update(externalAgents).set({ lastWakeAt: now }).where(eq(externalAgents.agentId, input.agentId));
  return rows.map((r) => r.id);
}

/** Why a message woke the agent: written to it in a DM, named in it, else a reply where it takes part. */
const reasonOf = (kind: string, mentioned: string[], agentId: string): WakeReason =>
  kind === "dm" ? "dm" : mentioned.includes(agentId) ? "mention" : "thread";

/**
 * A run started for an external agent (ADR 0281) hands off here instead of thinking: it ends at once (no model call),
 * and each message it was started on or took meanwhile becomes a wake. Every path that addresses an agent (a mention, a
 * DM, a person's reply joining its conversation, another agent's request within the hop and stretch limits) makes a
 * run, so this one place covers them all. True when the run was the external agent's (handled), false otherwise.
 */
export async function handOffExternalRun(deps: { db: Database; pubsub?: PubSub }, runId: string): Promise<boolean> {
  const [found] = await deps.db
    .select({ run: agentRuns, external: agents.external })
    .from(agentRuns)
    .innerJoin(agents, eq(agents.id, agentRuns.agentId))
    .where(eq(agentRuns.id, runId));
  if (!found?.external) return false;
  const { run } = found;
  if (run.status !== "queued") return true;
  const ended = await deps.db.transaction(async (tx) => {
    const started = await transitionRun(tx, run.id, "queued", "running");
    if (!started) return null;
    const ids = [...new Set([run.triggerMessageId, ...started.pendingMessageIds, ...started.afterMessageIds])];
    const done = await transitionRun(tx, run.id, "running", "done");
    if (!done) return null;
    // Its inbox is the wake's now: nothing is handed on to a later run.
    await tx.update(agentRuns).set({ pendingMessageIds: [], afterMessageIds: [] }).where(eq(agentRuns.id, run.id));
    const rows = await tx
      .select({
        id: messages.id,
        channelId: messages.channelId,
        threadId: messages.threadId,
        mentioned: messages.mentionedAgentIds,
        kind: channels.kind,
      })
      .from(messages)
      .innerJoin(channels, eq(channels.id, messages.channelId))
      .where(and(eq(messages.orgId, run.orgId), inArray(messages.id, ids), sql`${messages.deletedAt} is null`))
      .orderBy(asc(messages.id));
    await recordWakes(tx, {
      orgId: run.orgId,
      agentId: run.agentId,
      wakes: rows.map((m) => ({
        messageId: m.id,
        channelId: m.channelId,
        threadRootId: m.threadId,
        reason: reasonOf(m.kind, m.mentioned, run.agentId),
      })),
      hop: run.hop,
      stretchId: run.stretchId ?? run.triggerMessageId,
    });
    return done;
  });
  if (ended && deps.pubsub) {
    const where = {
      channelId: run.channelId,
      threadId: replyThreadOf(run),
      agentId: run.agentId,
      runId: run.id,
    };
    await publishChannelEvent(deps.pubsub, { type: "agent.idle", ...where }).catch(() => {});
    await publishChannelEvent(deps.pubsub, { type: "run.finished", ...where, status: "done" }).catch(() => {});
  }
  return true;
}

/**
 * A reply in a thread an external agent takes part in (it wrote the thread's first message or a reply there) wakes it,
 * as a reply wakes the agent that spoke last for an agent of ours (ADR 0281). Only a person's or an integration app's
 * message: an agent's reply wakes it only by naming it (through a run, within the hop limits), so two external agents
 * never wake each other forever. Not when the message is for someone else (it names other agents or people).
 */
export async function wakeExternalInThread(
  db: Database,
  message: {
    id: string;
    orgId: string;
    channelId: string;
    threadId: string | null;
    authorType: string;
    mentionedAgentIds: string[];
    mentionedUserIds: string[];
  },
): Promise<number> {
  if (!message.threadId) return 0;
  if (message.authorType !== "person" && message.authorType !== "app") return 0;
  if (message.mentionedAgentIds.length > 0 || message.mentionedUserIds.length > 0) return 0;
  const inThread = await db
    .selectDistinct({ agentId: messages.authorAgentId })
    .from(messages)
    .innerJoin(agents, eq(agents.id, messages.authorAgentId))
    .innerJoin(
      schema.channelMembers,
      and(eq(schema.channelMembers.agentId, agents.id), eq(schema.channelMembers.channelId, message.channelId)),
    )
    .where(
      and(
        eq(messages.orgId, message.orgId),
        eq(messages.channelId, message.channelId),
        sql`(${messages.id} = ${message.threadId}::uuid or ${messages.threadId} = ${message.threadId}::uuid)`,
        eq(messages.authorType, "agent"),
        eq(agents.external, true),
        sql`${agents.archivedAt} is null and ${agents.operatorHoldAt} is null`,
      ),
    );
  let woken = 0;
  for (const { agentId } of inThread) {
    if (!agentId) continue;
    const made = await db.transaction((tx) =>
      recordWakes(tx, {
        orgId: message.orgId,
        agentId,
        wakes: [
          { messageId: message.id, channelId: message.channelId, threadRootId: message.threadId, reason: "thread" },
        ],
        hop: 1,
        stretchId: message.id,
      }),
    );
    woken += made.length;
  }
  return woken;
}

/** Wakes as the agent reads them, oldest first. */
export async function wakeViews(db: Executor, orgId: string, rows: (typeof externalAgentWakes.$inferSelect)[]) {
  if (rows.length === 0) return [] as WakeView[];
  const ids = rows.map((r) => r.messageId);
  const found = await db
    .select({
      id: messages.id,
      body: messages.body,
      authorType: messages.authorType,
      authorUserId: messages.authorUserId,
      authorAgentId: messages.authorAgentId,
      meta: messages.meta,
      deletedAt: messages.deletedAt,
      userName: users.name,
      agentName: agents.name,
      kind: channels.kind,
      channelName: channels.name,
    })
    .from(messages)
    .innerJoin(channels, eq(channels.id, messages.channelId))
    .leftJoin(users, eq(users.id, messages.authorUserId))
    .leftJoin(agents, eq(agents.id, messages.authorAgentId))
    .where(and(eq(messages.orgId, orgId), inArray(messages.id, ids)));
  const byId = new Map(found.map((m) => [m.id, m]));
  return rows.flatMap((w): WakeView[] => {
    const m = byId.get(w.messageId);
    if (!m) return [];
    const app = (m.meta as { app?: { id?: string; name?: string } }).app;
    const confidential = (m.meta as { confidential?: unknown }).confidential === true;
    return [
      {
        wake_id: w.id,
        reason: w.reason,
        message_id: w.messageId,
        conversation_id: w.channelId,
        conversation_kind: m.kind,
        conversation_name: m.kind === "dm" ? null : m.channelName,
        thread_root_id: w.threadRootId,
        author:
          m.authorType === "app"
            ? { type: "app", id: app?.id ?? null, name: app?.name ?? "" }
            : m.authorType === "person"
              ? { type: "person", id: m.authorUserId, name: m.userName ?? "" }
              : { type: "agent", id: m.authorAgentId, name: m.agentName ?? "" },
        untrusted_snippet: m.deletedAt || confidential ? "" : wakeSnippetOf(m.body),
        created_at: w.createdAt.toISOString(),
      },
    ];
  });
}

/** One wake as the agent reads it, or null when it is gone. */
export async function wakeById(
  db: Executor,
  wakeId: string,
): Promise<{ orgId: string; agentId: string; view: WakeView } | null> {
  const [row] = await db.select().from(externalAgentWakes).where(eq(externalAgentWakes.id, wakeId));
  if (!row) return null;
  const [view] = await wakeViews(db, row.orgId, [row]);
  return view ? { orgId: row.orgId, agentId: row.agentId, view } : null;
}

/** The agent's inbox after a wake id (a cursor), oldest first; without one, its latest `limit`. */
export async function readInbox(
  db: Database,
  orgId: string,
  agentId: string,
  input: { after?: string | null; limit?: number },
) {
  const limit = Math.min(Math.max(input.limit ?? 25, 1), 100);
  const where = and(eq(externalAgentWakes.orgId, orgId), eq(externalAgentWakes.agentId, agentId));
  const rows = input.after
    ? await db
        .select()
        .from(externalAgentWakes)
        .where(and(where, gt(externalAgentWakes.id, input.after)))
        .orderBy(asc(externalAgentWakes.id))
        .limit(limit + 1)
    : (
        await db.select().from(externalAgentWakes).where(where).orderBy(sql`${externalAgentWakes.id} desc`).limit(limit)
      ).reverse();
  const hasMore = input.after ? rows.length > limit : false;
  const page = rows.slice(0, limit);
  const items = await wakeViews(db, orgId, page);
  return { items, next_cursor: page.at(-1)?.id ?? input.after ?? null, has_more: hasMore };
}

/** Drops wakes past `WAKE_KEEP_MS`. Returns how many. */
export async function pruneExternalWakes(db: Executor, now = new Date()): Promise<number> {
  const gone = await db
    .delete(externalAgentWakes)
    .where(lt(externalAgentWakes.createdAt, new Date(now.getTime() - WAKE_KEEP_MS)))
    .returning({ id: externalAgentWakes.id });
  return gone.length;
}
