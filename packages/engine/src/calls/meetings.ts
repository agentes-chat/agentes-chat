import { createHash, randomBytes } from "node:crypto";
import { type CallJoin, type KeyWrapper, recorderTopic } from "@agenteschat/adapters";
import { and, type Database, desc, type Executor, eq, inArray, ne, schema, sql } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import { liveText } from "@agenteschat/live";
import { CAMERA_SCENES } from "@agenteschat/ui/camera/catalog";
import { meetingLink } from "@agenteschat/ui/meeting-link";
import { artifactText } from "../artifact-tools";
import { type ArtifactDeps, fileForModel, getArtifact, isLiveArtifactKind, publicLinkFile } from "../artifacts";
import { UUID } from "../authority";
import { requireChannelAccess } from "../channels";
import { openSecret, safeEqual, sealSecret } from "../crypto";
import { ConflictError, ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from "../errors";
import { publishChannelEvent, publishMessageCreated } from "../events";
import { cutText } from "../format";
import { docOf, loadStored } from "../live/store";
import { insertMessage, messageView } from "../messages";
import { can } from "../organizations";
import { personLocale } from "../requester";
import type { CallsEngine } from "./bridge";
import { callFor, callsAvailable, endCall, inviteAgent, publishCall, voiceConfig } from "./calls";
import { agentCamera } from "./camera";

const { agents, calls, callMeetings, callParticipants, channels, messages } = schema;

export type MeetingRow = typeof callMeetings.$inferSelect;
type CallRow = typeof calls.$inferSelect;

/** What outside meetings need past calls; absent: this server brings no agent to one, and every way in says so. */
export interface MeetingSettings {
  keyWrappers: KeyWrapper[];
  /** `PUBLIC_URL`: the meeting's page is `${appUrl}/meeting/<id>`. */
  appUrl: string;
}
export type MeetingsEngine = CallsEngine & { meetings?: MeetingSettings };

/** The longest an agent stays in a meeting. */
export const MEETING_MAX_MS = 3 * 3600_000;
/** What the voice service has to report an end of its own before core does it here. */
const END_GRACE_MS = 5 * 60_000;
/** A guest nobody let in by now is out (the voice service gives up at 10 minutes). */
const LOBBY_MAX_MS = 12 * 60_000;
/** A meeting whose presenter hasn't begun sharing it by now never started. */
const PRESENT_MAX_MS = 10 * 60_000;
/** A guest nothing was heard from this long after its start. */
const GUEST_START_MS = 2 * 60_000;
export const MEETING_BRIEF_CHARS = 4000;
export const MEETING_FILES = 5;
/** All the files' text together: the talker's prompt has 40,000 characters for everything. */
const FILES_CHARS = 20_000;

const nowOf = (deps: Pick<MeetingsEngine, "now">) => deps.now?.() ?? new Date();
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const linkAad = (m: Pick<MeetingRow, "orgId" | "id">) => `call-meeting|${m.orgId}|${m.id}`;
const live = ne(callMeetings.state, "ended");

/** The meeting as a member of its call: what is heard in it, whoever says it. Never a person of the workspace. */
export const meetingIdentity = (meetingId: string) => `u:meet_${meetingId}`;
/** That member's name: the voice service seats nobody without one. */
export const MEETING_NAME = "Someone in the meeting";

/** `meta.callMeeting` of its card's message, and what every route and event gives: never its address or its brief. */
export type CallMeetingCard = {
  v: 1;
  meetingId: string;
  callId: string;
  agentId: string;
  byUserId: string | null;
  way: MeetingRow["way"];
  platform: MeetingRow["platform"];
  state: MeetingRow["state"];
  reason: MeetingRow["reason"];
  shownFileId: string | null;
  keepTranscript: boolean;
  startedAt: string;
  joinedAt: string | null;
  endedAt: string | null;
};

export const meetingCard = (m: MeetingRow): CallMeetingCard => ({
  v: 1,
  meetingId: m.id,
  callId: m.callId,
  agentId: m.agentId,
  byUserId: m.byUserId,
  way: m.way,
  platform: m.platform,
  state: m.state,
  reason: m.reason,
  shownFileId: m.shownFileId,
  keepTranscript: m.keepTranscript,
  startedAt: m.startedAt.toISOString(),
  joinedAt: m.joinedAt?.toISOString() ?? null,
  endedAt: m.endedAt?.toISOString() ?? null,
});

/** The ways into an outside meeting this workspace has now: none while the server or its voice service offers none. */
export async function meetingWays(deps: MeetingsEngine, orgId: string) {
  const none = { browser: false, guest: [] as NonNullable<MeetingRow["platform"]>[] };
  if (!deps.meetings || !(await callsAvailable(deps, orgId))) return none;
  return (await voiceConfig(deps)).meetings ?? none;
}

export interface MeetingInput {
  agentId: string;
  way: MeetingRow["way"];
  link?: string | undefined;
  brief?: string | undefined;
  fileIds?: string[] | undefined;
  keepTranscript?: boolean | undefined;
}

/**
 * Brings one agent to a meeting held elsewhere, as a call of its own in this conversation. `browser`: a person presents
 * it from the meeting's page; `guest`: the voice service asks the meeting to let it in. The person needs the role's
 * `bring_agents_out` and whatever talking to that agent here takes.
 */
export async function startMeeting(
  deps: MeetingsEngine,
  userId: string,
  orgId: string,
  channelId: string,
  input: MeetingInput,
): Promise<CallMeetingCard> {
  const { db } = deps;
  const { channel, membership } = await requireChannelAccess(db, userId, orgId, channelId);
  if (channel.kind !== "dm" && channel.kind !== "channel") {
    throw new ValidationError("Calls happen in channels and direct conversations", "call.not_here");
  }
  if (!can(membership, "bring_agents_out")) {
    throw new ForbiddenError(
      "Your role can't bring agents to outside meetings. An admin can allow it in Roles.",
      "meeting.forbidden",
    );
  }
  const ways = await meetingWays(deps, orgId);
  const settings = deps.meetings;
  if (!settings || (!ways.browser && ways.guest.length === 0)) {
    throw new ConflictError("Agents can't join outside meetings on this server yet.", "meeting.off");
  }
  const link = input.link?.trim() ? meetingLink(input.link) : null;
  if (!link && (input.link?.trim() || input.way === "guest")) {
    throw new ValidationError("That isn't the link of a Google Meet, Teams or Zoom meeting.", "meeting.link");
  }
  if (input.way === "browser" && !ways.browser) {
    throw new ConflictError("Presenting an agent from your browser isn't on here.", "meeting.browser_off");
  }
  if (input.way === "guest" && !(link && ways.guest.includes(link.platform))) {
    throw new ConflictError(
      "Agents can't join this kind of meeting as a guest yet. Present the agent from your browser instead.",
      "meeting.guest_off",
    );
  }
  const fileIds = [...new Set(input.fileIds ?? [])].slice(0, MEETING_FILES);
  if (fileIds.length && !deps.files) throw new NotFoundError("File not found", "artifact.not_found");
  for (const id of fileIds) await getArtifact(deps.files as ArtifactDeps, { type: "person", userId }, orgId, id);

  const now = nowOf(deps);
  const callId = crypto.randomUUID();
  const id = crypto.randomUUID();
  // The room's title is the talker's to say: an outside meeting's names nobody of the workspace.
  await deps.voice.createCall({ callId, orgId, kind: channel.kind, title: "" });
  const token = input.way === "guest" ? `${id}.${randomBytes(32).toString("base64url")}` : null;
  const made = await db
    .transaction(async (tx) => {
      if (link) await refuseTwice(tx, settings, orgId, link.key);
      const [call] = await tx
        .insert(calls)
        .values({ id: callId, orgId, channelId, startedByUserId: userId, startedAt: now, lastActivityAt: now })
        .onConflictDoNothing()
        .returning();
      if (!call) throw new ConflictError("End the call going on in this conversation first.", "meeting.call_live");
      const [meeting] = await tx
        .insert(callMeetings)
        .values({
          id,
          orgId,
          callId,
          agentId: input.agentId,
          byUserId: userId,
          way: input.way,
          platform: link?.platform ?? null,
          linkEnc: link
            ? await sealSecret(settings.keyWrappers[0] as KeyWrapper, link.url, linkAad({ orgId, id }))
            : null,
          brief: (input.brief ?? "").trim().slice(0, MEETING_BRIEF_CHARS),
          fileIds,
          tokenHash: token && sha256(token),
          keepTranscript: input.keepTranscript ?? true,
          startedAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing()
        .returning();
      if (!meeting) {
        throw new ConflictError("An agent is already a guest in another meeting. One at a time.", "meeting.guest_busy");
      }
      return { call, meeting };
    })
    .catch(async (error) => {
      await deps.voice.endCall(orgId, callId).catch(() => "gone");
      throw error;
    });

  try {
    // Who may talk to this agent here, and its voice, as in any call.
    await inviteAgent(deps, userId, orgId, callId, input.agentId);
    const [seat] = await db
      .select({ voice: callParticipants.voice, name: agents.name })
      .from(callParticipants)
      .innerJoin(agents, eq(agents.id, callParticipants.agentId))
      .where(and(eq(callParticipants.callId, callId), eq(callParticipants.agentId, input.agentId)));
    if (seat?.voice === "capped") {
      throw new ConflictError("This workspace used its voice time for the month.", "meeting.voice_capped");
    }
    if (link && token) {
      const answer = await deps.voice.startSeat(orgId, callId, {
        seatId: id,
        link: link.url,
        platform: link.platform,
        name: `${seat?.name ?? ""} - AI`,
        viewUrl: meetingPage(settings, id),
        token,
        maxMs: MEETING_MAX_MS,
      });
      if (answer === "off") {
        throw new ConflictError(
          "Agents can't join this kind of meeting as a guest yet. Present the agent from your browser instead.",
          "meeting.guest_off",
        );
      }
      if (answer === "busy") {
        throw new ConflictError("Too many agents are in meetings now. Try again in a few minutes.", "meeting.busy");
      }
    }
    await publishCall(deps, made.call, "call.started");
    return await postCard(deps, made.call, id, userId);
  } catch (error) {
    await endMeeting(deps, id, "lost");
    throw error;
  }
}

export const meetingPage = (settings: MeetingSettings, meetingId: string) =>
  `${settings.appUrl.replace(/\/$/, "")}/meeting/${meetingId}`;

/**
 * One agent of a workspace per meeting: two there would speak over and to each other. One start at a time per
 * workspace, until its transaction ends: stored encrypted, two equal addresses can't be told by an index.
 */
async function refuseTwice(tx: Executor, settings: MeetingSettings, orgId: string, key: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`call-meeting:${orgId}`}))`);
  const rows = await tx
    .select({ meeting: callMeetings, name: agents.name })
    .from(callMeetings)
    .innerJoin(agents, eq(agents.id, callMeetings.agentId))
    .where(and(eq(callMeetings.orgId, orgId), live));
  for (const { meeting, name } of rows) {
    if (!meeting.linkEnc) continue;
    const there = await openSecret(settings.keyWrappers, meeting.linkEnc, linkAad(meeting)).catch(() => "");
    if (meetingLink(there)?.key === key) {
      throw new ConflictError(`${name} is already in this meeting.`, "meeting.already_there", { agentName: name });
    }
  }
}

/** The card in the conversation, posted once as the agent: every later state changes it in place. */
async function postCard(deps: MeetingsEngine, call: CallRow, meetingId: string, userId: string) {
  const { db } = deps;
  const locale = await personLocale(db, userId);
  const { message, card } = await db.transaction(async (tx) => {
    // Held while it posts: a state the voice service reports meanwhile waits, then finds the message to change.
    const [m] = await tx.select().from(callMeetings).where(eq(callMeetings.id, meetingId)).for("update");
    const [agent] = await tx
      .select({ name: agents.name })
      .from(agents)
      .where(eq(agents.id, m?.agentId ?? ""));
    if (!m || !agent) throw new NotFoundError("Meeting not found", "meeting.not_found");
    const card = meetingCard(m);
    const bodyParams = { name: agent.name };
    const message = await insertMessage(tx, {
      orgId: call.orgId,
      channelId: call.channelId,
      author: { type: "agent", agentId: m.agentId, runId: null, hop: 1, stretchId: null },
      body: serverText(locale, "chat.body.call_meeting", bodyParams),
      meta: { bodyCode: "call_meeting", bodyParams, callMeeting: card },
      origin: "system",
    });
    await tx.update(callMeetings).set({ messageId: message.id }).where(eq(callMeetings.id, meetingId));
    return { message, card };
  });
  await publishMessageCreated(deps.pubsub, messageView(message));
  return card;
}

/** A live meeting's row changed: its card too, for everyone in the conversation and its own page. */
async function change(
  deps: Pick<MeetingsEngine, "db" | "pubsub" | "now">,
  meetingId: string,
  set: Partial<MeetingRow>,
  only?: MeetingRow["state"][],
): Promise<MeetingRow | null> {
  const { db } = deps;
  const changed = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(callMeetings)
      .set(set.state ? { ...set, updatedAt: nowOf(deps) } : set)
      .where(and(eq(callMeetings.id, meetingId), only ? inArray(callMeetings.state, only) : live))
      .returning();
    if (!row) return null;
    const [message] = row.messageId
      ? await tx
          .update(messages)
          .set({ meta: sql`jsonb_set(${messages.meta}, '{callMeeting}', ${JSON.stringify(meetingCard(row))}::jsonb)` })
          .where(eq(messages.id, row.messageId))
          .returning({ channelId: messages.channelId, threadId: messages.threadId })
      : [];
    return { row, message };
  });
  if (!changed) return null;
  const meeting = meetingCard(changed.row);
  // Stored already: a push that fails never keeps a guest in a meeting that ended.
  if (changed.message && changed.row.messageId) {
    await publishChannelEvent(deps.pubsub, {
      type: "call_meeting.updated",
      ...changed.message,
      messageId: changed.row.messageId,
      meeting,
    }).catch(() => {});
  }
  await deps.pubsub.publish(recorderTopic(changed.row.callId), { type: MEETING_CHANGED, meeting }).catch(() => {});
  return changed.row;
}

/** What the meeting's page hears as its meeting changes, its end included. */
export const MEETING_CHANGED = "meeting.changed";

/**
 * The agent leaves the meeting, once: its address and its page's secret are forgotten, the guest goes, and the call,
 * which was only ever this meeting, ends (its recap follows as any call's).
 */
export async function endMeeting(deps: MeetingsEngine, meetingId: string, reason: NonNullable<MeetingRow["reason"]>) {
  const row = await change(deps, meetingId, {
    state: "ended",
    reason,
    endedAt: nowOf(deps),
    linkEnc: null,
    tokenHash: null,
    shownFileId: null,
  });
  if (!row) return null;
  if (row.way === "guest") await deps.voice.endSeat(row.orgId, row.callId, row.id).catch(() => "gone");
  await endCall(deps, row.callId, "empty");
  return meetingCard(row);
}

/** A meeting, for someone who reads its conversation. */
async function meetingFor(deps: Pick<MeetingsEngine, "db">, userId: string, orgId: string, meetingId: string) {
  const [meeting] = await deps.db
    .select()
    .from(callMeetings)
    .where(and(eq(callMeetings.orgId, orgId), eq(callMeetings.id, meetingId)));
  if (!meeting) throw new NotFoundError("Meeting not found", "meeting.not_found");
  return { meeting, ...(await callFor(deps, userId, orgId, meeting.callId)) };
}

export async function getMeeting(deps: MeetingsEngine, userId: string, orgId: string, meetingId: string) {
  return meetingCard((await meetingFor(deps, userId, orgId, meetingId)).meeting);
}

/** Someone who may write in the conversation takes the agent out of the meeting (safe twice). */
export async function leaveMeeting(deps: MeetingsEngine, userId: string, orgId: string, meetingId: string) {
  const { meeting, membership } = await meetingFor(deps, userId, orgId, meetingId);
  if (!can(membership, "post")) throw new ForbiddenError();
  return (await endMeeting(deps, meeting.id, "left")) ?? getMeeting(deps, userId, orgId, meetingId);
}

/**
 * One person's yes to show one file to everyone in the meeting (null: stop showing). Only someone who could give that
 * file a public link, since people from outside see it. A file in the meeting is a live one: the page draws no other.
 */
export async function showMeetingFile(
  deps: MeetingsEngine,
  userId: string,
  orgId: string,
  meetingId: string,
  fileId: string | null,
) {
  const { meeting, membership } = await meetingFor(deps, userId, orgId, meetingId);
  if (!can(membership, "post")) throw new ForbiddenError();
  if (fileId) {
    if (!deps.files) throw new NotFoundError("File not found", "artifact.not_found");
    const file = await publicLinkFile(deps.files, orgId, userId, fileId);
    if (!isLiveArtifactKind(file.kind)) {
      throw new ValidationError(
        "Only documents, spreadsheets, slides and canvases can be shown in a meeting.",
        "meeting.file_kind",
      );
    }
  }
  const row = await change(deps, meeting.id, { shownFileId: fileId });
  if (!row) throw new ConflictError("This meeting has ended", "meeting.ended");
  return meetingCard(row);
}

/** The live meeting someone presents from their own browser: only they feed it the meeting's sound. */
export async function presentedMeeting(deps: MeetingsEngine, userId: string, orgId: string, meetingId: string) {
  const { meeting, call } = await meetingFor(deps, userId, orgId, meetingId);
  if (meeting.way !== "browser" || meeting.byUserId !== userId) {
    throw new ForbiddenError("Only who brought the agent presents this meeting", "meeting.not_presenter");
  }
  if (meeting.state === "ended" || call.state !== "live") {
    throw new ConflictError("This meeting has ended", "meeting.ended");
  }
  return { meeting, call };
}

/** The agent hears the meeting now. */
export const meetingJoined = (deps: MeetingsEngine, meetingId: string) =>
  change(deps, meetingId, { state: "in", joinedAt: nowOf(deps) }, ["starting", "waiting"]);

/**
 * A guest page's secret: its meeting while it goes on, its call live, and not past the longest meeting. It opens
 * nothing else. The hash is compared in constant time.
 */
export async function meetingAuth(deps: Pick<MeetingsEngine, "db" | "now">, token: string) {
  const refuse = () => new UnauthorizedError("This meeting's page can't open it now", "meeting.token");
  const id = token.split(".")[0] ?? "";
  if (!UUID.test(id)) throw refuse();
  const [row] = await deps.db
    .select({ meeting: callMeetings, call: calls })
    .from(callMeetings)
    .innerJoin(calls, eq(calls.id, callMeetings.callId))
    .where(eq(callMeetings.id, id));
  if (!row?.meeting.tokenHash || !safeEqual(sha256(token), row.meeting.tokenHash)) throw refuse();
  if (row.meeting.state === "ended" || row.call.state !== "live") throw refuse();
  if (nowOf(deps).getTime() > row.meeting.startedAt.getTime() + MEETING_MAX_MS + END_GRACE_MS) throw refuse();
  return row;
}

/** What a guest's page loads: its meeting, how to draw it, its one agent, and a join that only sends sound. */
export async function meetingSession(deps: MeetingsEngine, token: string) {
  const { meeting, call } = await meetingAuth(deps, token);
  const join: CallJoin = await deps.voice.token(call.orgId, call.id, {
    identity: meetingIdentity(meeting.id),
    name: MEETING_NAME,
    kind: "person",
    publish: MEETING_PUBLISH,
  });
  const [agent] = await deps.db.select().from(agents).where(eq(agents.id, meeting.agentId));
  if (!agent) throw new NotFoundError("Agent not found", "agent.not_found");
  return {
    orgId: call.orgId,
    meeting: meetingCard(meeting),
    locale: await personLocale(deps.db, meeting.byUserId),
    agent: {
      id: agent.id,
      name: agent.name,
      builtin: agent.builtin,
      appearance: agent.appearance,
      callLook: agent.callLook,
      camera: await agentCamera(deps.db, call.orgId, agent.id),
    },
    join,
  };
}

/** The meeting sends its sound into the call and nothing else. */
export const MEETING_PUBLISH = { audio: true, video: false, screen: false } as const;

export type SeatEvent = {
  type: "seat";
  callId: string;
  seatId: string;
  state: MeetingRow["state"];
  reason?: MeetingRow["reason"];
  at: string;
};

/** The voice service's word on a guest; each one safe twice, a state never going back. */
export async function applySeatEvent(deps: MeetingsEngine, event: SeatEvent) {
  const [meeting] = await deps.db
    .select()
    .from(callMeetings)
    .where(and(eq(callMeetings.id, event.seatId), eq(callMeetings.callId, event.callId)));
  if (meeting?.way !== "guest") return;
  if (meeting.state === "ended") {
    // Taken out while it was on its way in: the guest hears it again.
    if (event.state !== "ended") {
      await deps.voice.endSeat(meeting.orgId, meeting.callId, meeting.id).catch(() => "gone");
    }
    return;
  }
  if (event.state === "ended") await endMeeting(deps, meeting.id, event.reason ?? "lost");
  else if (event.state === "in") await meetingJoined(deps, meeting.id);
  else if (event.state === "waiting") await change(deps, meeting.id, { state: "waiting" }, ["starting"]);
}

/**
 * Before each `call.sweep`: ends the meetings nobody will end (the call is over, nobody let the guest in, nothing was
 * heard from it, the longest stay passed, its agent or who brought it is gone) and marks the others' calls as active. A meeting may be quiet, with nobody of
 * the workspace in its call, for as long as it lasts; the call's own rules would end it within a minute.
 */
export async function sweepMeetings(deps: MeetingsEngine): Promise<number> {
  if (!deps.meetings) return 0;
  const now = nowOf(deps);
  const rows = await deps.db
    .select({
      meeting: callMeetings,
      call: calls,
      presenting: sql<boolean>`exists (select 1 from call_participants p where p.call_id = ${calls.id}
        and p.user_id = ${callMeetings.byUserId} and p.state in ('in', 'joining'))`,
      agentGone: sql<boolean>`exists (select 1 from call_participants p where p.call_id = ${calls.id}
        and p.agent_id = ${callMeetings.agentId} and p.state = 'left')`,
      bringerGone: sql<boolean>`not exists (select 1 from organization_members m where m.org_id = ${calls.orgId}
        and m.user_id = ${callMeetings.byUserId})`,
    })
    .from(callMeetings)
    .innerJoin(calls, eq(calls.id, callMeetings.callId))
    .where(live);
  let ended = 0;
  const failed: unknown[] = [];
  for (const { meeting, call, presenting, agentGone, bringerGone } of rows) {
    try {
      const over = await overdue(deps, meeting, call, now);
      const reason = over ?? (agentGone ? "lost" : bringerGone ? "left" : null);
      if (reason) {
        if (await endMeeting(deps, meeting.id, reason)) ended++;
      } else if (meeting.way === "guest" || meeting.state === "starting" || presenting) {
        await deps.db.update(calls).set({ lastActivityAt: now }).where(eq(calls.id, call.id));
      }
    } catch (error) {
      // One that fails never leaves the others unmarked, which would end them.
      failed.push(error);
    }
  }
  if (failed.length) throw failed[0];
  return ended;
}

async function overdue(deps: MeetingsEngine, m: MeetingRow, call: CallRow, now: Date) {
  const service = call.endReason === "service" || call.endReason === "stale";
  if (call.state !== "live") return m.way === "guest" && service ? "lost" : "left";
  const since = now.getTime() - m.updatedAt.getTime();
  if (m.state === "starting" && since > (m.way === "guest" ? GUEST_START_MS : PRESENT_MAX_MS)) {
    return m.way === "guest" ? "lost" : "left";
  }
  if (m.state === "waiting" && since > LOBBY_MAX_MS) return "not_admitted";
  if (m.state === "in" && since > MEETING_MAX_MS + (m.way === "guest" ? END_GRACE_MS : 0)) return "time_limit";
  if (m.way === "guest" && !(await deps.voice.hasCall(call.orgId, call.id).catch(() => true))) return "lost";
  return null;
}

/** The live meeting an agent is in from this conversation, or null. */
export async function meetingIn(db: Database, orgId: string, channelId: string, agentId: string) {
  const [row] = await db
    .select({ meeting: callMeetings })
    .from(callMeetings)
    .innerJoin(calls, eq(calls.id, callMeetings.callId))
    .where(and(eq(callMeetings.orgId, orgId), eq(callMeetings.agentId, agentId), eq(calls.channelId, channelId), live))
    .limit(1);
  return row?.meeting ?? null;
}

/**
 * What an agent needs to speak in a meeting with people from outside, in place of `voiceContext`; null for any other
 * call. Anyone there may ask it for all it holds, so it holds its name, its role, its language, the card's words and
 * the card's files: no instructions, nothing of the workspace, of the conversation or of who is in either.
 */
export async function outsideContext(deps: MeetingsEngine, callId: string, agentId: string) {
  const { db } = deps;
  const [row] = await db
    .select({ meeting: callMeetings, call: calls, agent: agents, kind: channels.kind })
    .from(callMeetings)
    // Both columns, for the index: every agent's context in any call asks this.
    .innerJoin(calls, and(eq(calls.orgId, callMeetings.orgId), eq(calls.id, callMeetings.callId)))
    .innerJoin(channels, eq(channels.id, calls.channelId))
    .innerJoin(agents, eq(agents.id, callMeetings.agentId))
    .where(eq(calls.id, callId))
    .orderBy(desc(callMeetings.startedAt))
    .limit(1);
  if (!row) return null;
  const { meeting, call, agent } = row;
  if (meeting.state === "ended" || call.state !== "live") throw new ConflictError("This call has ended", "call.ended");
  if (agent.id !== agentId) throw new ForbiddenError("This agent isn't in the call", "call.agent_not_in");
  const name = agent.name.slice(0, 200);
  const camera = await agentCamera(db, call.orgId, agentId);
  const others = [
    { identity: meetingIdentity(meeting.id), name: MEETING_NAME },
    ...(meeting.way === "browser" ? [{ identity: `u:${meeting.byUserId}`, name: "" }] : []),
  ];
  return {
    call: {
      orgId: call.orgId,
      channelId: call.channelId,
      kind: row.kind === "dm" ? ("dm" as const) : ("channel" as const),
      title: "",
      recording: false,
    },
    agent: {
      name,
      role: agent.role.slice(0, 500),
      persona: "",
      computer: false,
      screen: false,
      ...(camera ? { camera } : {}),
    },
    org: { name: "", context: "" },
    cameraRooms: CAMERA_SCENES.map(({ id, name, line, kind }) => ({ id, name, line, office: kind === "offices" })),
    roster: [
      { identity: `a:${agentId}`, name, kind: "agent" as const },
      ...others.map((who) => ({ ...who, kind: "person" as const })),
    ],
    names: [name],
    recentChat: [],
    outside: {
      language: await personLocale(db, meeting.byUserId),
      brief: meeting.brief,
      files: await briefFiles(deps, meeting),
    },
  };
}

/** The card's files as text, read as the person who attached them; one they no longer read is left out. */
async function briefFiles(deps: MeetingsEngine, m: MeetingRow) {
  const { files } = deps;
  const { byUserId } = m;
  if (!files || !byUserId || m.fileIds.length === 0) return [];
  const each = Math.floor(FILES_CHARS / m.fileIds.length);
  const read = await Promise.all(
    m.fileIds.map(async (id) => {
      try {
        const actor = { type: "person" as const, userId: byUserId };
        const file = await getArtifact(files, actor, m.orgId, id);
        const text =
          file.content.kind === "file"
            ? ((await fileForModel(files, actor, m.orgId, id)).text ?? "")
            : file.content.kind === "document"
              ? file.content.markdown
              : isLiveArtifactKind(file.kind)
                ? await wordsOf(files, m.orgId, id)
                : artifactText(file.content);
        return [{ title: file.title.slice(0, 200), text: cutText(text, each) }];
      } catch {
        return [];
      }
    }),
  );
  return read.flat();
}

/** A live spreadsheet's, deck's or canvas's words, as it is now. */
async function wordsOf(files: ArtifactDeps, orgId: string, fileId: string) {
  const stored = await loadStored(files.db, orgId, fileId);
  if (!stored) return "";
  const doc = docOf(stored.state, stored.changes);
  try {
    return liveText(doc);
  } finally {
    doc.destroy();
  }
}
