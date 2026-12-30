import { and, type Executor, eq, inArray, ne, schema, sql } from "@agenteschat/db";
import { rootMessageId, UUID } from "../authority";
import { caches } from "../cache";
import { callAskOf } from "../notices";
import { guestHere, visitedPerson, workChannels } from "./seats";

const { agentRuns, callParticipants, calls, channels, messages } = schema;

type RunRef = { orgId: string; agentId: string; triggerMessageId: string };

/**
 * The ask said out loud in a call that a run works on: its own trigger (`call_ask`), or the one its work began with
 * when another agent's reply woke it (`consult_reply`), in the same conversation. The second counts only
 * while the call hears the agent. `askedAt`: when it was said. `meta`: the trigger's, when the caller has it: any other
 * message costs no read. `unheard`: also when the call no longer hears the agent. `later`: the second.
 */
export async function callAskBehind(
  db: Executor,
  run: RunRef,
  meta?: Record<string, unknown> | null,
  options: { unheard?: boolean } = {},
) {
  if (meta !== undefined && !callAskOf(meta) && !isReply(meta)) return null;
  const ask = await caches.callAsks.getOrLoad(`${run.orgId}:${run.triggerMessageId}`, () => follow(db, run));
  if (ask?.agentId !== run.agentId) return null;
  if (ask.later && !options.unheard && !(await callHears(db, ask.callId, run.agentId))) return null;
  return { callId: ask.callId, personId: ask.personId, askedAt: ask.askedAt, later: ask.later };
}

/**
 * Whether this work was asked before a guest who hears the call now came in: what it is on, what it found and what it
 * waits for are the conversation's, and nobody says them there. Work whose ask isn't known counts as such.
 */
export async function askedBeforeGuest(db: Executor, callId: string, run: RunRef | null, now = new Date()) {
  const [call] = await db.select({ freshAt: calls.freshAt }).from(calls).where(eq(calls.id, callId));
  if (!call?.freshAt || !(await guestHere(db, callId, now))) return false;
  const ask = run && (await callAskBehind(db, run, undefined, { unheard: true }));
  return !ask || ask.askedAt < call.freshAt;
}

/**
 * The call a run's work was asked for in, and the agent it was asked of: the run a `call_ask` woke, and any its work led
 * to, another agent's too (a consult, an answer that came back, a follow-up). Null for other work, a run that only read
 * the ask while at work on something else included.
 */
export async function callBehindRun(db: Executor, orgId: string, runId: string) {
  if (!UUID.test(runId)) return null;
  const [run] = await db
    .select({ triggerMessageId: agentRuns.triggerMessageId, background: agentRuns.background })
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, runId)));
  return run && !run.background ? callBehindMessage(db, orgId, run.triggerMessageId) : null;
}

/** The same of a message: a call's ask, or one another agent's work for it wrote. */
async function callBehindMessage(db: Executor, orgId: string, messageId: string) {
  const rootId = await rootMessageId(db, orgId, messageId);
  if (!rootId) return null;
  const [root] = await db
    .select({ agentId: messages.authorAgentId, meta: messages.meta })
    .from(messages)
    .where(and(eq(messages.orgId, orgId), eq(messages.id, rootId)));
  const callId = callAskOf(root?.meta)?.callId;
  return callId && root?.agentId ? { callId, agentId: root.agentId } : null;
}

/**
 * The direct conversation whose call this work was asked in, when the agent it was asked of only came into that call
 * (`visitedPerson`), and that conversation's own agents: this work gets nothing of it. Null for other work.
 */
export async function visitedBehindRun(db: Executor, orgId: string, runId: string) {
  const ask = await visitBehind(db, await callBehindRun(db, orgId, runId));
  if (!ask) return null;
  const [dm] = await db
    .select({ channelId: channels.id, key: channels.dmKey })
    .from(calls)
    .innerJoin(channels, eq(channels.id, calls.channelId))
    .where(eq(calls.id, ask.callId));
  if (!dm) return null;
  const agentIds = (dm.key ?? "").split("|").flatMap((p) => (p.startsWith("a:") ? [p.slice(2)] : []));
  return { channelId: dm.channelId, agentIds };
}

const visitBehind = async (db: Executor, ask: Awaited<ReturnType<typeof callBehindRun>>) =>
  ask && (await visitedPerson(db, ask.callId, ask.agentId)) ? ask : null;

/**
 * Whether a message asks for work of a visit (`visitedBehindRun`) that this run isn't on: what a run may read goes by
 * what it began with, so work of a visit shares only a run of that visit.
 */
export async function otherVisit(db: Executor, orgId: string, messageId: string, runId: string) {
  const visit = await visitBehind(db, await callBehindMessage(db, orgId, messageId));
  if (!visit) return false;
  const run = await callBehindRun(db, orgId, runId);
  return run?.callId !== visit.callId || run.agentId !== visit.agentId;
}

function isReply(meta: Record<string, unknown> | null | undefined) {
  return (meta?.notice as { kind?: unknown } | undefined)?.kind === "consult_reply";
}

async function follow(db: Executor, run: RunRef) {
  const read = async (id: string) => {
    const [m] = await db
      .select({
        agentId: messages.authorAgentId,
        channelId: messages.channelId,
        meta: messages.meta,
        at: messages.createdAt,
      })
      .from(messages)
      .where(and(eq(messages.orgId, run.orgId), eq(messages.id, id)));
    return m;
  };
  const trigger = await read(run.triggerMessageId);
  const later = isReply(trigger?.meta);
  const rootId = later ? await rootMessageId(db, run.orgId, run.triggerMessageId) : null;
  const root = later ? rootId && (await read(rootId)) : trigger;
  const ask = root ? callAskOf(root.meta) : null;
  // A notice is its agent's own; asked in another conversation, it is that one's to answer.
  if (!root || !ask || !root.agentId || root.agentId !== trigger?.agentId || root.channelId !== trigger.channelId)
    return null;
  return { ...ask, agentId: root.agentId, askedAt: root.at, later };
}

/** Whether the call can say an agent's answer now: it is live, and the agent is in it. */
export async function callHears(db: Executor, callId: string, agentId: string) {
  const [p] = await db
    .select({ state: callParticipants.state })
    .from(callParticipants)
    .innerJoin(calls, eq(calls.id, callParticipants.callId))
    .where(and(eq(callParticipants.callId, callId), eq(callParticipants.agentId, agentId), eq(calls.state, "live")));
  return p?.state === "in";
}

/**
 * Another run of the agent at work, or about to be, where work of the call goes (`workChannels`): on what the call asked,
 * or with `any`, on anything there. `personId`: only on what they asked. `later`: only one another agent's reply woke.
 */
export async function otherWork(
  db: Executor,
  run: { orgId: string; agentId: string; callId: string; runId: string },
  only: { any?: boolean; personId?: string | null; later?: boolean } = {},
): Promise<string | null> {
  const busy = await db
    .select({
      id: agentRuns.id,
      orgId: agentRuns.orgId,
      agentId: agentRuns.agentId,
      triggerMessageId: agentRuns.triggerMessageId,
    })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.orgId, run.orgId),
        eq(agentRuns.agentId, run.agentId),
        inArray(agentRuns.channelId, await workChannels(db, run.callId, run.agentId)),
        ne(agentRuns.id, run.runId),
        inArray(agentRuns.status, ["queued", "running"]),
      ),
    )
    .orderBy(sql`${agentRuns.createdAt} desc`)
    .limit(20);
  for (const r of busy) {
    if (only.any) return r.id;
    const ask = await callAskBehind(db, r);
    if (ask?.callId !== run.callId || (only.later && !ask.later)) continue;
    if (only.personId === undefined || ask.personId === only.personId) return r.id;
  }
  return null;
}
