import { afterEach, beforeEach, expect, test } from "bun:test";
import { channelTopic } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import { cleanDeletedMessage, createFileArtifact, insertMessage, learnRun, listMessages } from "@agenteschat/engine";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
});
afterEach(() => t.close());

const userId = async (b: ReturnType<typeof browser>) =>
  ((await (await b("/api/app/me")).json()) as { user: { id: string } }).user.id;

test("only readers with deletion rights can delete, leaving one audit record and the thread", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId, agentId } = await seedOrg(owner);
  const member = await joinByInvitation(t, owner, orgId, "member@example.com");
  const outsider = browser(t);
  await signUp(outsider, "outsider@example.com");
  const base = `/api/app/organizations/${orgId}`;
  const post = async (b: typeof owner, json: object) =>
    (await (await b(`${base}/channels/${channelId}/messages`, { json })).json()) as { id: string };
  const root = await post(member, { body: "privatefixture root" });
  const reply = await post(member, { body: "the reply stays", threadId: root.id, replyTo: root.id });
  const agent = await insertMessage(t.db, {
    orgId,
    channelId,
    author: { type: "agent", agentId, runId: null, hop: 0, stretchId: null },
    body: "agent result",
  });
  const remove = (b: typeof owner, id: string) => b(`${base}/messages/${id}`, { method: "DELETE" });
  expect((await remove(outsider, root.id)).status).toBe(403);
  expect((await remove(member, agent.id)).status).toBe(403);
  expect((await remove(owner, agent.id)).status).toBe(200);
  const events: unknown[] = [];
  t.adapters.pubsub.subscribe(channelTopic(channelId), (event) => {
    events.push(event);
  });
  const gone = await remove(member, root.id);
  expect(gone.status).toBe(200);
  const tombstone = await gone.json();
  expect(tombstone).toMatchObject({ id: root.id, body: "", meta: {}, deletedAt: expect.any(String) });
  expect(await (await remove(member, root.id)).json()).toEqual(tombstone);
  expect(events).toContainEqual(expect.objectContaining({ type: "message.deleted", message: tombstone }));
  const thread = await (await member(`${base}/channels/${channelId}/messages?threadId=${root.id}`)).json();
  expect(thread).toMatchObject({ messages: [tombstone, { id: reply.id, body: "the reply stays", meta: {} }] });
  const details = await member(`${base}/threads/${root.id}`);
  expect(details.status).toBe(200);
  expect(await details.json()).toMatchObject({ id: root.id, rootText: "", replyCount: 1 });
  const threads = await (await member(`${base}/channels/${channelId}/threads`)).json();
  expect(threads).toMatchObject({
    threads: expect.arrayContaining([expect.objectContaining({ id: root.id, rootText: "", replyCount: 1 })]),
  });
  const hidden = await post(member, { body: "legacy hidden row" });
  await t.db.update(schema.messages).set({ deletedAt: new Date() }).where(eq(schema.messages.id, hidden.id));
  const timeline = (await (await member(`${base}/channels/${channelId}/messages`)).json()) as {
    messages: { id: string }[];
  };
  expect(timeline.messages.map((m) => m.id)).not.toContain(hidden.id);
  expect(
    (await listMessages(t.db, await userId(member), orgId, channelId, { threadId: root.id })).map((m) => m.id),
  ).toEqual([reply.id]);
  const audit = await t.db
    .select()
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.action, "message.deleted"), eq(schema.auditLog.targetId, root.id)));
  expect(audit).toEqual([expect.objectContaining({ actorId: await userId(member), details: { files: 0 } })]);
});

test("deletion hides downloads and removes source documents before the worker frees only eligible files", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const actor = { type: "person" as const, userId: await userId(owner) };
  const base = `/api/app/organizations/${orgId}`;
  const write = (name: string) =>
    createFileArtifact(t.engine.artifacts, actor, orgId, {
      channelId,
      title: name,
      name,
      bytes: new TextEncoder().encode("fixture bytes"),
    });
  const [exclusive, reused] = [await write("exclusive.txt"), await write("reused.txt")];
  const post = async (body: string, attachments: string[]) =>
    (await (await owner(`${base}/channels/${channelId}/messages`, { json: { body, attachments } })).json()) as {
      id: string;
    };
  const root = await post("uniqueprivacyfixture", [exclusive.id, reused.id]);
  await post("another message", [reused.id]);
  const [item] = await t.db
    .insert(schema.contextItems)
    .values({
      orgId,
      kind: "fact",
      scopeType: "channel",
      scopeId: channelId,
      content: "uniqueprivacyfixture",
      sourceIds: [root.id],
    })
    .returning();
  if (!item) throw new Error("no context item");
  await t.drain();
  const [file] = await t.db
    .select()
    .from(schema.artifactVersions)
    .where(eq(schema.artifactVersions.artifactId, exclusive.id));
  if (!file) throw new Error("no artifact version");
  expect(await t.platformBlobs.get(file.blobKey)).not.toBeNull();
  const erased = await owner(`${base}/messages/${root.id}`, { method: "DELETE" });
  expect(erased.status).toBe(200);
  expect((await owner(`${base}/artifacts/${exclusive.id}/file`)).status).toBe(404);
  expect((await owner(`${base}/artifacts/${reused.id}/file`)).status).toBeLessThan(400);
  expect(await t.db.select().from(schema.contextItems).where(eq(schema.contextItems.id, item.id))).toEqual([]);
  expect(await t.db.select().from(schema.searchDocuments).where(eq(schema.searchDocuments.sourceId, root.id))).toEqual(
    [],
  );
  const deleteBlob = t.platformBlobs.delete;
  t.platformBlobs.delete = async () => {
    throw new Error("store unavailable");
  };
  try {
    await expect(
      cleanDeletedMessage({ db: t.db, blobs: t.engine.artifacts.blobs }, orgId, { id: root.id, files: [exclusive.id] }),
    ).rejects.toThrow("store unavailable");
    expect(
      await t.db.select().from(schema.artifactVersions).where(eq(schema.artifactVersions.artifactId, exclusive.id)),
    ).toHaveLength(1);
  } finally {
    t.platformBlobs.delete = deleteBlob;
  }
  await t.drain();
  expect(await t.platformBlobs.get(file.blobKey)).toBeNull();
  expect(
    await t.db.select().from(schema.artifactVersions).where(eq(schema.artifactVersions.artifactId, exclusive.id)),
  ).toEqual([]);
});

test("deleting a range source or reply scrubs the thread marker's derived text", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const api = (path: string, init?: Parameters<typeof owner>[1]) =>
    owner(`/api/app/organizations/${orgId}${path}`, init);
  const post = async (body: string, threadId?: string) =>
    (await (await api(`/channels/${channelId}/messages`, { json: { body, threadId } })).json()) as { id: string };
  const first = await post("original source excerpt");
  const last = await post("another line");
  const range = { channelId, firstMessageId: first.id, lastMessageId: last.id };
  const makeThread = async (title?: string) => {
    const response = await api("/threads", { json: { ...range, title } });
    expect(response.status).toBe(201);
    return (await response.json()) as { id: string };
  };
  const thread = await makeThread();
  const manual = await makeThread("independent title");
  const reply = await post("words used in the inferred title", thread.id);
  const [marker] = await t.db.select().from(schema.messages).where(eq(schema.messages.id, thread.id));
  if (!marker?.meta?.threadStart) throw new Error("expected the range marker");
  await t.db
    .update(schema.messages)
    .set({ meta: { ...marker.meta, threadStart: { ...(marker.meta.threadStart as object), title: "inferred reply" } } })
    .where(eq(schema.messages.id, thread.id));
  await t.db
    .update(schema.threads)
    .set({ title: "inferred reply", titleAuto: true })
    .where(eq(schema.threads.rootMessageId, thread.id));
  const readMarker = async (id: string) =>
    (await t.db.select().from(schema.messages).where(eq(schema.messages.id, id)))[0];
  expect((await api(`/messages/${reply.id}`, { method: "DELETE" })).status).toBe(200);
  expect((await readMarker(thread.id))?.meta?.threadStart).not.toHaveProperty("title");
  expect((await readMarker(thread.id))?.body).toBe("original source excerpt");
  expect((await api(`/messages/${first.id}`, { method: "DELETE" })).status).toBe(200);
  expect(await (await api(`/threads/${thread.id}`)).json()).toMatchObject({ title: null, rootText: "" });
  expect((await readMarker(manual.id))?.body).toBe("independent title");
});

test("a DM reader can remove their agent's delivery but an administrator outside the DM cannot", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, agentId } = await seedOrg(owner);
  const member = await joinByInvitation(t, owner, orgId, "member@example.com");
  const base = `/api/app/organizations/${orgId}`;
  const opened = await member(`${base}/dms`, { json: { agentId } });
  expect(opened.status).toBe(200);
  const { channelId } = (await opened.json()) as { channelId: string };
  const delivery = await insertMessage(t.db, {
    orgId,
    channelId,
    author: { type: "agent", agentId, runId: null, hop: 0, stretchId: null },
    body: "a delivery",
  });
  expect((await owner(`${base}/messages/${delivery.id}`, { method: "DELETE" })).status).toBe(403);
  expect((await member(`${base}/messages/${delivery.id}`, { method: "DELETE" })).status).toBe(200);
});

test("a deleted trigger stops queued execution and cannot be used for learning", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const base = `/api/app/organizations/${orgId}`;
  const marker = "removedrequestfixture";
  const posted = await owner(`${base}/channels/${channelId}/messages`, { json: { body: `@dev ${marker}` } });
  expect(posted.status).toBe(201);
  const { id } = (await posted.json()) as { id: string };
  const [run] = await t.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, id));
  if (!run) throw new Error("expected a queued run for the mention");
  expect((await owner(`${base}/messages/${id}`, { method: "DELETE" })).status).toBe(200);
  const calls = t.provider.calls.length;
  await t.drain();
  const [ended] = await t.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, run.id));
  expect(ended).toMatchObject({ status: "canceled", error: "message_deleted" });
  expect((await learnRun(t.engine.context, { orgId, runId: run.id })).skipped).toBe("deleted");
  expect(JSON.stringify(t.provider.calls.slice(calls))).not.toContain(marker);
});
