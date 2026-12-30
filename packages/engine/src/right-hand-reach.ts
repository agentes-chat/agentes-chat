import type { Executor } from "@agenteschat/db";
import {
  actsForNobody,
  cameFromRun,
  messageRoot,
  messagesAsked,
  noticedWorkRuns,
  type RunAuthority,
  returnsTo,
  runAuthorityById,
  runChain,
  watchFed,
  writtenInto,
} from "./authority";
import { callAskBehind } from "./calls/asked";
import { guestHere } from "./calls/seats";
import { forwardedOf } from "./forwarded";
import { asksAsPerson } from "./message-origin";
import { callAskOf } from "./notices";
import { passedOnAsks } from "./reply-policy";
import { personBehindCall, routineCreatorOf } from "./requester";
import { isRightHandId, rightHandAwayRun, rightHandReader, routineCreatorReader } from "./right-hand";
import { askedOfRuns } from "./run-inbox";
import { outsideText } from "./tools/run-policy";
import type { ToolContext } from "./tools/types";

/**
 * What the right hand may do in a run (ADR 0137, addendum of 2026-12-29): what the person it works for may do, now. It
 * works for whoever talks to it, so "was this given to the agent?" is no question for it. Its tools ask this instead.
 */
export interface RightHandReach {
  /** The person behind the run, else the creator of the routine whose own run it is. */
  personId: string;
  /** It works in their own conversation with it, or on a routine only they read (`rightHandReader`). */
  alone: boolean;
  /**
   * All that person may use is its to use. Only alone with them, for what they asked in their own words, while nobody
   * else hears the answer. Else it keeps what was given to it as to any agent.
   */
  full: boolean;
}

/** `RightHandReach` of a run, read at each use and never kept; null for any other agent, and when it works for nobody. */
export async function rightHandReach(
  db: Executor,
  run: { orgId: string; agentId: string; runId: string },
  given?: RunAuthority,
): Promise<RightHandReach | null> {
  if (!(await isRightHandId(db, run.orgId, run.agentId))) return null;
  const authority = given ?? (await runAuthorityById(db, run.orgId, run.runId));
  const personId = authority.personId ?? (actsForNobody(authority) ? null : routineCreatorOf(authority));
  if (!personId) return null;
  if (await rightHandAwayRun(db, run)) return { personId, alone: false, full: false };
  // A routine's own run is on what its creator asked only if they wrote it (`RoutineBrief.ownWords`): a run on words
  // passed on may set one up or change it too. Nor when text from outside is its work.
  const full =
    authority.kind === "person"
      ? await askedByThem(db, run, personId)
      : authority.brief?.ownWords === true &&
        !outsideText(authority) &&
        (await routineCreatorReader(db, run.orgId, run.agentId, run.runId)) === personId;
  return { personId, alone: true, full };
}

type Asked = Awaited<ReturnType<typeof messagesAsked>>[number];

/**
 * Whether everything the run and the ones it goes on from were asked is `personId`'s own, theirs alone to hear. What
 * reached one of them counts with the runs behind it in turn: work that comes back brings what it was asked.
 */
async function askedByThem(db: Executor, run: { orgId: string; agentId: string; runId: string }, personId: string) {
  const { orgId, agentId } = run;
  const runs = new Set<string>();
  const own = new Set<string>();
  const asked = new Map<string, Asked>();
  for (let from = [run.runId]; from.length > 0; ) {
    const chains = await Promise.all(from.map((id) => runChain(db, orgId, id)));
    if (chains.includes(null)) return false;
    const found = [...new Set(chains.flatMap((chain) => chain?.runIds ?? []))].filter((id) => !runs.has(id));
    for (const id of found) runs.add(id);
    const [read, joined] = await Promise.all([askedOfRuns(db, orgId, agentId, found), writtenInto(db, orgId, found)]);
    for (const id of read.own) own.add(id);
    const fresh = [...read.asked, ...joined].filter((m) => !asked.has(m.id));
    for (const m of fresh) asked.set(m.id, m);
    const behind = await Promise.all(fresh.map((m) => behindMessage(db, orgId, m)));
    for (const m of behind.flatMap((b) => b.asks)) asked.set(m.id, m);
    from = [...new Set(behind.flatMap((b) => b.runIds))].filter((id) => !runs.has(id));
  }
  for (const m of asked.values()) if (!(await theirs(db, orgId, m, personId, own))) return false;
  return true;
}

/**
 * The runs a message goes on from, and the messages it quotes. One about a long work names no run: every run of the work
 * counts, the ones Continuar started too, and at its end what was passed on to it (`followUpWork`).
 */
async function behindMessage(db: Executor, orgId: string, m: Asked): Promise<{ runIds: string[]; asks: Asked[] }> {
  if (m.authorType === "person") return { runIds: [], asks: [] };
  const passedOn = passedOnAsks(m);
  const [from, works, asks] = await Promise.all([
    cameFromRun(db, orgId, m),
    noticedWorkRuns(db, orgId, m.meta),
    passedOn.length > 0 ? messagesAsked(db, orgId, passedOn) : [],
  ]);
  return { runIds: from ? [from, ...works] : works, asks };
}

/**
 * Whether a message asks in `personId`'s own words (`asksAsPerson`), or brings back work that began with them. Not one
 * they passed on, from another chat or from here: someone else wrote it. Nor what came of a page they watch, words from
 * outside another agent, GitHub or a meeting brings, or what they said in a call somebody outside this conversation
 * hears. `own`: the right hand's own runs among those behind, whose work coming back is read on the way.
 */
async function theirs(db: Executor, orgId: string, m: Asked, personId: string, own: Set<string>): Promise<boolean> {
  if (m.authorType === "person") return m.authorUserId === personId && asksAsPerson(m) && !forwardedOf(m.meta);
  const itsOwn = own.has(returnsTo(m.meta) ?? m.agentRunId ?? "");
  // Their 👍 is theirs whatever the agent's question quoted.
  const pressed = (m.meta.notice as { kind?: unknown } | undefined)?.kind === "thumbs_up";
  if (m.meta.readOutside === true && !itsOwn && !pressed) return false;
  const root = await messageRoot(db, orgId, m.id);
  if (root.kind !== "person" || root.personId !== personId) return false;
  if (root.relayed || root.apart || root.answerOnly) return false;
  const call = callAskOf(m.meta);
  return !call || !(await guestHere(db, call.callId, new Date()));
}

/**
 * Who the right hand works for in this run, and whether they alone get its answer: only they read it
 * (`rightHandReader`), and it isn't said aloud where a guest of the call or an outside meeting hears it. Null for any
 * other agent, and for a run nobody is behind or that text from outside started. What only that person may see needs
 * `alone`.
 */
export async function lodiReach(
  ctx: Pick<ToolContext, "orgId" | "agentId" | "channelId" | "runId" | "triggerMessageId"> & { db: Executor },
): Promise<{ personId: string; alone: boolean } | null> {
  if (!(await isRightHandId(ctx.db, ctx.orgId, ctx.agentId))) return null;
  const authority = await runAuthorityById(ctx.db, ctx.orgId, ctx.runId);
  if (outsideText(authority) || watchFed(authority)) return null;
  const reader = await rightHandReader(ctx);
  if (!reader) {
    const personId = await personBehindCall(ctx);
    return personId ? { personId, alone: false } : null;
  }
  const ask = await callAskBehind(ctx.db, ctx);
  const heard =
    (authority.kind === "person" && authority.apart === true) ||
    (ask !== null && (await guestHere(ctx.db, ask.callId, new Date())));
  return { personId: reader, alone: !heard };
}
