import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { createFakeVoiceService, type FakeVoiceService } from "@agenteschat/adapters";
import { eq, schema, sql } from "@agenteschat/db";
import {
  applySeatEvent,
  type CallMeetingCard,
  callMediaStep,
  createArtifact,
  createChannel,
  createLocalKeyWrapper,
  createMeetingToolSource,
  endCall,
  forgetVoiceConfig,
  guestMediaStep,
  leaveMeeting,
  MEETING_MAX_MS,
  type MeetingInput,
  type MeetingsEngine,
  meetingAuth,
  meetingWays,
  outsideContext,
  presenterMediaStep,
  type SeatEvent,
  showMeetingFile,
  startMeeting,
  startOrJoinCall,
  startRecording,
  sweepCalls,
  sweepMeetings,
} from "../src";
import type { ToolContext } from "../src/tools/types";
import { addMember, everyoneWithout, type Fixture, SECRET, setup } from "./fixtures";

const LINK = "https://meet.google.com/abc-defg-hij";
const BRIEF = "Present the spring catalog. The price is 40.";

let f: Fixture;
let voice: FakeVoiceService;
let deps: MeetingsEngine;
let clock = new Date();
let rooms = 0;

beforeAll(async () => {
  f = await setup({ rightHand: true });
});
afterAll(() => f.close());

beforeEach(() => {
  forgetVoiceConfig();
  voice = createFakeVoiceService({ meetings: { browser: true, guest: ["meet"] } });
  clock = new Date("2026-12-12T15:00:00Z");
  deps = {
    db: f.db,
    pubsub: f.pubsub,
    voice,
    gateway: f.gateway,
    replyModel: async () => f.agent.model,
    recapModel: async () => f.agent.model,
    now: () => clock,
    files: f.artifactDeps,
    meetings: { keyWrappers: [createLocalKeyWrapper(SECRET)], appUrl: "https://app.example.com/" },
  };
});
afterEach(async () => {
  await f.db.delete(schema.callMeetings);
});

const later = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};
const room = () =>
  createChannel(f.db, f.owner.id, f.org.id, { name: `meeting-${++rooms}`, visibility: "public" }, { pubsub: f.pubsub });
const start = async (input: Partial<MeetingInput> = {}, channelId?: string) => {
  const id = channelId ?? (await room()).id;
  return startMeeting(deps, f.owner.id, f.org.id, id, { agentId: f.agent.id, way: "guest", link: LINK, ...input });
};
const row = async (id: string) => {
  const [m] = await f.db.select().from(schema.callMeetings).where(eq(schema.callMeetings.id, id));
  if (!m) throw new Error("no meeting");
  return m;
};
const callState = async (id: string) =>
  (await f.db.select().from(schema.calls).where(eq(schema.calls.id, id)))[0]?.state;
const seat = (m: CallMeetingCard, state: SeatEvent["state"], reason?: SeatEvent["reason"]) =>
  applySeatEvent(deps, {
    type: "seat",
    callId: m.callId,
    seatId: m.meetingId,
    state,
    ...(reason ? { reason } : {}),
    at: clock.toISOString(),
  });
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: { code?: string }) => e.code,
  );

test("a guest asks to be let in, its card follows it, and its link and secret are gone at the end", async () => {
  const m = await start({ brief: BRIEF });
  const asked = voice.seats.at(-1);
  expect(asked).toMatchObject({
    callId: m.callId,
    seatId: m.meetingId,
    link: LINK,
    platform: "meet",
    name: `${f.agent.name} - AI`,
    viewUrl: `https://app.example.com/meeting/${m.meetingId}`,
    ended: false,
  });
  const live = await row(m.meetingId);
  // The link is only stored sealed, the secret only as its hash.
  expect(JSON.stringify(live)).not.toContain("abc-defg-hij");
  expect(live.linkEnc).not.toBeNull();
  expect(JSON.stringify(live)).not.toContain(asked?.token.split(".")[1] ?? "none");

  const card = async () => {
    const [message] = await f.db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.id, live.messageId ?? ""));
    expect(JSON.stringify([message?.body, message?.meta])).not.toMatch(/abc-defg-hij|spring catalog/);
    return (message?.meta as { callMeeting: CallMeetingCard } | undefined)?.callMeeting;
  };
  await seat(m, "waiting");
  expect((await card())?.state).toBe("waiting");
  await seat(m, "in");
  expect(await card()).toMatchObject({ state: "in", joinedAt: clock.toISOString() });
  // A late event never takes a state back.
  await seat(m, "waiting");
  expect((await card())?.state).toBe("in");
  await seat(m, "ended", "removed");
  expect(await card()).toMatchObject({ state: "ended", reason: "removed", shownFileId: null });
  expect(await row(m.meetingId)).toMatchObject({ linkEnc: null, tokenHash: null });
  expect(await callState(m.callId)).toBe("ended");
  // Heard from again after its end: told to leave once more.
  const again = voice.seats.at(-1);
  if (again) again.ended = false;
  await seat(m, "in");
  expect(voice.seats.at(-1)?.ended).toBe(true);
});

test("the page's secret opens its own live meeting only, and nothing once it ended", async () => {
  const m = await start();
  const token = voice.seats.at(-1)?.token ?? "";
  expect((await meetingAuth(deps, token)).meeting.id).toBe(m.meetingId);
  expect(await code(meetingAuth(deps, `${token}x`))).toBe("meeting.token");
  expect(await code(meetingAuth(deps, `${crypto.randomUUID()}.${token.split(".")[1]}`))).toBe("meeting.token");
  expect(await code(meetingAuth(deps, ""))).toBe("meeting.token");
  await leaveMeeting(deps, f.owner.id, f.org.id, m.meetingId);
  expect(await code(meetingAuth(deps, token))).toBe("meeting.token");
  expect(voice.seats.at(-1)?.ended).toBe(true);
});

test("the meeting hears agents only, and people of the workspace only watch it", async () => {
  const here = await room();
  const m = await start({}, here.id);
  const token = voice.seats.at(-1)?.token ?? "";
  const real = voice.media;
  const sends: unknown[] = [];
  voice.media = (orgId, callId, input) => {
    sends.push([input.identity, input.name, input.publish]);
    return real.apply(voice, [orgId, callId, input]);
  };
  await startOrJoinCall(deps, f.owner.id, f.org.id, here.id);
  const sdp = { type: "offer" as const, sdp: "v=0" };
  const mic = { op: "open" as const, offer: sdp, tracks: [{ mid: "0", name: "mic" as const }] };
  await callMediaStep(deps, f.owner.id, f.org.id, m.callId, mic);
  const opened = await guestMediaStep(deps, token, mic);
  if (opened.op !== "open") throw new Error("expected open");
  expect(sends).toEqual([
    [`u:${f.owner.id}`, expect.any(String), { audio: false, video: false, screen: false }],
    // The voice service refuses a member with no name.
    [`u:meet_${m.meetingId}`, "Someone in the meeting", { audio: true, video: false, screen: false }],
  ]);
  // The person in the call is on the media server's list, and not on the one the meeting's page gets.
  expect(voice.mediaLists.get(m.callId)?.members).toContain(`u:${f.owner.id}`);
  expect(JSON.stringify(opened)).not.toContain(f.owner.id);
  const person = { identity: `u:${f.owner.id}`, name: "mic" as const };
  const { sessionId } = opened;
  expect(await code(guestMediaStep(deps, token, { op: "subscribe", sessionId, tracks: [person] }))).toBe(
    "meeting.media",
  );
});

test("off on the server or in the voice service: no way in, each refused with its own reason", async () => {
  const { meetings: _, ...off } = deps;
  expect(await meetingWays(off, f.org.id)).toEqual({ browser: false, guest: [] });
  const here = await room();
  const input = { agentId: f.agent.id, way: "browser" as const };
  expect(await code(startMeeting(off, f.owner.id, f.org.id, here.id, input))).toBe("meeting.off");
  const list = (d: MeetingsEngine) =>
    createMeetingToolSource(d).tools({
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: here.id,
      runId: "",
    } as ToolContext);
  expect(await list(off)).toEqual([]);

  voice.setConfig({ calls: "on", orgs: "all" });
  forgetVoiceConfig();
  expect(await code(start())).toBe("meeting.off");
  expect(await list(deps)).toEqual([]);
  voice.setConfig({ calls: "on", orgs: "all", meetings: { browser: true, guest: [] } });
  forgetVoiceConfig();
  expect(await code(start())).toBe("meeting.guest_off");
  voice.setConfig({ calls: "on", orgs: "all", meetings: { browser: false, guest: ["meet"] } });
  forgetVoiceConfig();
  expect(await code(start({ way: "browser" }))).toBe("meeting.browser_off");
  expect(await code(start({ link: "https://zoom.us/j/81234567890" }))).toBe("meeting.guest_off");
});

test("a service that can't take the guest leaves no live call, seat or link behind", async () => {
  for (const [answer, why] of [
    ["off", "meeting.guest_off"],
    ["busy", "meeting.busy"],
  ] as const) {
    voice.setSeatAnswer(answer);
    expect(await code(start())).toBe(why);
  }
  const rows = await f.db.select().from(schema.callMeetings);
  expect(rows.map((m) => [m.state, m.linkEnc, m.tokenHash])).toEqual([
    ["ended", null, null],
    ["ended", null, null],
  ]);
  expect(voice.rooms.size).toBe(0);
});

test("who may: the role's permission, the conversation, and only the address of a real meeting", async () => {
  const bia = await addMember(f.db, f.org.id, "member", `bia-${rooms}`);
  const here = await room();
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: here.id, userId: bia.id });
  const as = (userId: string, link = LINK) =>
    startMeeting(deps, userId, f.org.id, here.id, { agentId: f.agent.id, way: "guest", link });
  // The agent is one of the conversation's: adding it there takes its owner, as in any call.
  await leaveMeeting(deps, f.owner.id, f.org.id, (await as(f.owner.id)).meetingId);
  expect(await code(as(bia.id, "https://meet.google.com.example.com/abc-defg-hij"))).toBe("meeting.link");
  expect(await code(as(bia.id, ""))).toBe("meeting.link");
  // On by default.
  const m = await as(bia.id);
  await leaveMeeting(deps, bia.id, f.org.id, m.meetingId);
  await everyoneWithout(f.db, f.org.id, "bring_agents_out");
  expect(await code(as(bia.id))).toBe("meeting.forbidden");
});

test("one agent a meeting, one guest a workspace, and never over a call that is on", async () => {
  const m = await start({ way: "browser" });
  expect(await code(start({ link: `${LINK}?authuser=1` }))).toBe("meeting.already_there");
  await leaveMeeting(deps, f.owner.id, f.org.id, m.meetingId);
  await start();
  expect(await code(start({ link: "https://meet.google.com/xyz-defg-hij" }))).toBe("meeting.guest_busy");
  const here = await room();
  const { call } = await startOrJoinCall(deps, f.owner.id, f.org.id, here.id);
  expect(await code(start({ way: "browser", link: "" }, here.id))).toBe("meeting.call_live");
  expect(await callState(call.id)).toBe("live");
});

test("two people bringing agents to one meeting at once: one goes", async () => {
  const [a, b] = [await room(), await room()];
  const both = [a, b].map((c) => code(start({ way: "browser" }, c.id)));
  expect((await Promise.all(both)).sort()).toEqual(["meeting.already_there", "ok"]);
  expect(voice.rooms.size).toBe(1);
});

test("only a channel's or a DM's conversation holds a meeting", async () => {
  const here = await room();
  await f.db.update(schema.channels).set({ kind: "code" }).where(eq(schema.channels.id, here.id));
  expect(await code(start({}, here.id))).toBe("call.not_here");
  expect(voice.rooms.size).toBe(0);
});

test("a start that breaks after the guest was sent takes it out again", async () => {
  // Its card can't be posted.
  await f.db.execute(
    sql`alter table messages add constraint no_card check (meta->>'bodyCode' <> 'call_meeting') not valid`,
  );
  try {
    expect(await code(start())).not.toBe("ok");
  } finally {
    await f.db.execute(sql`alter table messages drop constraint no_card`);
  }
  expect(voice.seats.map((s) => s.ended)).toEqual([true]);
  expect((await f.db.select().from(schema.callMeetings)).map((m) => [m.state, m.linkEnc])).toEqual([["ended", null]]);
});

test("a meeting with people from outside is never recorded", async () => {
  const here = await room();
  const m = await start({}, here.id);
  await startOrJoinCall(deps, f.owner.id, f.org.id, here.id);
  const record = startRecording(deps, f.owner.id, f.org.id, m.callId, { captions: true, theme: "dark" });
  expect(await code(record)).toBe("meeting.not_recorded");
});

test("outside, the agent holds the card's words and files, its name and role, and nothing of the workspace", async () => {
  await f.db.update(schema.organizations).set({ context: "SECRET-ORG" }).where(eq(schema.organizations.id, f.org.id));
  await f.db.update(schema.agents).set({ instructions: "SECRET-PERSONA" }).where(eq(schema.agents.id, f.agent.id));
  const file = await createArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
    title: "Catalog",
    channelId: f.general.id,
    content: { kind: "document", markdown: "Red chairs and blue tables." },
  });
  const m = await start({ way: "browser", link: "", brief: BRIEF, fileIds: [file.id] });
  const context = await outsideContext(deps, m.callId, f.agent.id);
  expect(context?.agent).toMatchObject({ name: f.agent.name, persona: "", computer: false, screen: false });
  expect(context?.outside.brief).toBe(BRIEF);
  expect(context?.outside.files).toEqual([
    { title: "Catalog", text: expect.stringContaining("Red chairs and blue tables.") },
  ]);
  const [owner] = await f.db.select().from(schema.users).where(eq(schema.users.id, f.owner.id));
  const whole = JSON.stringify(context);
  for (const secret of ["SECRET-ORG", "SECRET-PERSONA", owner?.email ?? "?", "meeting-"]) {
    expect(whole).not.toContain(secret);
  }
  expect(context?.roster.filter((r) => r.kind === "person").map((r) => r.name)).toEqual(["Someone in the meeting", ""]);
  // Another agent, or the meeting over: nothing at all. A call that is no meeting keeps its own context.
  expect(await code(outsideContext(deps, m.callId, crypto.randomUUID()))).toBe("call.agent_not_in");
  await leaveMeeting(deps, f.owner.id, f.org.id, m.meetingId);
  expect(await code(outsideContext(deps, m.callId, f.agent.id))).toBe("call.ended");
  expect(await outsideContext(deps, crypto.randomUUID(), f.agent.id)).toBeNull();
});

test("a file is shown only by who could make it public, only a live one, and stops with the meeting", async () => {
  const person = { type: "person" as const, userId: f.owner.id };
  const make = (content: Parameters<typeof createArtifact>[3]["content"]) =>
    createArtifact(f.artifactDeps, person, f.org.id, { title: "Doc", channelId: f.general.id, content });
  const doc = await make({ kind: "document", markdown: "x" });
  const page = await make({ kind: "html", html: "<p>x</p>" });
  const m = await start();
  const show = (userId: string, id: string | null) => showMeetingFile(deps, userId, f.org.id, m.meetingId, id);
  expect((await show(f.owner.id, doc.id)).shownFileId).toBe(doc.id);
  expect(await code(show(f.owner.id, page.id))).toBe("meeting.file_kind");
  const caio = await addMember(f.db, f.org.id, "member", `caio-${rooms}`);
  const { channelId } = (await f.db.select().from(schema.calls).where(eq(schema.calls.id, m.callId)))[0] ?? {};
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: channelId ?? "", userId: caio.id });
  // He reads the file and writes in the conversation; only who may edit it shares it.
  await f.db
    .update(schema.artifacts)
    .set({ editorsLimited: true, conversationEdits: false })
    .where(eq(schema.artifacts.id, doc.id));
  expect(await code(show(caio.id, doc.id))).toBe("artifact.sharing_forbidden");
  expect((await show(f.owner.id, null)).shownFileId).toBeNull();
  await leaveMeeting(deps, f.owner.id, f.org.id, m.meetingId);
  expect(await code(show(f.owner.id, doc.id))).toBe("meeting.ended");
});

test("a quiet meeting keeps its call, and one nobody will end is ended with why", async () => {
  const sweep = async () => {
    await sweepMeetings(deps);
    await sweepCalls(deps);
  };
  const m = await start();
  await seat(m, "in");
  // Nobody of the workspace in it and not a word: far past what ends an ordinary call.
  for (let i = 0; i < 5; i++) {
    later(10 * 60_000);
    await sweep();
  }
  expect(await callState(m.callId)).toBe("live");
  later(MEETING_MAX_MS);
  await sweep();
  expect(await row(m.meetingId)).toMatchObject({ state: "ended", reason: "time_limit", linkEnc: null });

  const waiting = await start();
  await seat(waiting, "waiting");
  later(13 * 60_000);
  await sweep();
  expect((await row(waiting.meetingId)).reason).toBe("not_admitted");

  const silent = await start();
  later(3 * 60_000);
  await sweep();
  expect((await row(silent.meetingId)).reason).toBe("lost");

  // Its call ended some other way: the seat and the link go too.
  const over = await start();
  await endCall(deps, over.callId, "deleted");
  await sweep();
  expect(await row(over.meetingId)).toMatchObject({ state: "ended", linkEnc: null });
  expect(voice.seats.every((s) => s.ended)).toBe(true);
});

test("a meeting ends with its agent's or its bringer's place in the workspace, and one that fails ends no other", async () => {
  const bia = await addMember(f.db, f.org.id, "admin", `bringer-${rooms}`);
  const by = async (userId: string) =>
    startMeeting(deps, userId, f.org.id, (await room()).id, { agentId: f.agent.id, way: "browser" });
  const kept = await by(f.owner.id);
  const gone = await by(f.owner.id);
  const removed = await by(bia.id);
  await f.db
    .update(schema.callParticipants)
    .set({ state: "left" })
    .where(eq(schema.callParticipants.callId, gone.callId));
  await f.db.delete(schema.organizationMembers).where(eq(schema.organizationMembers.userId, bia.id));
  await sweepMeetings(deps);
  expect([(await row(gone.meetingId)).reason, (await row(removed.meetingId)).reason]).toEqual(["lost", "left"]);
  expect((await row(kept.meetingId)).state).toBe("starting");

  // The first one's end fails: the next one's call is still marked, so nothing ends it for being quiet.
  const next = await start();
  await f.db
    .update(schema.callMeetings)
    .set({ updatedAt: new Date(0) })
    .where(eq(schema.callMeetings.id, kept.meetingId));
  await seat(next, "in");
  later(60_000);
  await f.db.execute(
    sql.raw(`alter table calls add constraint no_end check (id <> '${kept.callId}' or state = 'live')`),
  );
  try {
    expect(await code(sweepMeetings(deps))).not.toBe("ok");
  } finally {
    await f.db.execute(sql`alter table calls drop constraint no_end`);
  }
  await sweepCalls(deps);
  expect(await callState(next.callId)).toBe("live");
});

test("presented from a browser: only who brought the agent feeds it the meeting, and that puts it in", async () => {
  const m = await start({ way: "browser", link: "" });
  const bia = await addMember(f.db, f.org.id, "admin", `admin-${rooms}`);
  const open = { op: "open" as const };
  const step = (userId: string) => presenterMediaStep(deps, userId, f.org.id, m.meetingId, open);
  expect(await code(step(bia.id))).toBe("meeting.not_presenter");
  expect((await row(m.meetingId)).state).toBe("starting");
  await step(f.owner.id);
  expect((await row(m.meetingId)).state).toBe("in");
  expect(voice.seats).toHaveLength(0);
});

test("the tools: a person's ask goes at once, the agent's own waits for a yes; leaving ends it", async () => {
  const here = await room();
  const ctx = { db: f.db, orgId: f.org.id, agentId: f.agent.id, channelId: here.id, runId: "" } as ToolContext;
  const source = createMeetingToolSource(deps);
  const [byPerson] = await source.tools(ctx, { authority: { kind: "person", personId: f.owner.id } } as never);
  expect([byPerson?.name, byPerson?.sensitive]).toEqual(["join_meeting", false]);
  const [alone] = await source.tools(ctx);
  expect(alone?.sensitive).toBe(true);
  expect(JSON.stringify(alone?.describe?.({ link: LINK }))).not.toContain("abc-defg");
  // Nobody behind it: refused, nothing started.
  expect((await alone?.execute({ link: LINK }, ctx))?.isError).toBe(true);
  expect(voice.seats).toHaveLength(0);
  // Whoever says yes sees what it takes there, never the address.
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: here.id, agentId: f.agent.id });
  const file = await createArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
    title: "Price list",
    channelId: here.id,
    content: { kind: "document", markdown: "x" },
  });
  const asked = await alone?.cardDetail?.({ link: LINK, brief: BRIEF, files: [file.id, crypto.randomUUID()] }, ctx);
  expect(asked).toBe(`${BRIEF}\n\nFiles: Price list, 1 more it can't name`);
  const joined = await alone?.execute({ link: LINK, brief: BRIEF }, { ...ctx, approvedBy: f.owner.id });
  expect(joined?.isError).toBeFalsy();
  expect(voice.seats).toHaveLength(1);
  const [leave, ...rest] = await source.tools(ctx);
  expect([leave?.name, rest.length]).toEqual(["leave_meeting", 0]);
  await leave?.execute({}, ctx);
  expect((await f.db.select().from(schema.callMeetings)).map((m) => [m.state, m.reason])).toEqual([
    ["ended", "asked_to_leave"],
  ]);
});
