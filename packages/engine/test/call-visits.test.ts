import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createFakeVoiceService, type FakeVoiceService } from "@agenteschat/adapters";
import { and, desc, eq, schema } from "@agenteschat/db";
import {
  applyVoiceEvents,
  type CallsEngine,
  createAskAgentToolSource,
  createCallVoiceToolSource,
  createContextToolSource,
  drainOutbox,
  forgetVoiceConfig,
  insertMessage,
  inviteAgent,
  invitePerson,
  openDm,
  removeAgent,
  rightHandId,
  sayRunAnswer,
  startOrJoinCall,
  type ToolContext,
  voiceControl,
  voiceHandoff,
} from "../src";
import { calledIn } from "../src/calls/bridge";
import { saysYes } from "../src/format";
import { addMember, everyoneWithout, type Fixture, setup } from "./fixtures";

/** Agents that come into the direct call of a person with another agent. */

let f: Fixture;
let voice: FakeVoiceService;
let calls: CallsEngine;
let clock: Date;
let leo: typeof schema.agents.$inferSelect;
let nina: typeof schema.agents.$inferSelect;

beforeAll(async () => {
  f = await setup({ rightHand: true });
  const { id: _id, ...ada } = f.agent;
  const colleague = async (name: string) => {
    const [row] = await f.db
      .insert(schema.agents)
      .values({ ...ada, name, handle: name.toLowerCase(), voiceId: null })
      .returning();
    if (!row) throw new Error("no agent");
    return row;
  };
  leo = await colleague("Leo");
  nina = await colleague("Nina");
});
afterAll(() => f.close());

beforeEach(async () => {
  await f.db.update(schema.calls).set({ state: "ended", endedAt: new Date() }).where(eq(schema.calls.state, "live"));
  await f.db.update(schema.agentRuns).set({ status: "done" });
  forgetVoiceConfig();
  voice = createFakeVoiceService({ ownAiOrgs: [], guests: true, visits: true });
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

/** The owner's direct call with the agent, both in it. */
async function directCall() {
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id }, { pubsub: f.pubsub });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, dm.id);
  await f.db
    .update(schema.callParticipants)
    .set({ state: "in", joinedAt: clock })
    .where(eq(schema.callParticipants.callId, call.id));
  if (!(await seatOf(call.id, f.agent.id))) await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  later(5_000);
  return { dm, callId: call.id };
}

const seatOf = async (callId: string, agentId: string) =>
  (
    await f.db
      .select()
      .from(schema.callParticipants)
      .where(and(eq(schema.callParticipants.callId, callId), eq(schema.callParticipants.agentId, agentId)))
  )[0];

const bring = (callId: string, agentId = leo.id, by = f.owner.id) => inviteAgent(calls, by, f.org.id, callId, agentId);

/** Said in the call now: `u:<id>` or `a:<id>`. */
async function say(callId: string, speaker: string, text: string) {
  const [call] = await f.db.select().from(schema.calls).where(eq(schema.calls.id, callId));
  const startMs = clock.getTime() - (call as { startedAt: Date }).startedAt.getTime();
  await applyVoiceEvents(calls, [
    {
      id: crypto.randomUUID(),
      type: "utterances",
      callId,
      items: [{ speaker, startMs, endMs: startMs + 900, text, lang: "en" }],
    },
  ]);
  later(2_000);
}
const me = () => `u:${f.owner.id}`;

const ctxOf = (run: { id: string; agentId: string; channelId: string; triggerMessageId: string }) =>
  ({
    db: f.db,
    orgId: f.org.id,
    agentId: run.agentId,
    runId: run.id,
    channelId: run.channelId,
    threadRootId: run.triggerMessageId,
    triggerMessageId: run.triggerMessageId,
  }) as unknown as ToolContext;

/** Work asked aloud of an agent of the call: its run. */
async function handoff(callId: string, text: string, agentId: string) {
  const { messageId } = await voiceHandoff(calls, { callId, agentId, speaker: me(), text });
  await f.db.update(schema.messages).set({ createdAt: clock }).where(eq(schema.messages.id, messageId));
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, messageId));
  if (!run) throw new Error("no run of its own");
  return run;
}

/** One agent's run asks another; the run that then answers, or why it was refused. */
async function ask(run: Parameters<typeof ctxOf>[0], handle: string) {
  const ctx = ctxOf(run);
  const tool = (await createAskAgentToolSource().tools(ctx)).find((t) => t.name === "ask_agent");
  const out = await tool?.execute({ agent: `@${handle}`, question: "What did they agree on the launch?" }, ctx);
  if (out?.isError) return { refused: out.content as string };
  const [asked] = await f.db
    .select({ run: schema.agentRuns })
    .from(schema.agentRuns)
    .innerJoin(schema.agents, eq(schema.agents.id, schema.agentRuns.agentId))
    .where(eq(schema.agents.handle, handle))
    .orderBy(desc(schema.agentRuns.createdAt))
    .limit(1);
  if (!asked) throw new Error("nobody was asked");
  return { run: asked.run };
}

test("a colleague comes into the direct call of an agent, as its guest, where the voice service keeps the past from it", async () => {
  const { callId } = await directCall();
  const view = await bring(callId);
  expect(view.participants.find((p) => p.id === leo.id)).toMatchObject({ guest: true });
  expect(voice.joins.at(-1)).toMatchObject({ agentId: leo.id, visit: true });

  // One that can't: the right hand alone, as before.
  voice.setConfig({ calls: "on", orgs: "all", guests: true });
  forgetVoiceConfig();
  await expect(bring(callId, nina.id)).rejects.toMatchObject({ code: "call.agent_not_here" });
  await bring(callId, (await rightHandId(f.db, f.org.id)) ?? "");
});

test("a colleague stays out of two people's direct call, and of one of an agent they may not talk to", async () => {
  const kim = await addMember(f.db, f.org.id, "member", "kim");
  const dm = await openDm(f.db, f.owner.id, f.org.id, { userId: kim.id }, { pubsub: f.pubsub });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, dm.id);
  await expect(bring(call.id)).rejects.toMatchObject({ code: "call.agent_not_here" });

  const theirs = await openDm(f.db, kim.id, f.org.id, { agentId: f.agent.id }, { pubsub: f.pubsub });
  const { call: hers } = await startOrJoinCall(calls, kim.id, f.org.id, theirs.id);
  await f.db.update(schema.agents).set({ audienceMode: "owner" }).where(eq(schema.agents.id, leo.id));
  await expect(bring(hers.id, leo.id, kim.id)).rejects.toMatchObject({ name: "ForbiddenError" });
  await f.db.update(schema.agents).set({ audienceMode: leo.audienceMode }).where(eq(schema.agents.id, leo.id));
  const back = await f.db.select().from(schema.orgRoles).where(eq(schema.orgRoles.orgId, f.org.id));
  await everyoneWithout(f.db, f.org.id, "dm_agents");
  await expect(bring(hers.id, leo.id, kim.id)).rejects.toMatchObject({ name: "ForbiddenError" });
  for (const role of back) await f.db.update(schema.orgRoles).set(role).where(eq(schema.orgRoles.id, role.id));
  expect(await seatOf(hers.id, leo.id)).toBeUndefined();
});

test("asked aloud, a colleague comes into an agent's direct call only once its person called it", async () => {
  const { callId } = await directCall();
  const guest = await addMember(f.db, f.org.id, "member", "gil");
  await invitePerson(calls, f.owner.id, f.org.id, callId, guest.id);
  const invite = () =>
    voiceControl(calls, { callId, agentId: f.agent.id, speaker: me(), action: "invite", name: "Leo" }).then(
      () => "in",
      (e: { code?: string }) => e.code,
    );
  // Its person hasn't said the name.
  await say(callId, me(), "Who looks after the invoices?");
  expect(await invite()).toBe("call.not_named");
  await say(callId, `a:${f.agent.id}`, "Leo does. Should I call Leo in?");
  await say(callId, `u:${guest.id}`, "Yes, call Leo in");
  expect(await invite()).toBe("call.not_named");
  expect(await seatOf(callId, leo.id)).toBeUndefined();

  await say(callId, me(), "Call leo in, please");
  expect(await invite()).toBe("in");
  expect((await seatOf(callId, leo.id))?.invitedByUserId).toBe(f.owner.id);

  // Taken out, it comes back once they say its name again, or pick it in the list.
  await removeAgent(calls, f.owner.id, f.org.id, callId, leo.id);
  later(1_000);
  expect(await invite()).toBe("call.not_named");
  await say(callId, me(), "Bring Leo back");
  expect(await invite()).toBe("in");
  await removeAgent(calls, f.owner.id, f.org.id, callId, leo.id);
  await bring(callId);
  expect((await seatOf(callId, leo.id))?.state).toBe("in");

  // A name said long before the ask is no call.
  await say(callId, me(), "Nina wrote that page");
  later(61_000);
  const nobody = { callId, agentId: f.agent.id, speaker: me(), action: "invite" as const, name: "Nina" };
  await expect(voiceControl(calls, nobody)).rejects.toMatchObject({ code: "call.not_named" });
}, 30_000);

test("an agent's work brings a colleague in only when its person named them", async () => {
  const { callId } = await directCall();
  const invite = async (run: Parameters<typeof ctxOf>[0]) => {
    const tool = (await createCallVoiceToolSource(calls).tools(ctxOf(run))).find((t) => t.name === "invite_to_call");
    return tool?.execute({ name: "Leo" }, ctxOf(run));
  };
  await say(callId, me(), "Read me the supplier's page");
  const read = await handoff(callId, "Read me the supplier's page", f.agent.id);
  expect(await invite(read)).toMatchObject({ isError: true });
  expect(await seatOf(callId, leo.id)).toBeUndefined();

  await f.db.update(schema.agentRuns).set({ status: "done" });
  await say(callId, me(), "Call Leo in and go through it with him");
  const asked = await handoff(callId, "Call Leo in and go through it with him", f.agent.id);
  // However long that work took to get there.
  later(5 * 60_000);
  expect((await invite(asked))?.isError).toBeFalsy();
  expect((await seatOf(callId, leo.id))?.guest).toBe(true);
}, 30_000);

test("a name heard wrong is no dead end: the agent asks by the whole name, and a yes brings that colleague in", async () => {
  const { callId } = await directCall();
  await f.db.update(schema.agents).set({ name: "Leo Prado" }).where(eq(schema.agents.id, leo.id));
  const invite = () =>
    voiceControl(calls, { callId, agentId: f.agent.id, speaker: me(), action: "invite", name: "Leo Prado" });
  await say(callId, me(), "Call Theo Brado in");
  await expect(invite()).rejects.toMatchObject({
    code: "call.not_named",
    message: expect.stringContaining("whether to call Leo Prado in"),
  });
  await say(callId, `a:${f.agent.id}`, "Do you want me to call Leo Prado in?");
  await say(callId, me(), "Yes");
  await invite();
  expect((await seatOf(callId, leo.id))?.guest).toBe(true);
  await f.db.update(schema.agents).set({ name: leo.name }).where(eq(schema.agents.id, leo.id));
}, 30_000);

test("an agent is let in by what the voice service can do now, not by what it could a minute ago", async () => {
  const { callId } = await directCall();
  await bring(callId);
  voice.setConfig({ calls: "on", orgs: "all", guests: true });
  const { config } = voice;
  voice.config = async () => {
    await Bun.sleep(300);
    return config.call(voice);
  };
  later(3 * 60 * 60_000);
  await expect(bring(callId, nina.id)).rejects.toMatchObject({ code: "call.agent_not_here" });
});

test("who may no longer talk to an agent still sends it out of their own call", async () => {
  const kim = await addMember(f.db, f.org.id, "member", "kit");
  const dm = await openDm(f.db, kim.id, f.org.id, { agentId: f.agent.id }, { pubsub: f.pubsub });
  const { call } = await startOrJoinCall(calls, kim.id, f.org.id, dm.id);
  await bring(call.id, leo.id, kim.id);
  await f.db.update(schema.agents).set({ audienceMode: "owner" }).where(eq(schema.agents.id, leo.id));
  await removeAgent(calls, kim.id, f.org.id, call.id, leo.id);
  expect((await seatOf(call.id, leo.id))?.state).toBe("left");
  await f.db.update(schema.agents).set({ audienceMode: leo.audienceMode }).where(eq(schema.agents.id, leo.id));
});

test("what calls an agent in: its person's word, or their yes right after an agent asked about it by name", () => {
  const names = ["Leo Prado", "leo"];
  const mine = (text: string) => ({ userId: "me", agentId: null, text });
  const theirs = (text: string) => ({ userId: null, agentId: "ada", text });
  const guests = (text: string) => ({ userId: "gil", agentId: null, text });
  const called = (...lines: Parameters<typeof calledIn>[0]) => calledIn(lines, names, [], "me");
  expect(called(mine("chama o Léo aqui"))).toBe(true);
  expect(called(mine("レオ、leoさんを呼んで"))).toBe(true);
  expect(called(mine("the leopard one"))).toBe(false);
  expect(called(theirs("Should I call Leo in?"), mine("Yes, please"))).toBe(true);
  expect(called(theirs("Quer que eu chame o Leo?"), mine("pode"))).toBe(true);
  for (const lines of [
    [theirs("Should I call Leo in?")],
    [theirs("Should I call Leo in?"), guests("Yes")],
    [theirs("Should I call Leo in?"), mine("Of course not")],
    [theirs("Should I call Leo in?"), mine("What time is it?"), mine("Yes")],
    [theirs("Should I call Leo in?"), theirs("Or shall we go on?"), mine("Yes")],
    [theirs("Leo keeps the invoices."), mine("Ok")],
    [guests("Should we call Leo in?"), mine("Yes")],
  ])
    expect(called(...lines)).toBe(false);
  // Short names spelt loosely would be common words.
  expect(calledIn([mine("an invoice")], ["Ann"], [], "me")).toBe(false);
});

test("a name calls the agent it points to alone, never by a word of it nor by a name someone else has too", () => {
  const hears = (text: string, names: string[], others: string[] = []) =>
    calledIn([{ userId: "me", agentId: null, text }], names, others, "me");
  for (const [text, name] of [
    ["Read me the supplier's page", "The Analyst"],
    ["How many customer mails came in today?", "Customer Care"],
    ["O que ele disse ontem?", "O Financeiro"],
  ] as const)
    expect([name, hears(text, [name])]).toEqual([name, false]);
  expect(hears("Call the analyst in", ["The Analyst"])).toBe(true);
  expect(hears("Chama a Vera Costa", ["Vera Costa"], ["Vera Lima", "Vera"])).toBe(true);
  expect(hears("Chama a Vera Costa", ["Vera Lima"], ["Vera Costa", "Vera"])).toBe(false);
  expect(hears("Chama a Vera Costa", ["Vera"], ["Vera Costa"])).toBe(false);
  expect(hears("Chama a Vera", ["Vera"], ["Vera Costa"])).toBe(true);
  expect(hears("Chama a Vera Costa", ["Vera Costa", "vera2"], ["Véra Costa"])).toBe(false);
  expect(hears("Chama a vera2", ["Vera Costa", "vera2"], ["Véra Costa"])).toBe(true);
});

test("a yes is heard in every language the app speaks, and a no never is", () => {
  const yes = "Yes|sim, pode|Sí, claro|oui|Ja|sì|ja graag|tak|да, давай|evet|ya|はい、お願いします|네|好的|OK";
  for (const text of yes.split("|")) expect([text, saysYes(text)]).toEqual([text, true]);
  const no =
    "já chega|ya basta|please stop|pode parar|ok, wait|ok, but later|ja, später|oui, attends|好的，等一下|No|não|claro que não|ok, don't|nein|non|nie|нет|hayır|tidak|いいえ|아니요|不用|好像不用|はい、呼ばないで|tak usah|yesterday|";
  for (const text of no.split("|")) expect([text, saysYes(text)]).toEqual([text, false]);
});

test("work asked of an agent that came into another's call never reads that conversation", async () => {
  const { dm, callId } = await directCall();
  const lodi = (await rightHandId(f.db, f.org.id)) ?? "";
  const earlier = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: dm.id,
    author: { type: "person", userId: f.owner.id },
    body: "EARLIER-CHAT the green ladder",
    createdAt: clock,
  });
  await say(callId, me(), "EARLIER-SAID the green ladder");
  // Found by search from here on.
  await f.db.update(schema.agentRuns).set({ status: "done" });
  await drainOutbox(f.db, f.handlers);
  await bring(callId, lodi);
  await bring(callId);
  later(1_000);

  const reads = async (run: Parameters<typeof ctxOf>[0]) => {
    const ctx = ctxOf(run);
    const tools = await createContextToolSource(f.context).tools(ctx);
    const use = async (name: string, input: Record<string, unknown>) =>
      JSON.stringify(await tools.find((t) => t.name === name)?.execute(input, ctx));
    return [
      await use("read_call_transcript", { call_id: callId }),
      await use("read_conversation", { message: earlier.id }),
      await use("search_context", { query: "green ladder" }),
    ].map((found) => found.includes("EARLIER"));
  };
  const typed = async (agentId: string) => {
    const own = await openDm(f.db, f.owner.id, f.org.id, { agentId }, { pubsub: f.pubsub });
    const author = { type: "person" as const, userId: f.owner.id };
    const m = await insertMessage(f.db, { orgId: f.org.id, channelId: own.id, author, body: "What did we say?" });
    const [run] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId,
        channelId: own.id,
        threadRootId: m.id,
        triggerMessageId: m.id,
        trigger: "dm",
        hop: 0,
        status: "running",
      })
      .returning();
    if (!run) throw new Error("no run");
    return run;
  };
  const lodis = await handoff(callId, "What did we say?", lodi);
  const leos = await handoff(callId, "What did we say?", leo.id);
  expect(await reads(lodis)).toEqual([false, false, false]);
  expect(await reads(leos)).toEqual([false, false, false]);

  // Nor is the agent whose conversation it is asked for that work.
  const handle = f.agent.handle;
  for (const run of [lodis, leos]) expect((await ask(run, handle)).refused).toContain("can't be asked for this work");
  const { run: ninas } = await ask(leos, "nina");
  if (!ninas) throw new Error("a third agent may be asked");
  expect((await ask(ninas, handle)).refused).toContain("can't be asked for this work");
  // One at work for the person already takes the call's question in a run of its own.
  await f.db.update(schema.agentRuns).set({ status: "done" });
  const before = (await ask(await typed(leo.id), "nina")).run;
  if (!before) throw new Error("a third agent may be asked");
  await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, before.id));
  const again = await handoff(callId, "What did we say?", leo.id);
  const { run: apart } = await ask(again, "nina");
  expect(apart?.id).not.toBe(before.id);
  if (!apart) throw new Error("a third agent may be asked");
  expect((await ask(apart, handle)).refused).toContain("can't be asked for this work");
  const left = { type: "agent_state" as const, callId, agentId: leo.id, state: "left" as const, voice: "on" as const };
  await applyVoiceEvents(calls, [{ id: crypto.randomUUID(), ...left }]);
  expect((await ask(leos, handle)).refused).toContain("can't be asked for this work");

  // Asked in their own conversation, the right hand reads it as ever, and an agent asks whom it wants.
  await f.db.update(schema.agentRuns).set({ status: "done" });
  expect(await reads(await typed(lodi))).toEqual([true, true, true]);
  expect((await ask(await typed(leo.id), handle)).refused).toBeUndefined();
  // The call's own agent asks one that is in it.
  expect((await ask(await handoff(callId, "And the ladder?", f.agent.id), "leo")).refused).toBeUndefined();
}, 30_000);

test("at work in its own conversation with the person already, an agent that comes in still answers in the call", async () => {
  const { callId } = await directCall();
  await bring(callId);
  const own = await openDm(f.db, f.owner.id, f.org.id, { agentId: leo.id }, { pubsub: f.pubsub });
  const author = { type: "person" as const, userId: f.owner.id };
  const m = await insertMessage(f.db, { orgId: f.org.id, channelId: own.id, author, body: "Sort the invoices" });
  await f.db.insert(schema.agentRuns).values({
    orgId: f.org.id,
    agentId: leo.id,
    channelId: own.id,
    threadRootId: m.id,
    triggerMessageId: m.id,
    trigger: "dm",
    hop: 0,
    status: "running",
  });
  const asked = await handoff(callId, "How many are open?", leo.id);
  expect([asked.channelId, asked.status]).toEqual([own.id, "queued"]);
  await sayRunAnswer(calls, { callId, agentId: leo.id, runId: asked.id, text: "Twelve are open." });
  expect(voice.said.at(-1)).toMatchObject({ agentId: leo.id, text: "Twelve are open." });
});

test("what an agent that came in leaves for the person is said to be in their own conversation, never in the chat", async () => {
  const { callId } = await directCall();
  await bring(callId);
  await say(callId, me(), "Send the invoices");
  const visiting = await handoff(callId, "Send the invoices", leo.id);
  const ours = await handoff(callId, "Send the invoices", f.agent.id);
  const line = async (run: { id: string; agentId: string }, status: "waiting_approval" | "waiting_input") => {
    await sayRunAnswer(calls, { callId, agentId: run.agentId, runId: run.id, personId: f.owner.id, status });
    return voice.said.at(-1)?.text;
  };
  expect(await line(visiting, "waiting_approval")).toBe("I need your OK in our conversation before I go on.");
  expect(await line(ours, "waiting_approval")).toBe("I need your OK in the chat before I go on.");
  expect(await line(visiting, "waiting_input")).toBe("I need something from you in our conversation before I go on.");
  await f.db.insert(schema.agentQuestions).values({
    orgId: f.org.id,
    agentId: leo.id,
    runId: visiting.id,
    channelId: visiting.channelId,
    toolUseId: "ask",
    text: "Which month?",
    expiresAt: new Date("2099-01-01T00:00:00Z"),
  });
  expect(await line(visiting, "waiting_input")).toBe("Which month? You can answer in our conversation.");
});

test("the right hand's work in the person's own place never puts up the shared screen its tile shows there", async () => {
  const { callId } = await directCall();
  const lodi = (await rightHandId(f.db, f.org.id)) ?? "";
  await bring(callId, lodi);
  const run = await handoff(callId, "Show me the invoice", lodi);
  const tool = (await createCallVoiceToolSource(calls).tools(ctxOf(run))).find((t) => t.name === "share_call_screen");
  const out = await tool?.execute({ show: true }, ctxOf(run));
  expect(out).toMatchObject({ isError: true });
  expect(out?.content).toContain("out of sight");
  expect(voice.shared).toEqual([]);
});
