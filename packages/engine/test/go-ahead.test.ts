import { afterEach, describe, expect, test } from "bun:test";
import { createMemoryRateLimiter } from "@agenteschat/adapters";
import { eq, schema, sql } from "@agenteschat/db";
import type { ModelRequest } from "@agenteschat/providers";
import {
  addChannelMember,
  addReaction,
  claimLink,
  confirmLink,
  drainOutbox,
  endsAsking,
  insertMessage,
  listMembers,
  loadReplyPolicy,
  type Message,
  mintLinkCode,
  openPersonAgentDm,
  postPersonMessage,
  reactFromSurface,
  removeReaction,
  runAuthority,
  setSurface,
  splitLastQuestion,
} from "../src";
import { addMember, everyoneWithout, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  setSurface(null);
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const ASK = "The report is ready.\n\nShall I publish it?";
const lastText = (req: ModelRequest) => JSON.stringify(req.messages.at(-1)?.content);
const reply = (req: ModelRequest) => ({ chunks: [lastText(req).includes("reacted 👍") ? "Published." : ASK] });

const agentRuns = () => f.db.select().from(schema.agentRuns).orderBy(schema.agentRuns.createdAt);
const agentMessages = async () =>
  (await f.db.select().from(schema.messages).orderBy(schema.messages.id)).filter((m) => m.authorType === "agent");
const notices = async () => (await agentMessages()).filter((m) => m.meta.notice);
const thumb = (m: { id: string }, userId = f.owner.id, reaction = "+1") =>
  addReaction(f.db, userId, f.org.id, m.id, reaction, f.pubsub, { goAhead: true });
const member = async (name: string) => {
  const user = await addMember(f.db, f.org.id, "member", name);
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: user.id }).catch(() => {});
  return user;
};

/** The owner asks the agent in #general and it ends asking them back. */
async function asked(): Promise<Message> {
  f = await setup({ reply });
  await postPersonMessage(f, f.owner.id, f.org.id, f.general.id, { body: "@dev write the report" });
  await drainOutbox(f.db, f.handlers);
  const question = (await agentMessages()).at(-1);
  if (question?.body !== ASK) throw new Error("the agent didn't ask");
  return question as Message;
}

/** What the agent says by itself in the owner's DM with it. */
async function inDm(body: string, meta: Record<string, unknown> = {}) {
  f = await setup({ reply });
  const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
  return insertMessage(f.db, {
    orgId: f.org.id,
    channelId: dm.id,
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
    body,
    meta,
  });
}

describe("a 👍 on an agent's question is the asked person's yes", () => {
  test("it starts one run for that person, which reads the question and answers beside it", async () => {
    const question = await asked();
    await thumb(question);
    const runs = await agentRuns();
    expect(runs).toHaveLength(2);
    const run = runs[1];
    if (!run) throw new Error("no run");
    expect(await runAuthority(f.db, run)).toMatchObject({ kind: "person", personId: f.owner.id });
    // They said yes to it: it can't end the turn saying nothing.
    expect((await loadReplyPolicy(f.db, f.org.id, run.id))?.mayPass).toBe(false);
    await drainOutbox(f.db, f.handlers);
    expect(lastText(f.provider.calls.at(-1)?.request as ModelRequest)).toContain("Shall I publish it?");
    const answer = (await agentMessages()).at(-1);
    expect(answer).toMatchObject({ body: "Published.", threadId: question.threadId, channelId: question.channelId });
  });

  test("once: taking it away and giving it again, or together, starts nothing more", async () => {
    const question = await asked();
    await thumb(question);
    await removeReaction(f.db, f.owner.id, f.org.id, question.id, "+1");
    await thumb(question);
    expect(await notices()).toHaveLength(1);
    // The mark alone holds it, whatever the notice's own message says about the talk going on.
    await f.db.delete(schema.messages).where(sql`${schema.messages.meta} ? 'notice'`);
    await removeReaction(f.db, f.owner.id, f.org.id, question.id, "+1");
    await thumb(question);
    expect(await notices()).toHaveLength(0);
  });

  test("two people it names both give one: one start", async () => {
    f = await setup({ reply });
    const bia = await member("bia");
    const caio = await member("caio");
    await listMembers(f.db, f.org.id); // assigns their handles
    const question = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
      body: "@bia @caio shall I publish it?",
    });
    expect(question.mentionedUserIds.sort()).toEqual([bia.id, caio.id].sort());
    await thumb(question, f.owner.id);
    expect(await notices()).toHaveLength(0);
    await Promise.all([thumb(question, bia.id), thumb(question, caio.id)]);
    expect(await notices()).toHaveLength(1);
  });

  test("another person's starts nothing", async () => {
    const question = await asked();
    await thumb(question, (await member("bia")).id);
    expect(await notices()).toHaveLength(0);
    expect(await agentRuns()).toHaveLength(1);
  });

  test("nor does another emoji, or an AI app reacting in their name", async () => {
    const question = await asked();
    await thumb(question, f.owner.id, "🎉");
    await thumb(question, f.owner.id, "-1");
    await addReaction(f.db, f.owner.id, f.org.id, question.id, "+1", f.pubsub);
    expect(await notices()).toHaveLength(0);
  });

  test("nor one on a question already answered, in the channel or in the thread under it", async () => {
    const question = await asked();
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: question.threadId ?? question.id,
      author: { type: "person", userId: f.owner.id },
      body: "Not yet",
    });
    await thumb(question);
    expect(await notices()).toHaveLength(0);
  });

  test("the agent's own sticker after its question leaves it open", async () => {
    const question = await inDm("Shall I publish it?");
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: question.channelId,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
      body: "sticker",
      meta: { mediaAfter: question.id },
    });
    await thumb(question);
    expect(await notices()).toHaveLength(1);
  });

  test("a person who may no longer talk to the agent starts nothing", async () => {
    const question = await inDm("Shall I publish it?");
    await f.db
      .update(schema.agents)
      .set({ audienceMode: "people", audienceUserIds: [], ownerUserId: null })
      .where(eq(schema.agents.id, f.agent.id));
    await thumb(question);
    expect(await notices()).toHaveLength(0);
  });

  test("nor one whose roles keep them out of DMs with agents, and their reaction still counts", async () => {
    f = await setup({ reply });
    const bia = await member("bia");
    const dm = await openPersonAgentDm(f.db, f.org.id, bia.id, f.agent.id);
    const question = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
      body: "Shall I publish it?",
    });
    await everyoneWithout(f.db, f.org.id, "dm_agents");
    expect(await thumb(question, bia.id)).toEqual([{ reaction: "+1", count: 1, userIds: [bia.id], agentIds: [] }]);
    expect(await notices()).toHaveLength(0);
  });

  test("a question one agent puts to another is not the person's", async () => {
    const question = await inDm("@infra can you check it?", { toAgent: { id: crypto.randomUUID() } });
    await thumb(question);
    expect(await notices()).toHaveLength(0);
  });

  test.each([
    ["approvalId", "an approval"],
    ["questionId", "a question card"],
    ["secretRequestId", "a secret request"],
    ["actionCard", "an action card"],
    ["asksOnCard", "a choice card"],
  ])("never a card: %s", async (key) => {
    const card = await inDm("Shall I delete the old copies?", { [key]: crypto.randomUUID() });
    await thumb(card);
    expect(await notices()).toHaveLength(0);
    expect(await agentRuns()).toHaveLength(0);
  });

  test("a message that asks nothing stays feedback alone", async () => {
    const done = await inDm("Published.");
    await thumb(done);
    expect(await notices()).toHaveLength(0);
    const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "context.feedback"));
    expect(jobs).toHaveLength(1);
  });

  test("a question that relays outside content passes its mark on", async () => {
    const question = await inDm("Shall I answer the email?", { readOutside: true });
    await thumb(question);
    expect((await notices())[0]?.meta.readOutside).toBe(true);
  });

  test("from the outside chat too, in any skin tone", async () => {
    f = await setup({ reply, rightHand: true });
    setSurface({ id: "example chat", name: "Example Chat", openUrl: "https://chat.example.com/open", only: null });
    const [lodi] = await f.db.select().from(schema.agents).where(eq(schema.agents.builtin, "right_hand"));
    if (!lodi) throw new Error("no right hand");
    const externalId = "sender-4004";
    const { code } = await mintLinkCode(f.db, f.owner.id, f.org.id);
    const { link } = await claimLink({ db: f.db }, { externalId, display: "+1 555 0100", profileName: "Ana", code });
    await confirmLink({ db: f.db }, f.owner.id, link.id);
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, lodi.id);
    const question = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "agent", agentId: lodi.id, runId: null, hop: 0, stretchId: null },
      body: "Shall I publish it?",
    });
    const deps = { db: f.db, pubsub: f.pubsub, rateLimiter: createMemoryRateLimiter() };
    await reactFromSurface(deps, { externalId, messageId: question.id, emoji: "👍🏽" });
    expect((await notices()).map((m) => (m.meta.notice as { kind: string }).kind)).toEqual(["thumbs_up"]);
  });
});

test("a question ends with its own mark in Japanese, Chinese and Arabic", () => {
  expect(endsAsking("レポートができました。公開しますか？")).toBe(true);
  expect(endsAsking("هل أنشره؟")).toBe(true);
  expect(endsAsking("公開しました。")).toBe(false);
  expect(splitLastQuestion("レポートができました。公開しますか？")).toEqual({
    lead: "レポートができました。",
    question: "公開しますか？",
  });
});
