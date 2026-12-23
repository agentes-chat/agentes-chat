import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  activityLine,
  addChannelMember,
  countUnreadThreads,
  drainOutbox,
  insertMessage,
  listChannels,
  listDms,
  listMembers,
  listNotifications,
  listRecents,
  markChannelRead,
  markChannelUnread,
  markThreadRead,
  messageView,
  openDm,
  postPersonMessage,
  setThreadFollow,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

/** What an agent answers a person's own AI app is no news for that person; everything else still is. */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const deps = () => ({ db: f.db, pubsub: f.pubsub });
const APP = { via: { kind: "app", grantId: "g1", name: "Code helper" }, ownWords: true };
const WHATSAPP = { via: { kind: "surface", surface: "whatsapp" }, ownWords: true };

/** A message in the owner's name; its agents answer before this returns, unless `hold`. */
async function say(
  channelId: string,
  body: string,
  how: { app?: boolean; surface?: boolean; threadId?: string; hold?: boolean; userId?: string } = {},
) {
  const m = await postPersonMessage(deps(), how.userId ?? f.owner.id, f.org.id, channelId, {
    body,
    threadId: how.threadId ?? null,
    ...(how.app
      ? { origin: "mcp" as const, meta: APP }
      : how.surface
        ? { origin: "surface" as const, meta: WHATSAPP }
        : {}),
  });
  if (!how.hold) await drainOutbox(f.db, f.handlers);
  return m;
}
const kinds = async (userId = f.owner.id) =>
  (await listNotifications(deps(), userId, f.org.id, {})).items.map((n) => n.kind).sort();
const dmRow = async (id: string) => (await listDms(f.db, f.owner.id, f.org.id)).find((d) => d.channelId === id);
const channelRow = async (userId = f.owner.id) =>
  (await listChannels(f.db, userId, f.org.id)).find((c) => c.id === f.general.id);
const runOf = async (triggerMessageId: string) => {
  const [run] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.triggerMessageId, triggerMessageId));
  if (!run) throw new Error("no run");
  return run;
};
/** Something more the run of `triggerMessageId` posts, and what it brings. */
async function runPosts(triggerMessageId: string, body: string, meta: Record<string, unknown> = {}, threadId?: string) {
  const run = await runOf(triggerMessageId);
  const m = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: run.channelId,
    threadId: threadId ?? null,
    author: { type: "agent", agentId: run.agentId, runId: run.id, hop: run.hop },
    body,
    meta,
  });
  await drainOutbox(f.db, f.handlers);
  return m;
}
async function withBia() {
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await listMembers(f.db, f.org.id); // assigns handles
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
  await Bun.sleep(2);
  return bia;
}

test("in a DM, the answer to my app pings nobody and isn't unread, and stays the row's last line", async () => {
  f = await setup();
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  await markChannelRead(f.db, f.owner.id, f.org.id, dm.id);
  await Bun.sleep(2);
  await say(dm.id, "Summarise the release notes", { app: true });

  expect(await kinds()).toEqual([]);
  const row = await dmRow(dm.id);
  expect(row?.unread).toBe(0);
  expect(row?.lastMessage?.authorType).toBe("agent");
  const recent = (await listRecents(f.db, f.owner.id, f.org.id)).find((p) => p.channelId === dm.id);
  expect(recent).toMatchObject({ unread: false, lastMessage: { author: { type: "agent" }, mine: false } });
  // Marked unread, it has nothing of the app's to go back to.
  expect(await markChannelUnread(f.db, f.owner.id, f.org.id, dm.id, f.pubsub)).toBe(false);

  // The same words typed by me: as ever.
  await say(dm.id, "Summarise the release notes");
  expect(await kinds()).toEqual(["agent_reply"]);
  expect((await dmRow(dm.id))?.unread).toBe(1);
});

test("an app's answer landing after real news leaves the place unread", async () => {
  f = await setup();
  const bia = await withBia();
  await markChannelRead(f.db, f.owner.id, f.org.id, f.general.id);
  await Bun.sleep(2);
  await say(f.general.id, `@${f.agent.handle} check the build`, { app: true, hold: true });
  const [asked] = await f.db.select().from(schema.agentRuns);
  await Bun.sleep(2);
  await say(f.general.id, "Lunch is here", { userId: bia.id, hold: true });
  await Bun.sleep(2);
  await runPosts(asked?.triggerMessageId ?? "", "The build is green");
  const place = async () =>
    (await listRecents(f.db, f.owner.id, f.org.id)).find((p) => p.channelId === f.general.id && !p.threadId);
  // My own message counts as the visit: only what landed after it is news.
  expect(await place()).toMatchObject({ unread: true, lastMessage: { author: { type: "agent" } } });
  expect((await channelRow())?.unreadCount).toBe(1);
  await markChannelRead(f.db, f.owner.id, f.org.id, f.general.id);
  expect((await place())?.unread).toBe(false);
});

test("in a thread, it is quiet for me alone: who follows it still hears and counts it", async () => {
  f = await setup();
  const bia = await withBia();
  const root = await say(f.general.id, "Release checklist", { app: true });
  await setThreadFollow(deps(), bia.id, f.org.id, root.id, true);
  await markThreadRead(deps(), bia.id, f.org.id, root.id);
  await Bun.sleep(2);
  await say(f.general.id, `@${f.agent.handle} is the build green?`, { app: true, threadId: root.id });

  expect(await kinds()).toEqual([]);
  expect(await countUnreadThreads(f.db, f.owner.id, f.org.id)).toBe(0);
  expect((await channelRow())?.unreadCount).toBe(0);
  expect(await kinds(bia.id)).toEqual(["thread_reply"]);
  expect(await countUnreadThreads(f.db, bia.id, f.org.id)).toBe(1);
});

test("the live line says for whom it doesn't count, and counts for the rest", async () => {
  f = await setup();
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const asked = await say(dm.id, "Any errors overnight?", { app: true });
  const quiet = messageView(await runPosts(asked.id, "None"));
  expect(activityLine(quiet)).toMatchObject({ counts: true, quietFor: f.owner.id, last: { preview: "None" } });
  await say(dm.id, "And now?");
  expect(activityLine(messageView(await runPosts(asked.id, "Still none")))).not.toHaveProperty("quietFor");
});

test("naming me in the answer notifies and counts", async () => {
  f = await setup();
  await listMembers(f.db, f.org.id);
  const [me] = await f.db
    .select({ handle: schema.organizationMembers.handle })
    .from(schema.organizationMembers)
    .where(eq(schema.organizationMembers.userId, f.owner.id));
  const asked = await say(f.general.id, `@${f.agent.handle} check the build`, { app: true });
  expect(await kinds()).toEqual([]);
  await runPosts(asked.id, `@${me?.handle} the build needs you`);
  expect(await kinds()).toEqual(["mention"]);
  expect(await channelRow()).toMatchObject({ unreadCount: 1, mentionCount: 1 });
});

test("what waits on me still counts as unread: a question, an approval, a key, a screen, a card", async () => {
  f = await setup();
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const asked = await say(dm.id, "Deploy the staging site", { app: true });
  expect((await dmRow(dm.id))?.unread).toBe(0);
  const id = "00000000-0000-4000-8000-000000000001";
  const cards: Record<string, unknown>[] = [
    { questionId: id },
    { approvalId: id },
    { secretRequestId: id },
    { bodyCode: "browser_handoff" },
    { actionCard: { kind: "connect_app" } },
  ];
  for (const [i, meta] of cards.entries()) {
    await runPosts(asked.id, "Needs a person", meta);
    expect((await dmRow(dm.id))?.unread).toBe(i + 1);
  }
});

test("a DM the agent sends for someone and a routine's result notify as ever", async () => {
  f = await setup();
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const asked = await say(dm.id, "Tell Ana the site is up", { app: true });
  await runPosts(asked.id, "The site is up", { agentDm: { fromMessageId: asked.id } });
  expect(await kinds()).toEqual(["dm"]);
  await runPosts(asked.id, "Daily numbers", { viaRoutine: { id: "r1", name: "Daily numbers" } });
  expect(await kinds()).toEqual(["dm", "dm"]);
  expect((await dmRow(dm.id))?.unread).toBe(2);
});

test("once I write there myself while it works, the answer is mine to hear", async () => {
  f = await setup();
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  await say(dm.id, "Look into the slow page", { app: true, hold: true });
  await Bun.sleep(2);
  await say(dm.id, "Check the images first");
  expect(await kinds()).toContain("agent_reply");
  expect((await dmRow(dm.id))?.unread).toBeGreaterThan(0);
});

test("an answer to a message from an outside chat notifies as ever", async () => {
  f = await setup();
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  await say(dm.id, "What's on today?", { surface: true });
  expect(await kinds()).toEqual(["agent_reply"]);
  expect((await dmRow(dm.id))?.unread).toBe(1);
});

test("the app's request passed on to another agent stays quiet all the way", async () => {
  f = await setup();
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const asked = await say(dm.id, "Ask around about the outage", { app: true });
  const run = await runOf(asked.id);
  const passedOn = await runPosts(asked.id, "Anyone seen the outage?");
  const [second] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: dm.id,
      threadRootId: passedOn.id,
      triggerMessageId: passedOn.id,
      trigger: "mention",
      hop: 2,
      status: "done",
    })
    .returning();
  await runPosts(second?.triggerMessageId ?? "", "It was the cache");
  // The answer it brings back to the first agent, which the server writes for no run.
  await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: dm.id,
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 2, stretchId: null },
    body: "It was the cache",
    meta: { notice: { kind: "consult_reply", text: "It was the cache", refs: { runId: run.id } } },
  });
  await drainOutbox(f.db, f.handlers);
  expect(await kinds()).toEqual([]);
  expect((await dmRow(dm.id))?.unread).toBe(0);
});
