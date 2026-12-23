import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createFakeVoiceService, type FakeVoiceService, userTopic, VoiceServiceError } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import {
  applyVoiceEvents,
  type CallsEngine,
  type CallView,
  callActivity,
  callFor,
  callMedia,
  callMediaStep,
  callToken,
  declineCall,
  endCall,
  forgetVoiceConfig,
  getCall,
  inviteAgent,
  invitePerson,
  leaveCall,
  liveCalls,
  mutePerson,
  openDm,
  quietAgent,
  REJOIN_GRACE_MS,
  removeAgent,
  removePerson,
  ringTimedOut,
  startOrJoinCall,
  startRecording,
  stopAgentScreen,
  stopRecording,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
let voice: FakeVoiceService;
let calls: CallsEngine;
let clock: Date;
/** What each agent was told of the call, with whose it is. */
let told: { agentId: string; now: Record<string, unknown> }[];

beforeAll(async () => {
  f = await setup({ rightHand: true });
});
afterAll(() => f.close());

beforeEach(async () => {
  await f.db.update(schema.calls).set({ state: "ended", endedAt: new Date() }).where(eq(schema.calls.state, "live"));
  await f.db.update(schema.agents).set({ audienceMode: "everyone" }).where(eq(schema.agents.id, f.agent.id));
  forgetVoiceConfig();
  voice = createFakeVoiceService({ ownAiOrgs: [], guests: true });
  told = [];
  const now = voice.agentNow;
  voice.agentNow = async (orgId, callId, agentId, what) => {
    told.push({ agentId, now: what as Record<string, unknown> });
    return now(orgId, callId, agentId, what);
  };
  clock = new Date();
  calls = {
    db: f.db,
    pubsub: f.pubsub,
    voice,
    gateway: f.gateway,
    replyModel: async () => f.agent.model,
    recapModel: async () => f.agent.model,
    now: () => clock,
  };
});

const later = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};

async function arrive(callId: string, userId: string, joined = true) {
  const at = `${clock.toISOString().slice(0, 19)}Z`;
  await applyVoiceEvents(calls, [
    { id: crypto.randomUUID(), type: "participant", callId, identity: `u:${userId}`, joined, at },
  ]);
}

const seatOf = async (callId: string, userId: string) =>
  (
    await f.db
      .select()
      .from(schema.callParticipants)
      .where(and(eq(schema.callParticipants.callId, callId), eq(schema.callParticipants.userId, userId)))
  )[0];

const freshAt = async (callId: string) =>
  (await f.db.select({ at: schema.calls.freshAt }).from(schema.calls).where(eq(schema.calls.id, callId)))[0]?.at;

const forgotten = () => told.filter((t) => t.now.fresh).map((t) => t.agentId);

/** The owner's direct call with the agent, live with both in it, and a person of the workspace outside it. */
async function directCall(guestName: string) {
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id }, { pubsub: f.pubsub });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, dm.id);
  await arrive(call.id, f.owner.id);
  for (let i = 0; i < 100 && (await getCall(calls, f.owner.id, f.org.id, call.id)).participants.length < 2; i++)
    await new Promise((r) => setTimeout(r, 10));
  const guest = await addMember(f.db, f.org.id, "member", guestName);
  return { dm, callId: call.id, guest };
}

const invite = (callId: string, personId: string, by = f.owner.id) =>
  invitePerson(calls, by, f.org.id, callId, personId);

test("anyone in the workspace can be brought into a direct call: they ring, join it and get only the call", async () => {
  const { dm, callId, guest } = await directCall("gil");
  const heard: Record<string, unknown>[] = [];
  const stop = f.pubsub.subscribe(userTopic(f.org.id, guest.id), (e) => void heard.push(e as Record<string, unknown>));
  await expect(getCall(calls, guest.id, f.org.id, callId)).rejects.toMatchObject({ code: "call.not_found" });

  const view = await invite(callId, guest.id);
  expect(view.participants.find((p) => p.id === guest.id)).toMatchObject({ state: "ringing", guest: true });
  expect(view.guest).toBeUndefined();
  expect(heard.find((e) => e.type === "call.ringing")).toMatchObject({ callId, channelId: dm.id, kind: "dm" });
  // Its notice opens the call, never the conversation.
  const [notice] = await f.db
    .select()
    .from(schema.notifications)
    .where(and(eq(schema.notifications.userId, guest.id), eq(schema.notifications.kind, "call_incoming")));
  expect(notice?.source).toEqual({ callId });

  await callToken(calls, guest.id, f.org.id, callId);
  await arrive(callId, guest.id);
  const theirs = await getCall(calls, guest.id, f.org.id, callId);
  expect(theirs).toMatchObject({ guest: true, channelId: dm.id, kind: "dm", work: null });
  expect(theirs.participants.map((p) => p.id).sort()).toEqual([f.owner.id, f.agent.id, guest.id].sort());
  // What a member may do with their own device, so may they.
  await callMedia(calls, guest.id, f.org.id, callId, { micOn: true, cameraOn: false, screenOn: false });
  await callActivity(calls, guest.id, f.org.id, callId);
  expect((await callMediaStep(calls, guest.id, f.org.id, callId, { op: "open" })).op).toBe("open");
  expect((await liveCalls(calls, guest.id, f.org.id)).map((c) => [c.id, c.guest])).toEqual([[callId, true]]);

  // The call's changes reach them on their own topic, as they may see it.
  const update = heard.findLast((e) => e.type === "call.updated") as { call: CallView };
  expect(update.call).toMatchObject({ id: callId, guest: true });

  // They leave and come back while it is live, and the call is gone for them once it ends.
  await leaveCall(calls, guest.id, f.org.id, callId);
  expect((await getCall(calls, guest.id, f.org.id, callId)).guest).toBe(true);
  await startOrJoinCall(calls, guest.id, f.org.id, dm.id);
  await endCall(calls, callId, "empty");
  expect(heard.at(-1)).toMatchObject({ type: "call.ended" });
  await expect(getCall(calls, guest.id, f.org.id, callId)).rejects.toMatchObject({ code: "call.not_found" });
  await expect(callToken(calls, guest.id, f.org.id, callId)).rejects.toMatchObject({ code: "call.not_found" });
  expect(await liveCalls(calls, guest.id, f.org.id)).toEqual([]);
  // No live call of theirs there: they never start one in someone else's conversation.
  await expect(startOrJoinCall(calls, guest.id, f.org.id, dm.id)).rejects.toMatchObject({ name: "ForbiddenError" });
  stop();
});

test("a guest never sees who was asked and didn't come, nor who left, nor a file they can't open", async () => {
  const kim = await addMember(f.db, f.org.id, "member", "kim-absent");
  const dm = await openDm(f.db, f.owner.id, f.org.id, { userId: kim.id }, { pubsub: f.pubsub });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, dm.id);
  await arrive(call.id, f.owner.id);
  const guest = await addMember(f.db, f.org.id, "member", "noa");
  await invite(call.id, guest.id);
  await declineCall(calls, kim.id, f.org.id, call.id);
  await startOrJoinCall(calls, guest.id, f.org.id, dm.id);
  const seen = async (id: string) => (await getCall(calls, id, f.org.id, call.id)).participants.map((p) => p.id).sort();
  expect(await seen(guest.id)).toEqual([f.owner.id, guest.id].sort());
  expect(await seen(f.owner.id)).toEqual([f.owner.id, kim.id, guest.id].sort());

  const seat = { orgId: f.org.id, callId: call.id, kind: "agent" as const, agentId: f.agent.id, state: "in" as const };
  await f.db.insert(schema.callParticipants).values(seat);
  const file = async (share: "conversation" | "everyone") => {
    const [row] = await f.db
      .insert(schema.artifacts)
      .values({
        orgId: f.org.id,
        kind: "document",
        title: `Quarter numbers, ${share}`,
        channelId: dm.id,
        share,
        createdByType: "user",
        createdById: f.owner.id,
        updatedByType: "user",
        updatedById: f.owner.id,
      })
      .returning();
    if (!row) throw new Error("no file");
    await f.db
      .update(schema.calls)
      .set({ stageAgentId: f.agent.id, stageFileId: row.id })
      .where(eq(schema.calls.id, call.id));
    return row.id;
  };
  const closed = await file("conversation");
  expect((await getCall(calls, f.owner.id, f.org.id, call.id)).work?.fileId).toBe(closed);
  expect((await getCall(calls, guest.id, f.org.id, call.id)).work).toBeNull();
  const open = await file("everyone");
  expect((await getCall(calls, guest.id, f.org.id, call.id)).work?.fileId).toBe(open);
});

test("every agent forgets before a guest's join is answered, and not again after a short drop", async () => {
  const { callId, guest } = await directCall("ravi");
  await invite(callId, guest.id);
  expect(forgotten()).toEqual([]);
  let answered = false;
  const join = callToken(calls, guest.id, f.org.id, callId).then(() => {
    answered = true;
  });
  const real = voice.agentNow;
  voice.agentNow = async (...now) => {
    await new Promise((r) => setTimeout(r, 30));
    expect(answered).toBe(false);
    return real(...now);
  };
  await join;
  voice.agentNow = real;
  expect(forgotten()).toEqual([f.agent.id]);
  expect((await freshAt(callId))?.getTime()).toBe(clock.getTime());
  await arrive(callId, guest.id);

  // Their phone takes over from their laptop, or their network drops for a moment: nothing to forget.
  await callToken(calls, guest.id, f.org.id, callId);
  await arrive(callId, guest.id, false);
  later(REJOIN_GRACE_MS - 5_000);
  await callToken(calls, guest.id, f.org.id, callId);
  await arrive(callId, guest.id);
  expect(forgotten()).toEqual([f.agent.id]);

  // Away longer, the agents heard the conversation's people alone meanwhile.
  await leaveCall(calls, guest.id, f.org.id, callId);
  later(REJOIN_GRACE_MS + 5_000);
  await callToken(calls, guest.id, f.org.id, callId);
  expect(forgotten()).toEqual([f.agent.id, f.agent.id]);
  // Nobody of the conversation makes an agent forget by coming in.
  await callToken(calls, f.owner.id, f.org.id, callId);
  expect(forgotten()).toHaveLength(2);
});

test("an agent that can't be made to forget keeps the guest out, still ringing", async () => {
  const { callId, guest } = await directCall("ines");
  await invite(callId, guest.id);
  const rang = await seatOf(callId, guest.id);
  const real = voice.agentNow;
  voice.agentNow = async () => {
    throw new VoiceServiceError("busy", 503);
  };
  await expect(callToken(calls, guest.id, f.org.id, callId)).rejects.toMatchObject({ code: "call.unavailable" });
  expect(await seatOf(callId, guest.id)).toEqual(rang);
  // A service that went back to one that can't forget: the same.
  voice.agentNow = real;
  voice.setConfig({ calls: "on", orgs: "all" });
  forgetVoiceConfig();
  await expect(callToken(calls, guest.id, f.org.id, callId)).rejects.toMatchObject({ code: "call.unavailable" });
  voice.setConfig({ calls: "on", orgs: "all", guests: true });
  forgetVoiceConfig();
  await callToken(calls, guest.id, f.org.id, callId);
  expect((await seatOf(callId, guest.id))?.state).toBe("joining");
});

test("who can't be brought in: a service that can't forget, a person who can't be in calls, a stranger", async () => {
  const { callId, guest } = await directCall("lena");
  voice.setConfig({ calls: "on", orgs: "all" });
  forgetVoiceConfig();
  await expect(invite(callId, guest.id)).rejects.toMatchObject({ code: "call.person_not_here" });
  voice.setConfig({ calls: "on", orgs: "all", guests: true });
  forgetVoiceConfig();
  await f.db
    .update(schema.users)
    .set({ blockedAt: new Date() } as Partial<typeof schema.users.$inferInsert>)
    .where(eq(schema.users.id, guest.id));
  await expect(invite(callId, guest.id)).rejects.toMatchObject({
    code: "call.person_may_not",
    params: { name: "lena" },
  });
  await expect(invite(callId, "nobody-here")).rejects.toMatchObject({ code: "call.person_may_not" });
  expect(await seatOf(callId, guest.id)).toBeUndefined();
});

test("only the conversation's own people bring others, change its agents and record", async () => {
  const { callId, guest } = await directCall("otis");
  const other = await addMember(f.db, f.org.id, "member", "priya");
  await invite(callId, guest.id);
  await callToken(calls, guest.id, f.org.id, callId);
  await arrive(callId, guest.id);
  const me = [calls, guest.id, f.org.id, callId] as const;
  await expect(invitePerson(...me, other.id)).rejects.toMatchObject({ code: "call.guest_invite" });
  await expect(inviteAgent(...me, f.agent.id)).rejects.toMatchObject({ code: "call.guest_invite" });
  await expect(removeAgent(...me, f.agent.id)).rejects.toMatchObject({ code: "call.guest_invite" });
  await expect(startRecording(...me, { captions: true, theme: "light" })).rejects.toMatchObject({
    code: "recording.guest",
  });
  await expect(stopRecording(...me)).rejects.toMatchObject({ code: "recording.guest" });
  await expect(removePerson(...me, f.owner.id)).rejects.toMatchObject({ code: "call.remove_forbidden" });
  await expect(mutePerson(...me, f.owner.id)).rejects.toMatchObject({ code: "call.mute_forbidden" });
  await expect(callFor(...me)).rejects.toMatchObject({ code: "call.not_found" });

  // What anyone who may talk to the agent does to it in a call, they may too, and only then.
  expect((await quietAgent(...me, f.agent.id, true)).guest).toBe(true);
  expect((await stopAgentScreen(...me, f.agent.id)).guest).toBe(true);
  await f.db
    .update(schema.agents)
    .set({ audienceMode: "owner", ownerUserId: f.owner.id })
    .where(eq(schema.agents.id, f.agent.id));
  await expect(quietAgent(...me, f.agent.id, false)).rejects.toMatchObject({ name: "ForbiddenError" });
});

test("anyone of the conversation takes a guest out, who can't come back unasked", async () => {
  const kim = await addMember(f.db, f.org.id, "member", "kim-host");
  const ana = await addMember(f.db, f.org.id, "member", "ana-host");
  const dm = await openDm(f.db, kim.id, f.org.id, { userId: ana.id }, { pubsub: f.pubsub });
  const { call } = await startOrJoinCall(calls, kim.id, f.org.id, dm.id);
  await arrive(call.id, kim.id);
  await startOrJoinCall(calls, ana.id, f.org.id, dm.id);
  await arrive(call.id, ana.id);
  const guest = await addMember(f.db, f.org.id, "member", "teo");
  await invite(call.id, guest.id, kim.id);
  await callToken(calls, guest.id, f.org.id, call.id);
  await arrive(call.id, guest.id);
  // Neither runs the workspace: over each other they have no say, over the guest they do.
  await expect(removePerson(calls, kim.id, f.org.id, call.id, ana.id)).rejects.toMatchObject({
    code: "call.remove_forbidden",
  });
  await removePerson(calls, ana.id, f.org.id, call.id, guest.id);
  expect(voice.removed).toContainEqual({ callId: call.id, identity: `u:${guest.id}` });
  expect(await seatOf(call.id, guest.id)).toMatchObject({ state: "left", guest: false });
  await expect(callToken(calls, guest.id, f.org.id, call.id)).rejects.toMatchObject({ code: "call.not_found" });
  await expect(getCall(calls, guest.id, f.org.id, call.id)).rejects.toMatchObject({ code: "call.not_found" });

  // Asked again, then taken out while it still rings: the ring stops, and nothing says they missed a call.
  await invite(call.id, guest.id, kim.id);
  expect(await seatOf(call.id, guest.id)).toMatchObject({ state: "ringing", guest: true, invitedByUserId: kim.id });
  await removePerson(calls, kim.id, f.org.id, call.id, guest.id);
  expect(await seatOf(call.id, guest.id)).toMatchObject({ state: "left", guest: false });
  await endCall(calls, call.id, "empty");
  const missed = await f.db
    .select()
    .from(schema.notifications)
    .where(and(eq(schema.notifications.userId, guest.id), eq(schema.notifications.kind, "call_missed")));
  expect(missed).toEqual([]);
});

test("a call a guest missed points at their own conversation with who called, or at none", async () => {
  const { callId, guest, dm } = await directCall("sol");
  const missed = async (id: string) =>
    (
      await f.db
        .select({ source: schema.notifications.source })
        .from(schema.notifications)
        .where(and(eq(schema.notifications.userId, id), eq(schema.notifications.kind, "call_missed")))
    ).map((n) => n.source);
  await invite(callId, guest.id);
  await ringTimedOut(calls, callId, guest.id);
  expect(await missed(guest.id)).toEqual([{ callId }]);

  const friend = await addMember(f.db, f.org.id, "member", "uma");
  const own = await openDm(f.db, friend.id, f.org.id, { userId: f.owner.id }, { pubsub: f.pubsub });
  await invite(callId, friend.id);
  await endCall(calls, callId, "empty");
  expect(await missed(friend.id)).toEqual([{ callId, channelId: own.id, dmId: own.id }]);
  expect(own.id).not.toBe(dm.id);
});
