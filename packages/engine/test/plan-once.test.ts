import { expect, test } from "bun:test";
import { join } from "node:path";
import { schema } from "@agenteschat/db";
import { issuedBy } from "@agenteschat/db/testing";
import {
  type ArtifactContent,
  agentStatuses,
  countWaitingThreads,
  createAgent,
  createChannel,
  createConversationArtifact,
  insertMessage,
  listChannels,
  listDms,
  listMessages,
  listRecents,
  listThreads,
  listWorkingRuns,
  messageCards,
  openAgentDm,
  openPersonAgentDm,
  orgOverview,
  postPersonMessage,
  taskManager,
  withPersonFacts,
} from "../src";
import { addMember, insertRuns, setup } from "./fixtures";

/**
 * Every connection keeps the plan of each text a marked read (`planOnce`) has, some of them megabytes. A read whose text
 * changes with how much there is to read (a list of ids as `in ($1, $2, …)`) would fill the connections.
 */
test("a read planned once a connection has the same text in a small workspace and in a larger one", async () => {
  const f = await setup();
  const { db } = f;
  const [me, org] = [f.owner.id, f.org.id];
  const soon = new Date(Date.now() + 3_600_000);
  const post = (channelId: string, body: string, threadId?: string) =>
    postPersonMessage(f, me, org, channelId, { body, threadId });
  const member = await addMember(db, org, "member");
  const bare = await createChannel(db, me, org, { name: "bare" });
  await post(bare.id, "Hello");
  const busy = await createChannel(db, me, org, { name: "busy" });
  await db
    .insert(schema.channelMembers)
    .values([f.general, busy].map((c) => ({ orgId: org, channelId: c.id, userId: member.id })));
  /** A conversation as the apps open it: its page with replies and cards, and the thread of its first message. */
  const conversation = async (userId: string, channelId: string) => {
    const page = await listMessages(db, userId, org, channelId, { includeReplies: true });
    const cards = await messageCards(f.artifactDeps, userId, org, page);
    await withPersonFacts(db, userId, org, cards.artifacts);
    await listMessages(db, userId, org, channelId, { threadId: page[0]?.id });
    return [page.length, cards.artifacts.length, cards.approvals.length];
  };
  const pages = async () => {
    for (const reader of [me, member.id]) await conversation(reader, f.general.id);
    await listMessages(db, me, org, f.general.id);
    await listThreads(db, me, { orgId: org });
    await listThreads(db, me, { orgId: org, channelId: f.general.id });
    await countWaitingThreads(db, me, org);
    await listChannels(db, me, org);
    await listDms(db, me, org);
    await listRecents(db, me, org);
    await listWorkingRuns(db, me, org);
    await agentStatuses(db, me, org);
    await orgOverview(db, me, org);
    await taskManager(db, me, org, { doneToday: true });
  };
  const markedBy = async (read: () => Promise<unknown>) =>
    new Set((await issuedBy(read)).filter((text) => text.includes("/* plan once */")));
  const marked = () => markedBy(pages);

  /** A question, its reply, and an agent's message with all a message can carry. */
  const exchange = async (channelId: string) => {
    const { id: root } = await post(channelId, "A question");
    await post(channelId, "And more", root);
    const by = { orgId: org, channelId, agentId: f.agent.id };
    const cards = [
      { kind: "poll", question: "Which day?", options: ["Mon", "Fri"], multiple: false },
      { kind: "choices", questions: [{ question: "Now?", options: [{ label: "Yes" }, { label: "No" }] }] },
      {
        kind: "block",
        spec: { parts: [{ type: "slider", name: "n", label: "N", min: 1, max: 9, step: 1, value: 2 }] },
      },
    ] as ArtifactContent[];
    const artifacts = [];
    for (const content of cards) {
      const input = { title: content.kind, content } as never;
      const a = await createConversationArtifact(f.artifactDeps, { type: "agent", ...by }, org, input);
      artifacts.push({ id: a.id, version: a.version, title: a.title });
    }
    const vote = { artifactId: artifacts[0]?.id as string, orgId: org };
    await db.insert(schema.polls).values({ ...vote, runId: crypto.randomUUID(), closesAt: soon });
    await db.insert(schema.pollVotes).values({ ...vote, userId: me, option: 0 });
    const run = { ...by, threadRootId: root, triggerMessageId: root, trigger: "mention" as const, hop: 1 };
    const [{ id: runId } = { id: "" }] = await db
      .insert(schema.agentRuns)
      .values({ ...run, status: "done" })
      .returning();
    const [approval] = await db
      .insert(schema.approvals)
      .values({
        ...by,
        threadRootId: root,
        runId,
        toolUseId: crypto.randomUUID(),
        tool: "github.merge",
        scope: "github:write",
        params: {},
        actionHash: crypto.randomUUID(),
        title: "Merge a pull request",
        ownerUserId: me,
        expiresAt: soon,
      })
      .returning();
    const [work] = await db
      .insert(schema.agentWorks)
      .values({
        ...by,
        anchorMessageId: root,
        ownThread: true,
        title: "A report",
        status: "done",
        how: "agent",
        lastUpdateAt: new Date(),
        resultMessageId: root,
      })
      .returning();
    const { id: messageId } = await insertMessage(db, {
      orgId: org,
      channelId,
      threadId: null,
      author: { type: "agent", agentId: f.agent.id, runId, hop: 1 },
      body: "Done, see [[A page]]",
      meta: { artifacts, approvalId: approval?.id, longWork: { id: work?.id }, replyTo: { messageId: root } },
    });
    await db.insert(schema.messageReactions).values({ orgId: org, messageId, userId: me, reaction: "👍" });
  };

  await exchange(f.general.id);
  const dm = await openPersonAgentDm(db, org, me, f.agent.id);
  await post(dm.id, "Hello");
  await insertRuns(f, 1);
  const newAgent = (name: string) =>
    createAgent(
      db,
      me,
      org,
      { name, handle: name, role: "Helps", instructions: "Help.", credentialId: f.credential.id },
      { model: "claude-sonnet-5-6" },
    );
  // Work one agent asked of another, in their own conversation.
  const ada = await newAgent("ada");
  const between = { orgId: org, channelId: (await openAgentDm(db, org, f.agent.id, ada.id)).id };
  const handOver = async () => {
    const asked = { ...between, authorType: "agent" as const, authorAgentId: ada.id, body: "Have a look?" };
    const [ask] = await db.insert(schema.messages).values(asked).returning();
    if (!ask) throw new Error("no message");
    const run = { ...between, agentId: f.agent.id, trigger: "mention" as const, hop: 1 };
    await db.insert(schema.agentRuns).values({ ...run, threadRootId: ask.id, triggerMessageId: ask.id });
  };
  await handOver();
  const small = await marked();
  const bareTexts = await markedBy(() => conversation(me, bare.id));

  for (const n of [1, 2, 3]) {
    const agent = await newAgent(`agent-${n}`);
    await post((await openPersonAgentDm(db, org, me, agent.id)).id, "Hello");
    const channel = await createChannel(db, me, org, { name: `room-${n}` });
    const root = await post(channel.id, "A question");
    await post(channel.id, "And more", root.id);
  }
  await insertRuns(f, 4);
  await handOver();
  await handOver();
  for (let i = 0; i < 4; i++) await exchange(busy.id);
  const large = await marked();
  const busyTexts = await markedBy(async () => {
    expect(await conversation(me, busy.id)).toEqual([8, 12, 4]);
    expect(await conversation(member.id, busy.id)).toEqual([8, 12, 4]);
  });
  await f.close();

  expect([...large, ...bareTexts, ...busyTexts].filter((text) => !small.has(text))).toEqual([]);
  // Each place that marks one is read above, so a new one belongs there too. One has two texts: the approvals on a page,
  // for who sees them all and for who doesn't.
  const places = await Array.fromAsync(
    new Bun.Glob("**/*.ts").scan(join(import.meta.dir, "../src")),
    async (file) =>
      (await Bun.file(join(import.meta.dir, "../src", file)).text()).split(/planOnce(?:\(|: )/).length - 1,
  );
  expect(small.size).toBe(places.reduce((a, b) => a + b, 1));
});
