import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createFakeVoiceService, type FakeVoiceService } from "@agenteschat/adapters";
import { eq, schema, sql } from "@agenteschat/db";
import {
  applyVoiceEvents,
  type CallsEngine,
  cancelRun,
  createAgent,
  createChannel,
  createJobHandlers,
  drainOutbox,
  endCall,
  expireConsultations,
  forgetVoiceConfig,
  inviteAgent,
  openDm,
  startOrJoinCall,
  voiceControl,
  voiceHandoff,
} from "../src";
import { askingCallOf } from "../src/calls/tools";
import { executeRun } from "../src/executor";
import { inAgentDm, lastText } from "./consultation-fixtures";
import { computerAgent, post, scriptedComputerBrain, statusOf } from "./engine-brains-fixtures";
import { addMember, type Fixture, setup } from "./fixtures";

/**
 * What a person asks an agent out loud in a call and only its colleagues can answer: the call's work goes on until
 * their answers are said, and stops with them.
 */

const WAITING = { step: "Waiting for another agent's answer" };

let f: Fixture;
let voice: FakeVoiceService;
let calls: CallsEngine;
/** The colleagues' runs wait here for the test to run them. */
let held: string[] = [];
/** What each colleague answers, by handle. */
const says: Record<string, string> = { stock: "There are 64 lamps.", yard: "Two chairs." };
let stock: { id: string };
let yard: { id: string };
let judged: string | undefined;
/** What each model call read, and the tools it had. */
let requests: { from: "asker" | "colleague"; read: string; tools: string[] }[] = [];

beforeAll(async () => {
  f = await setup({
    askAgent: true,
    sayNow: true,
    judge: (kind) => (kind === "follow_through" ? judged : undefined),
    reply: (req) => {
      const all = lastText(req);
      // What the turn is for: the conversation before it is in the same text.
      const last = all.slice(
        Math.max(0, all.lastIndexOf("out loud just now"), all.lastIndexOf("your question to @") - 5),
      );
      const tools = (req.tools ?? []).map((t) => t.name);
      requests.push({ from: inAgentDm(req) ? "colleague" : "asker", read: all, tools });
      if (inAgentDm(req)) {
        return { chunks: [says[last.includes("chairs") ? "yard" : "stock"] ?? ""] };
      }
      const heard = /your question to @\w+\]: ([^"\\]+)/.exec(last);
      if (heard) return { chunks: [`They say: ${heard[1]}`] };
      if (last.includes("tool_result")) return { chunks: ["I asked them."] };
      const ask = (agent: string, question: string) => ({ name: "ask_agent", input: { agent, question } });
      const asks = [
        ...(last.includes("lamps") ? [ask("@stock", "How many lamps are left?")] : []),
        ...(last.includes("chairs") ? [ask("@yard", "How many chairs are left?")] : []),
      ];
      if (asks.length) return { chunks: [], toolUses: asks };
      return { chunks: ["Sure."] };
    },
  });
  const colleague = (name: string) =>
    createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      {
        name,
        handle: name.toLowerCase(),
        role: name,
        credentialId: f.credential.id,
        audienceMode: "everyone",
      },
      { model: f.agent.model },
    );
  stock = await colleague("Stock");
  yard = await colleague("Yard");
});
afterAll(() => f.close());

beforeEach(async () => {
  await f.db.update(schema.calls).set({ state: "ended", endedAt: new Date() }).where(eq(schema.calls.state, "live"));
  await f.db.delete(schema.agentConsultations);
  await f.db.update(schema.agentRuns).set({ status: "done", pendingMessageIds: [], afterMessageIds: [] });
  await f.db.delete(schema.outbox);
  // Each test's agents read their own conversations alone.
  await f.db.delete(schema.messages);
  forgetVoiceConfig();
  voice = createFakeVoiceService({ ownAiOrgs: [], guests: true });
  calls = {
    db: f.db,
    pubsub: f.pubsub,
    voice,
    gateway: f.gateway,
    replyModel: async () => f.agent.model,
    recapModel: async () => f.agent.model,
  };
  held = [];
  requests = [];
  judged = undefined;
});

const jobDeps = () => ({ ...f.jobDeps, calls });

/** Every job but the colleagues' runs, which wait in `held`. */
async function drain() {
  const handlers = createJobHandlers(jobDeps());
  await drainOutbox(f.db, {
    ...handlers,
    "agent_run.execute": async (job, ...rest) => {
      const id = String(job.payload.runId);
      if ((await runOf(id)).agentId !== f.agent.id) held.push(id);
      else return handlers["agent_run.execute"]?.(job, ...rest);
    },
  });
}

async function runOf(id: string) {
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, id));
  if (!run) throw new Error("no run");
  return run;
}

/** That colleague does its work, and everything it leads to happens. */
async function answers(agent: { id: string }) {
  for (const id of held)
    if ((await runOf(id)).agentId === agent.id) await executeRun(jobDeps(), id, { finalAttempt: true });
  await drain();
}

async function join(channelId: string) {
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, channelId);
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id).catch(() => {});
  await applyVoiceEvents(calls, [
    {
      id: crypto.randomUUID(),
      type: "agent_state",
      callId: call.id,
      agentId: f.agent.id,
      state: "joined",
      voice: "on",
    },
  ]);
  return call;
}

/** The person's own conversation with the agent, in a call. */
const directCall = async () =>
  join((await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id }, { pubsub: f.pubsub })).id);

const ask = async (callId: string, text: string, userId = f.owner.id) => {
  await voiceHandoff(calls, { callId, agentId: f.agent.id, speaker: `u:${userId}`, text });
  await drain();
};

const stop = (callId: string, userId = f.owner.id) =>
  voiceControl(calls, { callId, agentId: f.agent.id, speaker: `u:${userId}`, action: "stop_work" });

/** What the call heard, and whether the work went on after each. */
const heard = () => voice.said.map((s) => [s.text, s.more === true] as const);
const chat = async (channelId: string) =>
  (
    await f.db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.channelId, channelId))
      .orderBy(schema.messages.createdAt)
  )
    .filter((m) => !m.meta.notice)
    .map((m) => m.body);
const asked = () => f.db.select().from(schema.agentConsultations).orderBy(schema.agentConsultations.createdAt);

test("the work goes on while a colleague is out, and ends as its answer is said", async () => {
  const call = await directCall();
  await ask(call.id, "How many lamps are left?");
  expect(heard()).toEqual([["I asked them.", true]]);
  expect(voice.said[0]?.askedBy).toBe(`u:${f.owner.id}`);
  expect(voice.nows.at(-1)).toMatchObject(WAITING);
  await answers(stock);
  expect(heard()).toEqual([
    ["I asked them.", true],
    ["They say: There are 64 lamps.", false],
  ]);
  expect(voice.nows.at(-1)).toMatchObject({ step: null });
  expect(await chat(call.channelId)).toEqual([]);
});

test("an answer that only says whom it asked ends its turn, though it reads as a promise", async () => {
  judged = "continue";
  const call = await directCall();
  await ask(call.id, "How many lamps are left?");
  // The turn that asked, and the one that says so: none more before the call hears it.
  expect(requests).toHaveLength(2);
  expect(requests[0]?.read).toContain("ask_agent is your very first step");
  expect(heard()).toEqual([["I asked them.", true]]);
});

test("a colleague that fails, or never answers in time, ends the work too", async () => {
  const call = await directCall();
  await ask(call.id, "How many lamps are left?");
  await cancelRun(f, f.owner.id, f.org.id, held[0] ?? "");
  await drain();
  expect(heard().map(([, more]) => more)).toEqual([true, false]);

  held = [];
  voice.said.length = 0;
  await ask(call.id, "How many lamps are left?");
  expect(heard()).toEqual([["I asked them.", true]]);
  await f.db
    .update(schema.agentRuns)
    .set({ status: "done" })
    .where(eq(schema.agentRuns.id, held[0] ?? ""));
  await expireConsultations({ db: f.db, pubsub: f.pubsub }, new Date(Date.now() + 24 * 3600_000));
  await drain();
  expect((await asked()).at(-1)?.status).toBe("expired");
  expect(heard().map(([, more]) => more)).toEqual([true, false]);
});

test("with two colleagues out, the first answer is said and the work goes on until the second", async () => {
  const call = await directCall();
  await ask(call.id, "How many lamps are left, and how many chairs?");
  await answers(stock);
  expect(heard()).toEqual([
    ["I asked them.", true],
    ["They say: There are 64 lamps.", true],
  ]);
  expect(voice.nows.at(-1)).toMatchObject(WAITING);
  await answers(yard);
  expect(heard().at(-1)).toEqual(["They say: Two chairs.", false]);
});

test("the answer to someone else in the call ends their work, while a colleague is out for another", async () => {
  const room = await createChannel(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "two-ask", visibility: "public" },
    { pubsub: f.pubsub },
  );
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const call = await join(room.id);
  const other = await addMember(f.db, f.org.id, "member", "two-ask-other");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: other.id });
  await startOrJoinCall(calls, other.id, f.org.id, room.id);
  await ask(call.id, "How many lamps are left?");
  await ask(call.id, "Are you there?", other.id);
  expect(voice.said.at(-1)).toMatchObject({ text: "Sure.", askedBy: `u:${other.id}` });
  expect(voice.said.at(-1)?.more).toBeUndefined();
  // The agent itself still waits.
  expect(voice.nows.at(-1)).toMatchObject(WAITING);
});

test("hung up in between, the answer goes to the chat, once, and nothing more is said", async () => {
  const call = await directCall();
  await ask(call.id, "How many lamps are left?");
  await endCall(calls, call.id, "empty");
  const before = (await chat(call.channelId)).length;
  await answers(stock);
  expect(heard()).toEqual([["I asked them.", true]]);
  expect((await chat(call.channelId)).slice(before)).toEqual(["They say: There are 64 lamps."]);
});

test("stop stops the colleague of a run that ended: nobody is woken and nothing is said later", async () => {
  const call = await directCall();
  await ask(call.id, "How many lamps are left?");
  const [theirs] = held;
  await stop(call.id);
  await drain();
  expect((await runOf(theirs ?? "")).status).toBe("canceled");
  expect(await asked()).toMatchObject([{ status: "failed", closeReason: "chain_stopped" }]);
  // One word that ends the work, with nothing in it.
  expect(heard()).toEqual([
    ["I asked them.", true],
    ["", false],
  ]);
  expect(requests.filter((r) => r.from === "asker")).toHaveLength(2);
  await answers(stock);
  expect(requests.filter((r) => r.from === "asker")).toHaveLength(2);
  expect(voice.said).toHaveLength(2);
  expect(await chat(call.channelId)).toEqual([]);
});

test("stopped from the app instead, the call hears that the work is over", async () => {
  const call = await directCall();
  await ask(call.id, "How many lamps are left?");
  const [c] = await asked();
  await cancelRun(f, f.owner.id, f.org.id, c?.askerRunId ?? "", { chain: true });
  await drain();
  expect(heard().at(-1)).toEqual(["", false]);
});

test("a colleague asked from a call has a person waiting on it: no wait before it starts, first in its computer's line", async () => {
  const machineId = await computerAgent(f, {});
  await f.db.update(schema.agents).set({ machineId: null, brain: "model" }).where(eq(schema.agents.id, f.agent.id));
  await f.db.update(schema.agents).set({ machineId, brain: "claude_code" }).where(eq(schema.agents.id, stock.id));
  try {
    const { brain, seen } = scriptedComputerBrain((n) => [
      n === 0
        ? { type: "error", code: "busy", message: "The computer is busy.", retryable: true }
        : { type: "done", text: "There are 64 lamps." },
    ]);
    const deps = {
      ...jobDeps(),
      brains: { claude_code: () => brain },
      machines: { status: async (id: string) => statusOf(id) },
    };
    // Work of the colleague's own waits for room there.
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId: stock.id });
    const own = await post(f, "@stock tidy up");
    const line = { roomPeople: true, roomWaitSince: 1, waitingForBrain: { code: "busy", waitId: "w1" } };
    const waiting = eq(schema.agentRuns.triggerMessageId, own.id);
    const inLine = await f.db
      .update(schema.agentRuns)
      .set({ status: "waiting_input", waitingMachineId: machineId, transcript: sql`${JSON.stringify(line)}::jsonb` })
      .where(waiting)
      .returning();
    expect(inLine).toHaveLength(1);
    await f.db.delete(schema.outbox);
    const call = await directCall();
    await ask(call.id, "How many lamps are left?");
    const [id] = held;
    expect(await askingCallOf(f.db, await runOf(id ?? ""))).toMatchObject({
      callId: call.id,
      askerAgentId: f.agent.id,
      personId: f.owner.id,
    });
    await f.db.update(schema.agentRuns).set({ status: "canceled", waitingMachineId: null }).where(waiting);
    await executeRun(deps, id ?? "", { finalAttempt: true });
    expect(seen).toMatchObject([{ personWaiting: true }]);
    expect(seen[0]?.inCall).toBeUndefined();
    // Refused for room, it keeps that place in the line.
    expect(await runOf(id ?? "")).toMatchObject({ status: "waiting_input", transcript: { roomPeople: true } });
  } finally {
    await f.db.update(schema.agents).set({ machineId: null, brain: "model" }).where(eq(schema.agents.id, stock.id));
  }
});
