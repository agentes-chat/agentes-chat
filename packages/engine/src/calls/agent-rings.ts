import { and, desc, type Executor, eq, gte, isNotNull, isNull, or, schema, sql } from "@agenteschat/db";
import { plainLine } from "@agenteschat/ui/markdown";
import { type AgentOwnerFields, agentOwnerIds } from "../audience";
import { recordAudit } from "../audit";
import { fedByRoutine, rootMessageId, runAuthorityById } from "../authority";
import { autonomySettings } from "../autonomy-settings";
import { signatureOf } from "../brakes";
import { dmOrigin, personNames, plainName, textNames } from "../chat-tools";
import { threadIsConfidential } from "../confidential";
import { answersAgentsOnly } from "../consultations";
import { safeZone, zoneOf } from "../context";
import { zonedParts, zonedTimeForward } from "../cron";
import { openPersonAgentDm, personAgentDmKey } from "../dms";
import { ConflictError, ForbiddenError, NotFoundError } from "../errors";
import { publishMessageCreated } from "../events";
import { splitAtRule } from "../format";
import { ownTypedSql } from "../message-origin";
import { noticeCategoryOn, noticeOn, readNoticePrefs } from "../notice-prefs";
import { getMembership } from "../organizations";
import { enqueue } from "../outbox";
import { runReadOutsideById } from "../outside";
import { pushTargets } from "../push";
import { routineCreatorOf } from "../requester";
import { outsideText } from "../tools/run-policy";
import { callAnswer, spokenPart } from "./bridge";
import {
  agentCallsOn,
  CALL_SWEEP_JOB,
  type CallsDeps,
  callRoomTitle,
  EMPTY_GRACE_MS,
  endCall,
  personName,
  publishCall,
  requireAgentCaller,
  requireCaller,
  ring as ringPerson,
  seatAgent,
  voiceAgent,
} from "./calls";
import { agentRingLine, writeAgentWords } from "./missed-line";
import { JOIN_GRACE_MS, present } from "./seats";
import { phoneJoinsCalls } from "./types";
import { type VoiceAiDeps, voiceAi } from "./voice-ai";

/**
 * An agent calls a person (ADR 0298): always in their own direct conversation, rung once the agent is really in the
 * call, and only when they asked for it in words the server finds, or for something the agent says can't wait.
 */

const { agentRuns, agents, calls, callParticipants, channels, messages, organizationMembers, routines, users } = schema;

type AgentRing = schema.AgentRing;

/** What a ring says of why, at most: one line of a locked screen. */
export const RING_REASON_CHARS = 80;
/** How long someone's words asking for a call hold. */
const ASKED_MS = 7 * 24 * 3600_000;
/** ponytail: their newest lines in those days; one buried under more than this is asked for again. */
const ASKED_LINES = 500;
/** Rings a day for each person, from every agent of every workspace: all of them, and the ones they didn't ask for. */
const DAY_RINGS = 10;
const UNASKED_RINGS = 3;
/** Rings a day for each routine that calls its creator. */
const ROUTINE_RINGS = 3;
/** The person's night, on their own clock: one ring they didn't ask for, and only an urgent one. */
const NIGHT = { from: 22, to: 8 };

/**
 * Why nobody was rung. `may_not`: this agent may not call them from this work. `not_asked`: nobody typed or said those
 * words, or outside text feeds a routine that doesn't say to call. `together`: they are in a call with the agent now.
 * `off`: agents call nobody here. `person_off`, `agent_off`: they, or who manages the agent, turned off the calls
 * nobody asked for. `no_device`: nothing of theirs can ring. `busy`: in a call, or being rung. `already`: called about
 * this once (whatever came of it). `night`, `urgent_limit`, `day_limit`: as the limits above. `no_ai`: the agent's own
 * AI can't answer them now. `voice_limit`: the workspace's voice time is used up. `failed`: the voice service didn't
 * take the call.
 */
export type NotCalled =
  | "may_not"
  | "not_asked"
  | "together"
  | "off"
  | "person_off"
  | "agent_off"
  | "no_device"
  | "busy"
  | "already"
  | "night"
  | "urgent_limit"
  | "day_limit"
  | "no_ai"
  | "voice_limit"
  | "failed";

/** `left`: the message is in the agent's conversation with them, so there is nothing more to send. */
export type AgentCall = { called: true; callId: string } | { called: false; why: NotCalled; left: boolean };

/** What a call rests on: who asked for it (null: urgent), in which words of theirs, and what it is about. */
type Ground = Pick<AgentRing, "askedBy" | "matter"> & { words?: string; firing?: string };

type Run = typeof agentRuns.$inferSelect;

const nowOf = (deps: Pick<CallsDeps, "now">) => deps.now?.() ?? new Date();

/** Words as they are compared: whatever their case, accents and punctuation. */
const wordsOf = (text: string) =>
  plainName(text)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const holds = (text: string, words: string) => {
  const asked = wordsOf(words);
  return asked.length > 2 && wordsOf(text).includes(asked);
};

/**
 * The newest message where `userId` typed those words to this agent, here or in their direct conversation, or said them
 * to it in a call. Never what came forwarded, by email or through a connection that only sends, nor what was said in an
 * outside meeting.
 */
async function askedIn(db: Executor, run: Run, userId: string, words: string, now: Date) {
  const heard = sql`${messages.meta}->'notice'->'refs'`;
  const rows = await db
    .select({
      id: messages.id,
      typed: messages.authorUserId,
      body: messages.body,
      said: sql<string>`${heard}->>'words'`,
    })
    .from(messages)
    .innerJoin(channels, eq(channels.id, messages.channelId))
    .where(
      and(
        eq(messages.orgId, run.orgId),
        eq(channels.orgId, run.orgId),
        or(eq(channels.id, run.channelId), eq(channels.dmKey, personAgentDmKey(userId, run.agentId))),
        gte(messages.createdAt, new Date(now.getTime() - ASKED_MS)),
        isNull(messages.deletedAt),
        or(
          and(eq(messages.authorUserId, userId), ownTypedSql()),
          and(
            eq(messages.authorAgentId, run.agentId),
            sql`${messages.meta}->'notice'->>'kind' = 'call_ask' and ${heard}->>'personId' = ${userId}
              and coalesce(${messages.meta}->>'readOutside', '') <> 'true'`,
          ),
        ),
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(ASKED_LINES);
  const said = rows.map((r) => ({ id: r.id, text: r.typed ? r.body : (r.said ?? "") }));
  return said.find((m) => holds(m.text, words)) ?? null;
}

/**
 * Whether this work may call this person, and on what ground. The person it works for, asked or urgent; anyone else only
 * when that person asked in their own words, which name whom once the work read something from outside. A routine calls
 * its creator alone, and work nobody asked for its agent's owner. What an outside app's message or an email started,
 * or is in a confidential thread, calls nobody.
 */
async function groundOf(
  db: CallsDeps["db"],
  run: Run,
  agent: AgentOwnerFields,
  person: { id: string; name: string; handle: string | null },
  input: { reason: string; askedWords?: string | undefined },
  now: Date,
): Promise<Ground | "may_not" | "not_asked"> {
  if (await answersAgentsOnly(db, run.orgId, run.id)) return "may_not";
  // Its words are read whole in that thread alone (ADR 0190): neither a ring nor a voice carries them out.
  if (await threadIsConfidential(db, run.orgId, run.threadRootId)) return "may_not";
  const authority = await runAuthorityById(db, run.orgId, run.id);
  if (authority.kind === "unattended" && authority.reason === "app") return "may_not";
  const words = input.askedWords?.trim();
  if (authority.kind !== "person" && fedByRoutine(authority)) {
    const { brief } = authority;
    if (!brief || routineCreatorOf(authority) !== person.id) return "may_not";
    const about = { matter: `routine:${brief.routineId}`, firing: brief.routineRunId };
    // Whoever writes to its webhook or mailbox could write that something is urgent: only its own words call then.
    if (!words) return outsideText(authority) ? "not_asked" : { askedBy: null, ...about };
    const [routine] = await db
      .select({ prompt: routines.prompt })
      .from(routines)
      .where(and(eq(routines.orgId, run.orgId), eq(routines.id, brief.routineId)));
    return routine && holds(routine.prompt, words) ? { askedBy: person.id, words, ...about } : "not_asked";
  }
  const asker =
    authority.personId ?? (await agentOwnerIds(db, run.orgId, agent)).find((id) => id === person.id) ?? null;
  if (!asker || !(await getMembership(db, asker, run.orgId))) return "may_not";
  if (!words) {
    // Relayed by a program or from another chat, it may be anyone who says it is urgent.
    if (asker !== person.id || (authority.kind === "person" && authority.relayed)) return "may_not";
    const root = await rootMessageId(db, run.orgId, run.triggerMessageId);
    return { askedBy: null, matter: root ?? `reason:${signatureOf(input.reason)?.key ?? input.reason}` };
  }
  const said = await askedIn(db, run, asker, words, now);
  if (!said) return "not_asked";
  if (asker === person.id) return { askedBy: asker, words, matter: said.id };
  const named = textNames(said.text, personNames(person));
  return named || !(await runReadOutsideById(db, run.orgId, run.id))
    ? { askedBy: asker, matter: said.id }
    : "not_asked";
}

/** When the person's day began on their clock, and their night when it is night there. */
function dayOf(now: Date, zone: string) {
  const { year, month, day, hour } = zonedParts(now, zone);
  const at = (d: Date, h: number) =>
    zonedTimeForward(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), h, 0, zone) ?? now;
  const today = Date.UTC(year, month - 1, day);
  const evening = hour >= NIGHT.from ? today : hour < NIGHT.to ? today - 24 * 3600_000 : null;
  return {
    since: at(new Date(today), 0),
    night: evening === null ? null : at(new Date(evening), NIGHT.from),
  };
}

/** Why this person isn't rung now, whichever agent of whichever workspace of theirs asks; null: they may be. */
async function heldBack(
  db: Executor,
  ground: Ground,
  personId: string,
  agentId: string,
  zone: string,
  now: Date,
): Promise<NotCalled | null> {
  const [there] = await db
    .select({
      agentToo: sql<boolean>`exists (select 1 from call_participants a
        where a.call_id = ${calls.id} and a.agent_id = ${agentId} and a.state in ('joining', 'in'))`,
      state: callParticipants.state,
    })
    .from(callParticipants)
    .innerJoin(calls, and(eq(calls.id, callParticipants.callId), eq(calls.state, "live")))
    .where(
      and(
        eq(callParticipants.userId, personId),
        or(eq(callParticipants.state, "ringing"), present(now, JOIN_GRACE_MS)),
      ),
    )
    .orderBy(desc(sql`${callParticipants.state} = 'in'`));
  if (there) return there.agentToo && there.state !== "ringing" ? "together" : "busy";
  const { since, night } = dayOf(now, zone);
  const back = night && night < since ? night : since;
  const about = sql`${calls.agentRing}->>'personId' = ${personId}`;
  const rows = await db
    .select({ ring: calls.agentRing, at: calls.startedAt, state: calls.state, seat: callParticipants.state })
    .from(calls)
    .leftJoin(callParticipants, and(eq(callParticipants.callId, calls.id), eq(callParticipants.userId, personId)))
    .where(
      and(
        isNotNull(calls.agentRing),
        about,
        or(gte(calls.startedAt, back), sql`${calls.agentRing}->>'matter' = ${ground.matter}`),
      ),
    );
  // An agent is on its way in to ring them.
  if (rows.some((r) => r.state === "live")) return "busy";
  const rung = rows.flatMap((r) => (r.ring?.rungAt ? [{ ...r, ring: r.ring }] : []));
  const today = rung.filter((r) => r.at >= since);
  const same = rung.filter((r) => r.ring.matter === ground.matter);
  if (ground.firing) {
    const sameDay = today.filter((r) => r.ring.matter === ground.matter);
    if (same.some((r) => r.ring.firing === ground.firing) || sameDay.some((r) => r.seat === "declined"))
      return "already";
    if (sameDay.length >= ROUTINE_RINGS) return "day_limit";
  } else if (same.length) return "already";
  const unasked = (r: { ring: AgentRing }) => r.ring.askedBy !== personId;
  if (ground.askedBy !== personId) {
    if (night && (ground.askedBy || rung.some((r) => r.at >= night && unasked(r)))) return "night";
    if (today.filter(unasked).length >= UNASKED_RINGS) return "urgent_limit";
  }
  return today.length >= DAY_RINGS ? "day_limit" : null;
}

/** Whether a device of theirs can ring: the app open somewhere, or a browser or phone that takes a call's push. */
async function canRing(deps: CallsDeps, orgId: string, userId: string, now: Date) {
  if (noticeOn(await readNoticePrefs(deps.db, orgId, userId), { kind: "call_incoming", waiting: true })) {
    const { phones, browsers } = await pushTargets(deps.db, userId, now);
    if (browsers.length || phones.some((d) => phoneJoinsCalls(d.appVersion))) return true;
  }
  if (!deps.presence) return false;
  const theirs = await deps.db
    .select({ orgId: organizationMembers.orgId })
    .from(organizationMembers)
    .where(eq(organizationMembers.userId, userId));
  for (const { orgId: id } of theirs)
    if ((await deps.presence.online(id).catch(() => [] as string[])).includes(userId)) return true;
  return false;
}

/**
 * The agent of a run calls a person. `askedWords`: the words that asked for the call, as they were typed or said;
 * absent, the agent says it is urgent. `reason` shows on the ring; `message` is what the agent says first, the part
 * under a line of only `---` written instead. Answers once the agent is on its way into the call: the ring starts when
 * it is in (`followAgentRing`), and a ring nobody answers leaves the message by itself. Not called for a limit, the hour
 * or the state of things, the message is left at once (`left`).
 */
export async function startAgentCall(
  deps: VoiceAiDeps,
  input: {
    orgId: string;
    runId: string;
    personId: string;
    reason: string;
    message: string;
    askedWords?: string | undefined;
  },
): Promise<AgentCall> {
  const { db } = deps;
  const { orgId, personId } = input;
  const now = nowOf(deps);
  const refused = (why: NotCalled): AgentCall => ({ called: false, why, left: false });
  const [row] = await db
    .select({ run: agentRuns, agent: agents })
    .from(agentRuns)
    .innerJoin(agents, eq(agents.id, agentRuns.agentId))
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, input.runId)));
  const [person] = await db
    .select({ id: users.id, name: users.name, handle: organizationMembers.handle })
    .from(users)
    .innerJoin(organizationMembers, eq(organizationMembers.userId, users.id))
    .where(and(eq(organizationMembers.orgId, orgId), eq(users.id, personId)));
  if (!row || !person || !(await getMembership(db, personId, orgId))) return refused("may_not");
  const { run, agent } = row;
  const reason = plainLine(input.reason, RING_REASON_CHARS);
  const ground = await groundOf(db, run, agent, person, { ...input, reason }, now);
  if (typeof ground === "string") return refused(ground);

  const channel = await openPersonAgentDm(db, orgId, personId, agent.id);
  try {
    const { membership } = await requireCaller(db, personId, orgId, channel.id);
    await requireAgentCaller(deps, channel, membership, personId, agent.id);
  } catch (error) {
    // Whoever may not call this agent isn't called by it.
    if (error instanceof ForbiddenError || error instanceof NotFoundError || error instanceof ConflictError)
      return refused("may_not");
    throw error;
  }

  const byUserId = ground.askedBy === personId ? null : ground.askedBy;
  const ring: AgentRing = {
    personId,
    reason,
    message: input.message.trim(),
    ...ground,
    runId: run.id,
    meta: {
      agentDm: dmOrigin(run, byUserId),
      ...((await runReadOutsideById(db, orgId, run.id)) ? { readOutside: true } : {}),
    },
  };
  const leave = async (why: NotCalled): Promise<AgentCall> => {
    if (why === "together") return refused(why);
    const view = await writeAgentWords(db, { orgId, channelId: channel.id, agentId: agent.id }, ring);
    if (deps.pubsub) await publishMessageCreated(deps.pubsub, view);
    deps.wake?.();
    return { called: false, why, left: true };
  };

  if (!(await agentCallsOn(deps, orgId))) return leave("off");
  if (ground.askedBy !== personId && !noticeCategoryOn(await readNoticePrefs(db, orgId, personId), "agentCalls"))
    return leave("person_off");
  if (!ground.askedBy && !autonomySettings(agent.autonomyBrakes).callPeople) return leave("agent_off");
  const zone = safeZone(await zoneOf(db, orgId, personId));
  const held = await heldBack(db, ground, personId, agent.id, zone, now);
  if (held) return leave(held);
  if (!(await canRing(deps, orgId, personId, now))) return leave("no_device");
  const id = crypto.randomUUID();
  if (!(await voiceAi(deps, { id, orgId, channelId: channel.id }, agent.id, personId, true)).on) return leave("no_ai");

  try {
    await deps.voice.createCall({ callId: id, orgId, kind: "dm", title: await callRoomTitle(db, channel) });
  } catch {
    return leave("failed");
  }
  const call = await db.transaction(async (tx) => {
    // Two agents at once, of any workspace: one rings, the other finds them being called.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`agent-ring:${personId}`}))`);
    const late = await heldBack(tx, ground, personId, agent.id, zone, now);
    if (late) return late;
    const [fresh] = await tx
      .insert(calls)
      .values({
        id,
        orgId,
        channelId: channel.id,
        startedByAgentId: agent.id,
        startedAt: now,
        lastActivityAt: now,
        agentRing: ring,
      })
      .onConflictDoNothing()
      .returning();
    return fresh ?? "busy";
  });
  // Nobody comes into the room made for it, which closes by itself.
  if (typeof call === "string") return leave(call);
  // The agent isn't in by then: the sweep ends the call, and the message is left.
  await enqueue(db, {
    orgId: null,
    kind: CALL_SWEEP_JOB,
    payload: {},
    dedupeKey: `${CALL_SWEEP_JOB}:${id}`,
    runAt: new Date(now.getTime() + EMPTY_GRACE_MS + 1000),
  });
  await seatAgent(deps, call, agent.id, personId);
  try {
    await voiceAgent(deps, call, agent, personId);
  } catch {
    // It ended with the agent gone (`agentGone`), which left the message.
    return { called: false, why: "failed", left: true };
  }
  await followAgentRing(deps, id);
  const [after] = await db.select({ state: calls.state }).from(calls).where(eq(calls.id, id));
  return after?.state === "live" ? { called: true, callId: id } : { called: false, why: "voice_limit", left: true };
}

/** Marks how far an agent's call got, once: null when it was marked before, or the call is over. */
async function reached(db: Executor, callId: string, step: "rungAt" | "saidAt", now: Date) {
  const [call] = await db
    .update(calls)
    .set({ agentRing: sql`${calls.agentRing} || ${JSON.stringify({ [step]: now.toISOString() })}::jsonb` })
    .where(and(eq(calls.id, callId), eq(calls.state, "live"), sql`${calls.agentRing}->>${step} is null`))
    .returning();
  return call ?? null;
}

/**
 * The next step of a call an agent started, as someone comes into it: the agent in, the person rings; the person in with
 * it, its first words are said. Each once, whichever word of an arrival comes first. An agent whose workspace has no
 * voice time left rings nobody: the call ends and leaves its message.
 */
export async function followAgentRing(deps: CallsDeps, callId: string): Promise<void> {
  const { db } = deps;
  const now = nowOf(deps);
  const [call] = await db.select().from(calls).where(eq(calls.id, callId));
  const agentId = call?.startedByAgentId;
  const ring = call?.agentRing;
  if (call?.state !== "live" || !agentId || !ring || ring.saidAt) return;
  const seats = await db.select().from(callParticipants).where(eq(callParticipants.callId, callId));
  const agent = seats.find((s) => s.agentId === agentId);
  const person = seats.find((s) => s.userId === ring.personId);
  if (agent?.state !== "in") return;
  if (!person) {
    if (agent.voice === "capped") {
      await endCall(deps, callId, "empty");
      return;
    }
    const [channel] = await db.select().from(channels).where(eq(channels.id, call.channelId));
    const rung = channel && (await reached(db, callId, "rungAt", now));
    if (!rung) return;
    await ringPerson(
      deps,
      rung,
      channel,
      ring.personId,
      { kind: "agent", id: agentId },
      false,
      await agentRingLine(db, ring),
    );
    await publishCall(deps, rung, "call.started");
    await recordAudit(db, {
      orgId: call.orgId,
      actor: { type: "agent", id: agentId },
      action: "call.agent_rang",
      target: { type: "call", id: callId },
      runId: ring.runId,
      channelId: call.channelId,
      onBehalfOfUserId: ring.askedBy,
      details: { toUserId: ring.personId, urgent: ring.askedBy === null },
    });
    return;
  }
  if (person.state !== "in" || !(await reached(db, callId, "saidAt", now))) return;
  const { say, post } = await callAnswer(db, { callId, agentId, text: ring.message, confidential: false, keep: false });
  const at = { orgId: call.orgId, channelId: call.channelId, agentId };
  const write = async (text: string) => {
    const view = await writeAgentWords(db, at, { ...ring, message: text });
    if (deps.pubsub) await publishMessageCreated(deps.pubsub, view);
  };
  const [{ voiceId } = { voiceId: null }] = await db
    .select({ voiceId: agents.voiceId })
    .from(agents)
    .where(eq(agents.id, agentId));
  // Not waited for: the person's device waits on this step.
  void deps.voice
    .say(call.orgId, callId, agentId, say ?? spokenPart(ring.message, {}), voiceId, say ? { unposted: true } : {})
    .catch(() => (say ? write(say) : undefined))
    .catch(() => {});
  if (post) await write(post);
}

/** What the agent is told with each answer in a call it started: it isn't who placed the words it hears itself say. */
export async function agentRingNote(db: Executor, call: Pick<typeof calls.$inferSelect, "agentRing">) {
  const ring = call.agentRing;
  if (!ring) return null;
  const name = plainLine(await personName(db, ring.personId), 200);
  const by = ring.askedBy && ring.askedBy !== ring.personId ? plainLine(await personName(db, ring.askedBy), 200) : null;
  const why = by ? `for ${by}, who asked you to` : ring.askedBy ? "because they asked you to" : "for something urgent";
  const [said, chat] = splitAtRule(ring.message);
  return [
    `You placed this call: you called ${name} ${why}. Why: ${ring.reason}`,
    `Your first words were given to the call to say: "${said || chat}". Never open the call again nor repeat them, unless ${name} didn't hear.`,
    said && chat ? "The rest is written in the chat." : null,
  ]
    .filter(Boolean)
    .join("\n");
}
