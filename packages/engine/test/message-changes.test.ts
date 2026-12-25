import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq, schema, sql } from "@agenteschat/db";
import {
  addChannelMember,
  archiveThread,
  CONFIDENTIAL_KEEP_DAYS,
  confidentialThread,
  countUnreadThreads,
  createFileArtifact,
  createIssue,
  createThreadFromRange,
  currentThreadSummary,
  DELETED_MESSAGE_DAYS,
  deleteMessage,
  drainOutbox,
  editMessage,
  ensurePeriodSummary,
  ensureThreadSummary,
  getArtifact,
  getThread,
  insertMessage,
  listMessages,
  listPins,
  listRecents,
  listThreads,
  markThreadConfidential,
  messageVersionsOf,
  messageView,
  notifyMessage,
  pinMessage,
  postPersonMessage,
  pruneConfidential,
  pruneMessageVersions,
  publishMessageCreated,
  restoreMessage,
  rewriteAllCopies,
  updateThread,
} from "../src";
import { copiesPageSql } from "../src/message-changes";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
let ana: { id: string };
beforeEach(async () => {
  f = await setup();
  ana = await addMember(f.db, f.org.id, "member", "Ana");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: ana.id });
});
afterEach(() => f.close());

const deps = () => ({ db: f.db, pubsub: f.pubsub, artifacts: f.artifactDeps });
type Extra = Partial<Parameters<typeof postPersonMessage>[4]>;
const post = (body: string, extra: Extra = {}, userId = f.owner.id, channelId = f.general.id) =>
  postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, f.org.id, channelId, { body, ...extra });
const edit = (id: string, body: string, userId = f.owner.id) => editMessage(deps(), userId, f.org.id, id, { body });
const remove = (id: string, userId = f.owner.id) => deleteMessage(deps(), userId, f.org.id, id);
const restore = (id: string, userId = f.owner.id) => restoreMessage(deps(), userId, f.org.id, id);
const versions = (id: string, userId = f.owner.id) => messageVersionsOf(f.db, userId, f.org.id, id);
const list = (threadId?: string, userId = f.owner.id) =>
  listMessages(f.db, userId, f.org.id, f.general.id, { threadId });
const row = async (id: string) => {
  const [m] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, id));
  if (!m) throw new Error("no row");
  return m;
};
const stored = (id: string) =>
  f.db
    .select()
    .from(schema.messageVersions)
    .where(eq(schema.messageVersions.messageId, id))
    .orderBy(schema.messageVersions.createdAt);
const runs = () => f.db.select().from(schema.agentRuns);
const inbox = () => f.db.select().from(schema.notifications);
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

describe("who and what", () => {
  test("only the person who wrote it edits, deletes or restores it, an owner included", async () => {
    const hers = await post("rascunho", {}, ana.id);
    await expect(edit(hers.id, "outra coisa")).rejects.toMatchObject({ code: "forbidden" });
    await expect(remove(hers.id)).rejects.toMatchObject({ code: "forbidden" });
    await remove(hers.id, ana.id);
    await expect(restore(hers.id)).rejects.toMatchObject({ code: "forbidden" });
    const agents = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
      body: "pronto",
    });
    await expect(remove(agents.id)).rejects.toMatchObject({ code: "forbidden" });
  });

  test("a card's answer, a voice message, words with nothing typed and an empty edit are refused", async () => {
    const answer = await post("Sim", { meta: { choiceReply: { id: "c" } } });
    await expect(edit(answer.id, "Não")).rejects.toMatchObject({ code: "message.not_editable" });
    const said = await post("bom dia", { meta: { voice: { clipId: "v", durationMs: 1000 } } });
    await expect(edit(said.id, "boa noite")).rejects.toMatchObject({ code: "message.not_editable" });
    const plain = await post("texto");
    await expect(edit(plain.id, "   ")).rejects.toThrow("Message is empty");
    await expect(edit(plain.id, "x".repeat(200_000))).rejects.toMatchObject({ code: "message.too_long" });
  });

  test("a line that stands for a thread, and what is in an archived thread, stay", async () => {
    const first = await post("um assunto");
    const thread = await createThreadFromRange(deps(), f.owner.id, {
      orgId: f.org.id,
      channelId: f.general.id,
      firstMessageId: first.id,
      lastMessageId: first.id,
    });
    await expect(edit(thread.id, "outro título")).rejects.toMatchObject({ code: "message.not_editable" });
    await expect(remove(thread.id)).rejects.toMatchObject({ code: "message.not_deletable" });
    const root = await post("raiz");
    const reply = await post("resposta", { threadId: root.id });
    await archiveThread(deps(), f.owner.id, f.org.id, root.id);
    await expect(remove(reply.id)).rejects.toMatchObject({ code: "thread.archived" });
  });
});

describe("edit", () => {
  test("the row says the new words, the earlier ones stay in order, nobody is asked and nothing is news", async () => {
    const m = await post("@dev olha o relatório");
    await drainOutbox(f.db, f.handlers);
    const before = (await runs()).length;
    const events = f.listen(f.general.id);
    const edited = await edit(m.id, "@dev olha o relatório de maio");
    await edit(m.id, "@dev olha o relatório de junho");
    await drainOutbox(f.db, f.handlers);
    expect(edited).toMatchObject({ id: m.id, body: "@dev olha o relatório de maio" });
    expect(edited.editedAt).toBeTruthy();
    expect((await runs()).length).toBe(before);
    expect((await versions(m.id, ana.id)).map((v) => v.body)).toEqual([
      "@dev olha o relatório de junho",
      "@dev olha o relatório de maio",
      "@dev olha o relatório",
    ]);
    expect((await versions(m.id)).at(-1)?.at).toBe(m.createdAt);
    await Bun.sleep(5);
    expect(events.filter((e) => e.type === "message.created").map((e) => "changed" in e && e.changed)).toEqual([
      true,
      true,
    ]);
    // The same words again: nothing changed, no version of it.
    await edit(m.id, "@dev olha o relatório de junho");
    expect(await stored(m.id)).toHaveLength(2);
  });

  test("a version shows no key, password or address an edit took out, as stored", async () => {
    const key = `ghp_${"a1".repeat(18)}`;
    const m = await post(`usa ${key}\n  e socks5://ana:segredo9@proxy.example.com:1080, password: hunter22`);
    await edit(m.id, "usa o cofre");
    const [version] = await stored(m.id);
    for (const secret of [key, "segredo9", "hunter22"]) expect(version?.body).not.toContain(secret);
    // Only the secrets: the shape of the text stays.
    expect(version?.body).toContain("\n  e socks5://");
  });

  test("replies and quotes follow it: a new line, a passage it no longer says marked", async () => {
    const m = await post("o prazo é sexta");
    const reply = await post("combinado", { replyTo: m.id });
    const quote = await post("> o prazo é sexta\n\nmesmo?", { quotes: [{ text: "o prazo é sexta", messageId: m.id }] });
    await edit(m.id, "o prazo é segunda");
    expect((await row(reply.id)).meta.replyTo).toMatchObject({
      excerpt: "o prazo é segunda",
      authorName: f.owner.name,
    });
    expect((await row(quote.id)).meta.quotes).toMatchObject([
      { text: "o prazo é sexta", source: { messageId: m.id, editedSince: true } },
    ]);
    await edit(m.id, "o prazo é sexta, sem falta");
    const [again] = (await row(quote.id)).meta.quotes as { source: Record<string, unknown> }[];
    expect(again?.source).not.toHaveProperty("editedSince");
  });

  test("a person it stops mentioning loses the notification, one it starts to mention gets none", async () => {
    await f.db
      .update(schema.organizationMembers)
      .set({ handle: "bia" })
      .where(eq(schema.organizationMembers.userId, ana.id));
    const m = await post("@bia vê isso");
    await drainOutbox(f.db, f.handlers);
    expect(await inbox()).toMatchObject([{ kind: "mention", userId: ana.id }]);
    await edit(m.id, "@bia vê aquilo");
    expect(await inbox()).toMatchObject([{ latest: { text: "@bia vê aquilo" } }]);
    await edit(m.id, "alguém vê isso");
    expect(await inbox()).toEqual([]);
    expect((await row(m.id)).mentionedUserIds).toEqual([]);
    await edit(m.id, "@bia vê isso");
    await drainOutbox(f.db, f.handlers);
    expect((await row(m.id)).mentionedUserIds).toEqual([ana.id]);
    expect(await inbox()).toEqual([]);
  });
});

describe("delete", () => {
  test("nothing of it is left in the row, the list, the pins or the versions; Undo brings back all of it", async () => {
    const m = await post("segredo do bolo");
    await pinMessage(deps(), f.owner.id, f.org.id, f.general.id, m.id);
    const was = await row(m.id);
    const events = f.listen(f.general.id);
    await remove(m.id);
    await remove(m.id);
    expect(await row(m.id)).toMatchObject({ body: "", meta: {}, mentionedUserIds: [] });
    expect((await list()).map((x) => x.id)).not.toContain(m.id);
    expect(await listPins(f.db, f.owner.id, f.org.id, f.general.id)).toEqual([]);
    await expect(versions(m.id)).rejects.toMatchObject({ code: "not_found" });
    await Bun.sleep(5);
    expect(events).toEqual([
      { type: "message.deleted", channelId: f.general.id, threadId: null, messageId: m.id },
    ] as never);
    const back = await restore(m.id);
    expect(back).toMatchObject({ body: "segredo do bolo", pinned: true, editedAt: null });
    expect(await row(m.id)).toEqual(was);
    // Its words are in the row alone again.
    expect((await stored(m.id)).map((v) => [v.kind, v.body, v.meta])).toEqual([
      ["delete", "", {}],
      ["restore", "", {}],
    ]);
  });

  test("a late write to the row puts no word back, and is never published", async () => {
    const m = await post("não era pra cá");
    await remove(m.id);
    const [late] = await f.db
      .update(schema.messages)
      .set({
        body: "não era pra cá",
        mentionedUserIds: [ana.id],
        meta: {
          sealedBody: "x",
          clientId: "c1",
          notice: { kind: "call_ask", text: "x", refs: { personId: "p", answer: "x" } },
        },
      })
      .where(eq(schema.messages.id, m.id))
      .returning();
    if (!late) throw new Error("no row");
    expect(late).toMatchObject({ body: "", mentionedUserIds: [] });
    expect(late.meta).toEqual({ clientId: "c1", notice: { kind: "call_ask", text: "", refs: { personId: "p" } } });
    const events = f.listen(f.general.id);
    await publishMessageCreated(f.pubsub, messageView(late));
    await Bun.sleep(5);
    expect(events).toEqual([]);
  });

  test("a root with replies keeps its place with no words, and its thread goes on", async () => {
    const root = await post("a raiz da conversa");
    const reply = await post("eu acho que sim", { threadId: root.id }, ana.id);
    await f.db
      .insert(schema.threads)
      .values({
        orgId: f.org.id,
        channelId: f.general.id,
        rootMessageId: root.id,
        title: "Título da raiz",
        titleAuto: true,
      })
      .onConflictDoUpdate({
        target: [schema.threads.orgId, schema.threads.rootMessageId],
        set: { title: "Título da raiz", titleAuto: true },
      });
    const events = f.listen(f.general.id);
    await remove(root.id);
    const stub = { id: root.id, deleted: true, body: "Message deleted", meta: {} };
    expect((await list()).find((m) => m.id === root.id)).toMatchObject(stub);
    expect(await list(root.id)).toMatchObject([stub, { id: reply.id }]);
    expect(await listMessages(f.db, f.owner.id, f.org.id, f.general.id, { around: root.id })).toMatchObject([stub]);
    expect(events.find((e) => e.type === "message.deleted")).toMatchObject({ tombstone: stub });
    const { threads } = await listThreads(f.db, f.owner.id, { orgId: f.org.id });
    expect(threads).toMatchObject([{ id: root.id, title: null, rootText: "Message deleted", rootDeleted: true }]);
    expect(await countUnreadThreads(f.db, f.owner.id, f.org.id)).toBe(1);
    await post("e continua", { threadId: root.id });
    // Its replies gone too, so is its place.
    for (const m of (await list(root.id)).slice(1)) await remove(m.id, m.author.id as string);
    expect(await list()).toEqual([]);
    await expect(getThread(f.db, f.owner.id, f.org.id, root.id)).rejects.toMatchObject({ code: "not_found" });
    await restore(root.id);
    expect((await getThread(f.db, f.owner.id, f.org.id, root.id)).title).toBe("Título da raiz");
  });

  test("replies and quotes say it is gone in the row itself; a reply back from its own delete finds it gone", async () => {
    const m = await post("vai sumir");
    const reply = await post("sobre isso", { replyTo: m.id });
    const quote = await post("> vai sumir\n\nmesmo?", { quotes: [{ text: "vai sumir", messageId: m.id }] });
    await remove(reply.id);
    await remove(m.id);
    const gone = { messageId: m.id, excerpt: "", authorName: "", deleted: true };
    expect((await row(quote.id)).meta.quotes).toMatchObject([{ source: { messageId: m.id, deleted: true } }]);
    await restore(reply.id);
    expect((await row(reply.id)).meta.replyTo).toMatchObject(gone);
    await restore(m.id);
    expect((await row(reply.id)).meta.replyTo).toMatchObject({ excerpt: "vai sumir", authorName: f.owner.name });
    expect((await row(reply.id)).meta.replyTo).not.toHaveProperty("deleted");
  });

  test("a thread made from a range keeps an end deleted since", async () => {
    const [a, b, c] = [await post("um"), await post("dois"), await post("três")];
    const thread = await createThreadFromRange(deps(), f.owner.id, {
      orgId: f.org.id,
      channelId: f.general.id,
      firstMessageId: a.id,
      lastMessageId: c.id,
    });
    await remove(a.id);
    const adjusted = await updateThread(deps(), f.owner.id, f.org.id, thread.id, { excludedMessageIds: [b.id] });
    expect(adjusted.context).toMatchObject({ firstMessageId: a.id, count: 1 });
    await remove(b.id);
    await expect(updateThread(deps(), f.owner.id, f.org.id, thread.id, { firstMessageId: b.id })).rejects.toMatchObject(
      { code: "thread.range_invalid" },
    );
  });

  test("inboxes lose what they quote of it: its own items, a merged one's words, a thread's name", async () => {
    const root = await post("a raiz sem título", {}, ana.id);
    await post("oi", { threadId: root.id }, ana.id);
    const one = await post("primeira", { threadId: root.id });
    await notifyMessage(deps(), f.org.id, one.id);
    const two = await post("segunda", { threadId: root.id });
    await notifyMessage(deps(), f.org.id, two.id);
    const about = { kind: "thread_reply", userId: ana.id };
    expect(await inbox()).toMatchObject([
      { ...about, count: 2, latest: { text: "segunda" }, source: { label: "a raiz sem título" } },
    ]);
    await remove(two.id);
    expect((await inbox())[0]?.latest).toEqual({});
    await edit(root.id, "a raiz de novo", ana.id);
    expect((await inbox())[0]?.source.label).toBe("a raiz de novo");
    await remove(root.id, ana.id);
    expect((await inbox())[0]?.source).not.toHaveProperty("label");
    // A waiting job finds nothing to tell of it.
    await f.db.delete(schema.notifications);
    await notifyMessage(deps(), f.org.id, two.id);
    expect(await inbox()).toEqual([]);
  });

  test("search, what was remembered from it alone and the summaries that hold it go; Undo brings the memory back", async () => {
    const m = await post("os posts saem às terças");
    const other = await post("e às quintas");
    const remember = async (content: string, sourceIds: string[], by: "person" | "agent") => {
      const [item] = await f.db
        .insert(schema.contextItems)
        .values({
          orgId: f.org.id,
          kind: "fact",
          scopeType: "agent",
          scopeId: f.agent.id,
          agentId: f.agent.id,
          content,
          sourceIds,
          channelIds: [f.general.id],
          createdByKind: by,
        })
        .returning();
      return item?.id as string;
    };
    const alone = await remember("terças", [m.id], "person");
    const both = await remember("terças e quintas", [m.id, other.id], "person");
    const own = await remember("ela prefere manhãs", [m.id], "agent");
    const [week] = await f.db
      .insert(schema.contextItems)
      .values({
        orgId: f.org.id,
        kind: "period_summary",
        scopeType: "channel",
        scopeId: f.general.id,
        content: "posts às terças",
        channelIds: [f.general.id],
        coversUntil: new Date(),
      })
      .returning();
    const statusOf = async (id: string | undefined) =>
      (
        await f.db
          .select()
          .from(schema.contextItems)
          .where(eq(schema.contextItems.id, id as string))
      )[0];
    await drainOutbox(f.db, f.handlers);
    await remove(m.id);
    expect((await statusOf(alone))?.status).toBe("archived");
    expect((await statusOf(both))?.status).toBe("active");
    expect((await statusOf(own))?.status).toBe("active");
    expect(await statusOf(week?.id)).toMatchObject({ status: "archived", content: "" });
    const indexed = await f.db.select().from(schema.searchDocuments).where(eq(schema.searchDocuments.sourceId, m.id));
    expect(indexed).toEqual([]);
    await restore(m.id);
    expect((await statusOf(alone))?.status).toBe("active");
    await drainOutbox(f.db, f.handlers);
    expect(
      await f.db.select().from(schema.searchDocuments).where(eq(schema.searchDocuments.sourceId, m.id)),
    ).toHaveLength(1);
  });

  test("a thread's summary written before an edit, a delete or an Undo stands for it no more", async () => {
    const root = await post("vamos de azul");
    const reply = await post("fechado", { threadId: root.id });
    const summarize = () => ensureThreadSummary(f.context, f.org.id, root.id, { text: "azul" });
    for (const change of [() => edit(reply.id, "melhor verde"), () => remove(reply.id), () => restore(reply.id)]) {
      await summarize();
      expect(await currentThreadSummary(f.db, f.org.id, root.id)).toBeTruthy();
      await change();
      expect(await currentThreadSummary(f.db, f.org.id, root.id)).toBeNull();
      // An agent opens an old version by its id: none keeps the words.
      const kept = await f.db.select().from(schema.contextItems).where(eq(schema.contextItems.content, "azul"));
      expect(kept).toEqual([]);
    }
  });

  test("a week's summary written while one of its messages was edited is not kept", async () => {
    await f.close();
    let change: (() => Promise<unknown>) | undefined;
    f = await setup({ reply: () => ({ chunks: ["vai ser azul"], hold: change?.() }) });
    const m = await post("vamos de azul");
    const summarize = () =>
      ensurePeriodSummary(
        f.context,
        f.org.id,
        f.general.id,
        { from: daysAgo(7), to: new Date(Date.now() + 1000) },
        { minMessages: 1 },
      );
    change = () => edit(m.id, "melhor verde");
    expect(await summarize()).toBeNull();
    change = undefined;
    expect((await summarize())?.content).toBe("vai ser azul");
  });

  test("its own upload goes to the trash and comes back; one filed, on another message or in a task stays", async () => {
    const upload = (title: string, more: { folderId?: string } = {}) =>
      createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
        title,
        name: title,
        bytes: new TextEncoder().encode(title),
        contentType: "text/plain",
        channelId: f.general.id,
        ...more,
      });
    const [own, shared, tasked] = [await upload("a.txt"), await upload("b.txt"), await upload("c.txt")];
    const m = await post("os arquivos", { attachments: [own.id, shared.id] });
    await post("de novo", { attachments: [shared.id] });
    await remove(m.id);
    const read = (id: string) => getArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, id);
    await expect(read(own.id)).rejects.toMatchObject({ code: "not_found" });
    expect((await read(shared.id)).id).toBe(shared.id);
    await restore(m.id);
    expect((await read(own.id)).id).toBe(own.id);
    const task = await post("vira tarefa", { attachments: [tasked.id] });
    await createIssue(deps(), { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Tarefa",
      source: { type: "message", channelId: f.general.id, messageId: task.id },
    });
    await remove(task.id);
    expect((await read(tasked.id)).id).toBe(tasked.id);
  });

  test("it starts nobody: the message's own job finds it gone", async () => {
    const m = await post("alguém sabe o prazo?");
    await remove(m.id);
    await drainOutbox(f.db, f.handlers);
    expect(await runs()).toEqual([]);
  });
});

describe("confidential threads", () => {
  test("no edit and no versions there, and Undo never brings words back unsealed", async () => {
    const root = await post("raiz");
    const reply = await post("antes da marca", { threadId: root.id });
    const gone = await post("também antes", { threadId: root.id });
    await remove(gone.id);
    await f.db.transaction((tx) =>
      markThreadConfidential(tx, { orgId: f.org.id, channelId: f.general.id, rootId: root.id }),
    );
    expect(await confidentialThread(f.db, f.org.id, root.id)).toBeTruthy();
    await expect(edit(reply.id, "outra")).rejects.toMatchObject({ code: "message.not_editable" });
    await expect(versions(reply.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(restore(gone.id)).rejects.toMatchObject({ code: "message.erased" });
    // Deleted after the mark, it comes back sealed as it was.
    await remove(reply.id);
    expect((await row(reply.id)).meta).toEqual({ confidential: true });
    expect((await restore(reply.id)).body).toBe("antes da marca");
  });
});

test("the confidential prune takes the versions of a thread's messages, and sends no deleted one to the apps", async () => {
  const root = await post("raiz");
  const gone = await post("sai", { threadId: root.id });
  await edit(root.id, "raiz nova");
  await f.db.transaction((tx) =>
    markThreadConfidential(tx, { orgId: f.org.id, channelId: f.general.id, rootId: root.id }),
  );
  await remove(gone.id);
  await f.db.update(schema.confidentialThreads).set({ markedAt: daysAgo(CONFIDENTIAL_KEEP_DAYS + 1) });
  const events = f.listen(f.general.id);
  for (const messages of [1, 0])
    expect(await pruneConfidential({ db: f.db, pubsub: f.pubsub })).toMatchObject({ messages });
  await Bun.sleep(5);
  expect(events.map((e) => "messageId" in e && e.messageId)).toEqual([root.id]);
  expect(await f.db.select().from(schema.messageVersions)).toEqual([]);
});

test("a thread with a title of its own stays among the recent places without its first message", async () => {
  const root = await post("raiz", {}, ana.id);
  await post("resposta", { threadId: root.id });
  await updateThread(deps(), f.owner.id, f.org.id, root.id, { title: "Lançamento" });
  await remove(root.id, ana.id);
  const places = await listRecents(f.db, f.owner.id, f.org.id);
  expect(places.find((p) => p.threadId === root.id)).toMatchObject({ title: "Lançamento" });
});

describe("the copies in a long channel", () => {
  /** `n` messages after now, a millisecond apart, the last a reply to `id`. */
  const fill = async (id: string, n: number) => {
    await f.db.execute(sql`insert into messages (id, created_at, org_id, channel_id, author_type, author_user_id, body, meta)
      select gen_random_uuid(), now() + g * interval '1 millisecond', ${f.org.id}::uuid, ${f.general.id}::uuid, 'person',
        ${f.owner.id}, 'm' || g, case when g = ${n} then ${JSON.stringify({
          replyTo: {
            messageId: id,
            threadId: null,
            author: { type: "person", id: f.owner.id },
            authorName: "x",
            excerpt: "antes",
          },
        })}::jsonb else '{}'::jsonb end
      from generate_series(1, ${n}) g`);
  };
  const last = async () => {
    const [m] = await f.db.select().from(schema.messages).where(sql`${schema.messages.meta} ? 'replyTo'`);
    return m?.meta.replyTo as { excerpt: string };
  };

  test("one page in the change itself, the rest from its job, wherever the reply is", async () => {
    const m = await post("antes");
    await fill(m.id, 10_500);
    await edit(m.id, "depois");
    expect((await last()).excerpt).toBe("antes");
    const [job] = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "message.copies"));
    await rewriteAllCopies(f.db, f.org.id, m.id, job?.payload.after as { at: string; id: string });
    expect((await last()).excerpt).toBe("depois");
  });

  test("a page reads the channel by its index and stops at the page's end, never the whole table", async () => {
    const m = await post("antes");
    await fill(m.id, 12_000);
    await f.db.execute(sql`analyze messages`);
    const from = { at: new Date(Date.parse(m.createdAt) - 1000).toISOString(), id: m.id };
    const page = copiesPageSql({ id: m.id, orgId: f.org.id, channelId: f.general.id }, from, false);
    const explained = await f.db.execute(sql`explain (analyze, costs off, timing off, summary off) ${page}`);
    const plan = JSON.stringify(explained);
    expect(plan).toMatch(/Index Scan using messages_\w+_channel_id_created_at_idx/);
    expect(plan).not.toMatch(/Seq Scan on messages/);
    const read = [...plan.matchAll(/Index Scan using messages_\w+ on messages_\w+ c\w* \(actual rows=(\d+)/g)].map(
      (x) => Number(x[1]),
    );
    expect(read.length).toBeGreaterThan(0);
    expect(read.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(5_010);
  });
});

describe("erasing", () => {
  const age = (id: string, days: number) =>
    f.db.transaction(async (tx) => {
      await tx
        .update(schema.messageVersions)
        .set({ createdAt: daysAgo(days) })
        .where(eq(schema.messageVersions.messageId, id));
      await tx
        .update(schema.messages)
        .set({
          deletedAt: sql`case when deleted_at is null then null else ${daysAgo(days).toISOString()}::timestamptz end`,
        })
        .where(eq(schema.messages.id, id));
    });

  test("deleted words go after the days Undo has, with every earlier version; an edited message keeps its own", async () => {
    const [gone, back, edited, recent] = [await post("a"), await post("b"), await post("c"), await post("d")];
    await edit(gone.id, "a2");
    await edit(edited.id, "c2");
    for (const m of [gone, back, recent]) await remove(m.id);
    await restore(back.id);
    for (const m of [gone, back, edited]) await age(m.id, DELETED_MESSAGE_DAYS + 1);
    await age(recent.id, DELETED_MESSAGE_DAYS - 1);
    expect(await pruneMessageVersions({ db: f.db })).toBe(1);
    expect(await stored(gone.id)).toEqual([]);
    expect(await stored(back.id)).toEqual([]);
    expect((await versions(edited.id)).map((v) => v.body)).toEqual(["c2", "c"]);
    await expect(restore(gone.id)).rejects.toMatchObject({ code: "message.erased" });
    expect((await restore(recent.id)).body).toBe("d");
  });

  test("a workspace on a deletion hold keeps them", async () => {
    const m = await post("prova");
    await remove(m.id);
    await age(m.id, 90);
    const hold = (at: Date | null) =>
      f.db.update(schema.organizations).set({ deletionHoldAt: at }).where(eq(schema.organizations.id, f.org.id));
    await hold(new Date());
    expect(await pruneMessageVersions({ db: f.db })).toBe(0);
    expect(await stored(m.id)).toHaveLength(1);
    await hold(null);
    expect(await pruneMessageVersions({ db: f.db })).toBe(1);
  });
});
