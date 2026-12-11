import { afterEach, describe, expect, test } from "bun:test";
import { asc, eq, schema } from "@agenteschat/db";
import {
  type AgentRun,
  consultationConversation,
  createAgent,
  insertMessage,
  listMessages,
  openDm,
  reportHandOffs,
  type ToolContext,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const addAgent = (name: string) =>
  createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name, handle: name.toLowerCase(), role: "Engineering", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );

/** A run of @dev on the person's top-level message in `channelId`. */
async function devRun(body: string, channelId = f.general.id) {
  const trigger = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId,
    author: { type: "person", userId: f.owner.id },
    body,
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
      stretchId: trigger.id,
    })
    .returning();
  if (!run) throw new Error("no run");
  return run;
}

const ctxOf = (run: AgentRun): ToolContext => ({
  db: f.db,
  orgId: run.orgId,
  agentId: run.agentId,
  runId: run.id,
  channelId: run.channelId,
  threadRootId: run.threadRootId,
  triggerMessageId: run.triggerMessageId,
  replyInThread: run.replyInThread,
});

const call = async (run: AgentRun, name: "tell_agent" | "ask_agent", input: Record<string, unknown>) => {
  if (!f.tools) throw new Error("no tools");
  const out = await f.tools.invoke(ctxOf(await runOf(run.id)), { toolUseId: `tu_${crypto.randomUUID()}`, name, input });
  return out.type === "result" ? out.output : null;
};
const tell = (run: AgentRun, agent: string, message: string, more: Record<string, unknown> = {}) =>
  call(run, "tell_agent", { agent, message, ...more });

const consultations = () =>
  f.db
    .select()
    .from(schema.agentConsultations)
    .orderBy(asc(schema.agentConsultations.createdAt), asc(schema.agentConsultations.id));
const works = () => f.db.select().from(schema.agentWorks).orderBy(asc(schema.agentWorks.startedAt));
const runOf = async (id: string | null | undefined) => {
  const [run] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.id, id ?? ""));
  if (!run) throw new Error("no run");
  return run;
};

/** @dev hands the job to @atlas, which hands part of it on to @mila: the chain of one request. */
async function chain() {
  const atlas = await addAgent("Atlas");
  const mila = await addAgent("Mila");
  const dev = await devRun("@dev ship the pricing page");
  await tell(dev, "@atlas", "Ship the pricing page.");
  const toAtlas = (await consultations())[0];
  const atlasRun = await runOf(toAtlas?.targetRunId);
  await tell(atlasRun, "@mila", "Write the pricing page's copy.");
  const toMila = (await consultations()).find((c) => c.askerRunId === atlasRun.id);
  return { atlas, mila, dev, atlasRun, toAtlas, toMila };
}

describe("one subject, one thread: a turn that hands work on goes on under the message that asked", () => {
  test("the hand-off moves the turn under the person's message, and every work of the chain reports there", async () => {
    f = await setup({ askAgent: true });
    const { dev } = await chain();
    expect((await runOf(dev.id)).replyInThread).toBe(true);
    const all = await works();
    expect(all).toHaveLength(2);
    for (const w of all) expect(w).toMatchObject({ channelId: f.general.id, handedThreadId: dev.triggerMessageId });
  });

  test("in a DM with the agent too", async () => {
    f = await setup({ askAgent: true });
    await addAgent("Atlas");
    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    const dev = await devRun("ship the pricing page", dm.id);
    await tell(dev, "@atlas", "Ship the pricing page.");
    expect((await runOf(dev.id)).replyInThread).toBe(true);
    expect((await works())[0]).toMatchObject({ channelId: dm.id, handedThreadId: dev.triggerMessageId });
  });

  test("news only (heads_up) leaves the turn where it answers", async () => {
    f = await setup({ askAgent: true });
    await addAgent("Atlas");
    const dev = await devRun("@dev tell atlas the deploy finished");
    await tell(dev, "@atlas", "The deploy finished.", { heads_up: true });
    expect((await runOf(dev.id)).replyInThread).toBe(false);
  });

  test("the thread lists every hand-off of the chain on its root, in start order, with its real asker", async () => {
    f = await setup({ askAgent: true });
    const { atlas, mila, dev, toAtlas, toMila } = await chain();
    const thread = await listMessages(f.db, f.owner.id, f.org.id, f.general.id, { threadId: dev.triggerMessageId });
    const [root] = thread;
    expect(root?.id).toBe(dev.triggerMessageId);
    expect(root?.handedWorks?.map((w) => [w.handedBy?.agentId, w.agentId])).toEqual([
      [f.agent.id, atlas.id],
      [atlas.id, mila.id],
    ]);
    expect(thread.slice(1).flatMap((m) => m.handedWorks ?? [])).toEqual([]);
    // The main timeline keeps the message and its thread, no work lines.
    const top = await listMessages(f.db, f.owner.id, f.org.id, f.general.id);
    expect(top.flatMap((m) => m.handedWorks ?? [])).toEqual([]);
    // A line down the chain opens from here, though its asker answered in the agents' DM.
    for (const c of [toAtlas, toMila])
      expect((await consultationConversation(f.db, f.org.id, f.general.id, c?.id ?? ""))?.consultation.id).toBe(
        c?.id ?? "",
      );
  });
});

describe("one coordinator per job", () => {
  for (const tool of ["tell_agent", "ask_agent"] as const)
    test(`${tool} to an agent a delegate already brought in starts nothing and names the lead`, async () => {
      f = await setup({ askAgent: true });
      const { dev, mila } = await chain();
      const before = (await consultations()).length;
      const out = await call(
        dev,
        tool,
        tool === "tell_agent"
          ? { agent: "@mila", message: "Write the pricing copy." }
          : { agent: "@mila", question: "What copy goes on the pricing page?" },
      );
      expect(out?.content).toBe("@mila is already on this through @atlas; its result reaches you. Carry on.");
      expect(out?.data).toMatchObject({ agentNote: { duplicate: true, agentId: mila.id, through: "atlas" } });
      expect(await consultations()).toHaveLength(before);
    });

  test("a later turn of the same agent in that thread is held to it too", async () => {
    f = await setup({ askAgent: true });
    const { dev } = await chain();
    const said = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: dev.triggerMessageId,
      author: { type: "person", userId: f.owner.id },
      body: "@dev and the copy?",
    });
    const [later] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: dev.triggerMessageId,
        triggerMessageId: said.id,
        trigger: "mention",
        hop: 1,
        stretchId: said.id,
      })
      .returning();
    if (!later) throw new Error("no run");
    const out = await tell(later, "@mila", "Write the pricing copy.");
    expect(out?.content).toContain("through @atlas");
  });

  test("once the lead's hand-off closed, the agent may be asked again", async () => {
    f = await setup({ askAgent: true });
    const { dev, toMila } = await chain();
    await f.db
      .update(schema.agentConsultations)
      .set({ status: "answered", answer: "Done.", answeredAt: new Date() })
      .where(eq(schema.agentConsultations.id, toMila?.id ?? ""));
    const out = await tell(dev, "@mila", "Now the FAQ copy.");
    expect(out?.content).not.toContain("already on this");
  });
});

describe("a lead still waiting on its helpers doesn't wake the agent above it", () => {
  for (const helperOpen of [true, false])
    test(`the lead's result posted home, its helper ${helperOpen ? "still out" : "back"}`, async () => {
      f = await setup({ askAgent: true, judge: (kind) => (kind === "hand_off_next" ? 0.9 : undefined) });
      const { dev, toAtlas, toMila, atlasRun } = await chain();
      await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, dev.id));
      // Atlas's report reached the person and its row closed.
      const home = await insertMessage(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        threadId: dev.triggerMessageId,
        author: { type: "agent", agentId: atlasRun.agentId, runId: atlasRun.id, hop: atlasRun.hop },
        body: "The page is up; the copy is coming.",
      });
      await f.db
        .update(schema.agentWorks)
        .set({ resultMessageId: home.id, status: "done", finishedAt: new Date() })
        .where(eq(schema.agentWorks.consultationId, toAtlas?.id ?? ""));
      await f.db
        .update(schema.agentConsultations)
        .set({ status: "answered", answer: "The page is up.", answeredAt: new Date() })
        .where(eq(schema.agentConsultations.id, toAtlas?.id ?? ""));
      if (!helperOpen)
        await f.db
          .update(schema.agentConsultations)
          .set({ status: "answered", answer: "Copy written.", answeredAt: new Date() })
          .where(eq(schema.agentConsultations.id, toMila?.id ?? ""));
      await reportHandOffs({ db: f.db, pubsub: f.pubsub, judge: f.context.judge }, await runOf(dev.id));
      const devRuns = (await f.db.select().from(schema.agentRuns)).filter((r) => r.agentId === f.agent.id);
      expect(devRuns.length).toBe(helperOpen ? 1 : 2);
    });
});
