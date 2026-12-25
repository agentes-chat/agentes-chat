import { afterEach, describe, expect, test } from "bun:test";
import { and, desc, eq, schema } from "@agenteschat/db";
import { type ModelRequest, systemText } from "@agenteschat/providers";
import {
  type Agent,
  addChannelMember,
  buildRunContext,
  createAgent,
  createChannel,
  createFileArtifact,
  createThreadFromRange,
  drainOutbox,
  ForbiddenError,
  insertMessage,
  learnRun,
  listArtifacts,
  openPersonAgentDm,
  postPersonMessage,
  removeChannelMember,
  ValidationError,
} from "../src";
import { catchUpText } from "../src/catch-up";
import { triageSnapshot } from "../src/catch-up-triage";
import { askedFromOutside } from "../src/outsider";
import { loadTalkerSnapshot } from "../src/talker-snapshot";
import { addMember, type Fixture, setup } from "./fixtures";

type Post = Parameters<typeof postPersonMessage>[4];

let f: Fixture;
let ada: Agent;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

/** The fixture's `@dev` is in #general; Ada isn't. */
async function start(options: Parameters<typeof setup>[0] = {}) {
  f = await setup({ reply: () => ({ chunks: ["The images are too big."] }), ...options });
  ada = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    {
      name: "Ada",
      handle: "ada",
      role: "Speed",
      instructions: "ADA-ONLY: watch page speed.",
      credentialId: f.credential.id,
    },
    { model: "claude-sonnet-5-5" },
  );
}

const post = (input: Post, userId = f.owner.id, channelId = f.general.id) =>
  postPersonMessage(f, userId, f.org.id, channelId, input);
const ask = (input: Partial<Post> = {}, userId = f.owner.id) =>
  post({ body: "@ada why is this page slow?", askOnce: [ada.id], ...input }, userId);
const adasRuns = () =>
  f.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.agentId, ada.id))
    .orderBy(desc(schema.agentRuns.createdAt));
const adasRun = async () => {
  const [run] = await adasRuns();
  if (!run) throw new Error("Ada has no run");
  return run;
};
const settled = () => drainOutbox(f.db, f.handlers);
/** All the model read in Ada's last call: her own instructions are in no other agent's prompt. */
const read = () => {
  const request = f.provider.calls
    .map((c) => c.request)
    .filter((r) => systemText(r.system).includes("ADA-ONLY"))
    .at(-1);
  if (!request) throw new Error("Ada read nothing");
  return { text: `${systemText(request.system)}\n${JSON.stringify(request.messages)}`, request };
};
const toolNames = (request: ModelRequest) => (request.tools ?? []).map((t) => t.name);

describe("an agent asked once from outside the channel", () => {
  test("answers that message in the channel and stays out of it", async () => {
    await start();
    await ask();
    await settled();
    const run = await adasRun();
    expect(run.status).toBe("done");
    const [answer] = await f.db.select().from(schema.messages).where(eq(schema.messages.agentRunId, run.id));
    expect(answer).toMatchObject({ body: "The images are too big.", channelId: f.general.id, threadId: null });
    const members = await f.db
      .select()
      .from(schema.channelMembers)
      .where(and(eq(schema.channelMembers.channelId, f.general.id), eq(schema.channelMembers.agentId, ada.id)));
    expect(members).toEqual([]);
    // The next mention is only words again.
    await post({ body: "@ada and this one?" });
    await settled();
    expect(await adasRuns()).toHaveLength(1);
  });

  test("without the ask, her name in a message starts nothing", async () => {
    await start();
    await ask({ askOnce: undefined });
    expect(await adasRuns()).toEqual([]);
  });

  test("reads the message, and nothing else of the channel", async () => {
    await start({ contextTools: true });
    await f.db.update(schema.channels).set({ topic: "TOPIC-SECRET" }).where(eq(schema.channels.id, f.general.id));
    await addMember(f.db, f.org.id, "member", "caio").then((u) =>
      addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: u.id }).catch(() => {}),
    );
    const earlier = await post({ body: "EARLIER-SECRET", quiet: true });
    await post({ body: "ELSEWHERE-SECRET", threadId: earlier.id, quiet: true });
    await f.db.insert(schema.contextItems).values({
      orgId: f.org.id,
      kind: "note",
      scopeType: "agent",
      scopeId: ada.id,
      agentId: ada.id,
      channelIds: [f.general.id],
      content: "MEMORY-SECRET about why the page is slow",
      pinned: true,
    });
    await ask();
    await post({ body: "LATER-SECRET", quiet: true });
    await settled();
    const { text } = read();
    expect(text).toContain("why is this page slow?");
    expect(text).toContain("which you are not in");
    for (const secret of ["EARLIER", "ELSEWHERE", "MEMORY", "LATER", "TOPIC"])
      expect(text).not.toContain(`${secret}-SECRET`);
    expect(text).not.toContain("@dev");
    expect(text).not.toContain("caio");
  });

  test("asked in a thread, reads that thread whole", async () => {
    await start();
    await post({ body: "OTHER-SECRET", quiet: true });
    const root = await post({ body: "The page is live", quiet: true });
    await post({ body: "It has forty pictures", threadId: root.id, quiet: true });
    await ask({ threadId: root.id });
    await settled();
    const { text } = read();
    expect(text).toContain("The page is live");
    expect(text).toContain("It has forty pictures");
    expect(text).not.toContain("OTHER-SECRET");
  });

  test("asked in a thread made from the channel's talk, reads only what is in the thread", async () => {
    await start();
    const first = await post({ body: "RANGE-SECRET", quiet: true });
    const last = await post({ body: "RANGE-SECRET too", quiet: true });
    const thread = await createThreadFromRange(f, f.owner.id, {
      orgId: f.org.id,
      channelId: f.general.id,
      firstMessageId: first.id,
      lastMessageId: last.id,
      title: "Speed",
    });
    await ask({ threadId: thread.id });
    await settled();
    expect(read().text).not.toContain("RANGE-SECRET");
  });

  test("what another agent did in the channel stays out of what she reads", async () => {
    await start();
    await post({ body: "@dev check it" });
    await settled();
    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, f.agent.id));
    if (!run) throw new Error("no run");
    await f.db.insert(schema.agentRunSteps).values({
      orgId: f.org.id,
      runId: run.id,
      seq: 900,
      kind: "tool_result",
      data: { name: "read_file", content: "STEP-SECRET", isError: false },
    });
    const [reply] = await f.db.select().from(schema.messages).where(eq(schema.messages.agentRunId, run.id));
    // Quoting that agent's answer shows what was quoted, not what its run did.
    await ask({ replyTo: reply?.id });
    await settled();
    expect(read().text).not.toContain("STEP-SECRET");
  });

  test("a later message there never reaches her while she works, a reply under hers does", async () => {
    await start();
    const asked = await ask();
    await post({ body: "and the shop page too" });
    expect((await adasRun()).pendingMessageIds).toEqual([]);
    const reply = await post({ body: "only on phones", threadId: asked.id });
    expect((await adasRun()).pendingMessageIds).toEqual([reply.id]);
    expect(await adasRuns()).toHaveLength(1);
  });

  test("back after a wait, or answering while she works, she is told nothing said in the channel", async () => {
    await start();
    const asked = await ask();
    const run = await adasRun();
    await post({ body: "LATER-SECRET", quiet: true });
    const under = await post({ body: "Only on phones", threadId: asked.id, quiet: true });
    const trigger = { createdAt: new Date(asked.createdAt), meta: {} };
    const back = await catchUpText(f.db, run, trigger, { since: Date.now() - 60_000, why: "budget", mayPass: false });
    const checked = JSON.stringify(await triageSnapshot(f.db, run, trigger, "Ada", Date.now() - 60_000));
    const [message] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, under.id));
    const talked = JSON.stringify(
      await loadTalkerSnapshot(f.db, {
        run,
        agent: ada,
        message: message as NonNullable<typeof message>,
        live: false,
        waited: null,
        now: new Date(),
      }),
    );
    for (const text of [back, checked, talked]) expect(text).not.toContain("LATER-SECRET");
    expect(back).toContain("Only on phones");
  });

  test("the channel's files aren't listed for her", async () => {
    await start();
    await createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      channelId: f.general.id,
      title: "plan.txt",
      name: "plan.txt",
      bytes: new TextEncoder().encode("plan"),
      contentType: "text/plain",
    });
    const listed = async (agentId: string) =>
      (
        await listArtifacts(f.db, { type: "agent", agentId, channelId: f.general.id }, f.org.id, {
          requesterUserId: f.owner.id,
        })
      ).map((a) => a.title);
    expect(await listed(f.agent.id)).toEqual(["plan.txt"]);
    expect(await listed(ada.id)).toEqual([]);
  });

  test("she isn't given tools whose result would come back to her later", async () => {
    await start({ followUps: true, workTools: true, askAgent: true, contextTools: true });
    await ask();
    await post({ body: "@dev and you?" });
    await settled();
    const names = toolNames(read().request);
    const later = ["ask_agent", "follow_up", "tell_agent", "work_in_background"];
    expect(names).toContain("search_context");
    expect(names.filter((n) => later.includes(n))).toEqual([]);
    const devs = f.provider.calls.map((c) => c.request).find((r) => systemText(r.system).includes("Answer briefly."));
    expect(toolNames(devs as ModelRequest).filter((n) => later.includes(n))).toEqual(later);
  });

  test("she can't react to a message of the channel, only to one of the thread", async () => {
    await start({
      react: true,
      reply: (req) =>
        JSON.stringify(req.messages.at(-1)).includes("tool_result")
          ? { chunks: ["Done."] }
          : { chunks: [], toolUses: [{ name: "react", input: { emoji: "👍", to: "@dev" } }] },
    });
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
      body: "DEV-SECRET",
    });
    await ask();
    await settled();
    expect(await f.db.select().from(schema.messageReactions)).toEqual([]);
    expect(read().text).not.toContain("DEV-SECRET");
  });

  test("she learns from the thread, not from the channel", async () => {
    await start();
    await post({ body: "EARLIER-SECRET", quiet: true });
    await ask();
    await settled();
    const before = f.provider.calls.length;
    await learnRun(f.context, { orgId: f.org.id, runId: (await adasRun()).id });
    const learning = JSON.stringify(f.provider.calls.slice(before).map((c) => c.request));
    expect(learning).toContain("why is this page slow?");
    expect(learning).not.toContain("EARLIER-SECRET");
  });

  test("each ask thinks in a session of its own, never the channel's", async () => {
    await start();
    await ask();
    await settled();
    const first = await adasRun();
    await ask();
    const second = await adasRun();
    const session = async (run: typeof first) =>
      JSON.stringify((await buildRunContext(f.db, run, ada, { maxMessages: 30 })).sessionPrompt);
    const outside = [await session(first), await session(second)];
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: ada.id });
    expect(new Set([...outside, await session(second)]).size).toBe(3);
  });

  test("an agent taken out of the channel with a run in line reads as little", async () => {
    await start();
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: ada.id });
    await post({ body: "EARLIER-SECRET", quiet: true });
    await post({ body: "@ada why is this page slow?" });
    const run = await adasRun();
    expect(await askedFromOutside(f.db, run)).toBe(false);
    await removeChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: ada.id });
    expect(await askedFromOutside(f.db, run)).toBe(true);
    await settled();
    expect(read().text).not.toContain("EARLIER-SECRET");
  });
});

describe("who may ask once, and where", () => {
  test("only who could add the agent to the channel", async () => {
    await start();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id }).catch(() => {});
    await expect(ask({}, bia.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await adasRuns()).toEqual([]);
    // The same message without the ask goes.
    await ask({ askOnce: undefined }, bia.id);
  });

  test("only in a channel", async () => {
    await start();
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    await expect(
      post({ body: "@ada why is this page slow?", askOnce: [ada.id] }, f.owner.id, dm.id),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  test("an agent the message doesn't name, or one of the channel, is no ask", async () => {
    await start();
    await ask({ body: "why is this page slow?" });
    expect(await adasRuns()).toEqual([]);
    await ask({ body: "@dev why is this page slow?", askOnce: [f.agent.id, ada.id] });
    await settled();
    expect(await adasRuns()).toEqual([]);
    const devs = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, f.agent.id));
    expect(devs).toHaveLength(1);
  });

  test("in a private channel too", async () => {
    await start();
    const room = await createChannel(f.db, f.owner.id, f.org.id, { name: "launch", visibility: "private" });
    await post({ body: "@ada why is this page slow?", askOnce: [ada.id] }, f.owner.id, room.id);
    await settled();
    expect((await adasRun()).status).toBe("done");
  });
});
