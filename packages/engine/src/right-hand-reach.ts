import type { Executor } from "@agenteschat/db";
import {
  actsForNobody,
  messageRoot,
  messagesAsked,
  type RunAuthority,
  returnsTo,
  rootMessageId,
  runAuthorityById,
  runChain,
  runTrigger,
  writtenInto,
} from "./authority";
import { guestHere } from "./calls/seats";
import { forwardedOf } from "./forwarded";
import { asksAsPerson } from "./message-origin";
import { callAskOf } from "./notices";
import { routineCreatorOf } from "./requester";
import { isRightHandId, rightHandAwayRun, routineCreatorReader } from "./right-hand";
import { askedBeside } from "./run-inbox";
import { outsideText } from "./tools/run-policy";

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
  // A routine's own run: only its creator sets what it does (`updateRoutine`), unless text from outside is its work.
  const full =
    authority.kind === "person"
      ? await askedByThem(db, run, personId)
      : !outsideText(authority) && (await routineCreatorReader(db, run.orgId, run.agentId, run.runId)) === personId;
  return { personId, alone: true, full };
}

type Asked = Awaited<ReturnType<typeof writtenInto>>[number];

/** Whether everything the run and the ones it goes on from were asked is `personId`'s own, theirs alone to hear. */
async function askedByThem(db: Executor, run: { orgId: string; agentId: string; runId: string }, personId: string) {
  const { orgId, agentId } = run;
  const [trigger, chain] = await Promise.all([runTrigger(db, orgId, run.runId), runChain(db, orgId, run.runId)]);
  if (!trigger || !chain) return false;
  const [first] = await messagesAsked(db, orgId, [trigger.triggerMessageId]);
  if (!first) return false;
  const joined = await writtenInto(db, orgId, chain.runIds);
  const { own, beside } = await askedBeside(db, orgId, agentId, chain.runIds);
  for (const m of [first, ...joined, ...beside]) if (!(await theirs(db, orgId, m, personId, own))) return false;
  return true;
}

/**
 * Whether a message asks in `personId`'s own words (`asksAsPerson`), or goes on from one that does. Not one they passed
 * on, from another chat or from here: someone else wrote it. Nor what came of a page they watch, words from outside
 * another agent, GitHub or a meeting brings, or what they said in a call somebody outside this conversation hears.
 * `own`: the right hand's own runs of the chain, whose work coming back is read on the way.
 */
async function theirs(db: Executor, orgId: string, m: Asked, personId: string, own: string[]): Promise<boolean> {
  if (m.authorType === "person") return m.authorUserId === personId && asksAsPerson(m) && !forwardedOf(m.meta);
  const itsOwn = own.includes(returnsTo(m.meta) ?? m.agentRunId ?? "");
  // Their 👍 is theirs whatever the agent's question quoted.
  const pressed = (m.meta.notice as { kind?: unknown } | undefined)?.kind === "thumbs_up";
  if (m.meta.readOutside === true && !itsOwn && !pressed) return false;
  const root = await messageRoot(db, orgId, m.id);
  if (root.kind !== "person" || root.personId !== personId) return false;
  if (root.relayed || root.apart || root.answerOnly) return false;
  const began = await rootMessageId(db, orgId, m.id);
  if (began !== m.id) {
    const [asked] = began ? await messagesAsked(db, orgId, [began]) : [];
    return !!asked && theirs(db, orgId, asked, personId, own);
  }
  const call = callAskOf(m.meta);
  return !call || !(await guestHere(db, call.callId, new Date()));
}
