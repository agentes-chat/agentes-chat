import { holdEvents, type PubSub } from "@agenteschat/adapters";
import {
  and,
  arrayContains,
  type Database,
  desc,
  type Executor,
  eq,
  inArray,
  isNull,
  lt,
  ne,
  notInArray,
  or,
  rowsOf,
  schema,
  sql,
} from "@agenteschat/db";
import { mentionsEveryone } from "@agenteschat/i18n/everyone";
import { maskApiKeys } from "@agenteschat/providers/key-shapes";
import { currentHandles } from "./agents";
import { ARTIFACT_TRASH_DAYS, type ArtifactDeps, deleteArtifact, restoreArtifact } from "./artifacts";
import { recordAudit } from "./audit";
import { rewriteHandoffNotes } from "./browser/handoff";
import { postRefusal, requireChannelAccess } from "./channels";
import { isConfidential, threadIsConfidential, unsealed } from "./confidential";
import { goesWithSources, maskSecrets, notForgottenSql } from "./context/items";
import { forgetSummariesOf } from "./context/summaries";
import { requireDmWriter } from "./dms";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishChannelEvent, publishListChanged, publishMessageChanged, publishMessageCreated } from "./events";
import { inMillisecondOf, PLACE_KEPT_MS } from "./message-place";
import { readableBody, voiceOf } from "./message-preview";
import {
  channelRefsSql,
  copiesOf,
  fileIdsOf,
  getMessage,
  hasRepliesSql,
  isThreadArchived,
  MAX_MESSAGE_LENGTH,
  type Message,
  type MessageView,
  messageView,
  parseChannelNames,
  parseMentionHandles,
  type QuoteRef,
  quotedRows,
  quotesKept,
  type ReplyRef,
  withMessageDetails,
} from "./messages";
import { notificationSnippet, requoteNotifications } from "./notifications";
import { can } from "./organizations";
import { enqueue } from "./outbox";
import { maySql } from "./permissions";
import { rewriteAnswer } from "./questions";
import { indexAgain } from "./search";
import { closedRefusal } from "./standing";
import { conversationReaderSql } from "./task-access";
import { renameRangesOf, renewThreadTitle } from "./threads";
import { redactCredentials } from "./tool-detail";
import { dropMessageVoice, type VoiceDeps } from "./voice";
import { syncWikiLinks } from "./wiki-links";
import { keptOrg } from "./workspace-deletion";

const {
  agentActions,
  artifacts,
  channelMembers,
  channels,
  contextItems,
  issues,
  messages,
  messageVersions,
  missionDeliveries,
  missionReviews,
  organizations,
  threads,
} = schema;

/**
 * Editing, deleting and bringing back a message (ADR 0334). The row in `messages` always says what the message says
 * now; what it said before is in `message_versions`, and a deleted row holds no words at all (the database's own
 * trigger, `messages_keep_deleted_empty`). Everything that copied its words is written again in the same transaction:
 * the replies and quotes, the inboxes, the search index, the summaries and what was remembered from it alone. Neither
 * starts a run or tells anybody anew.
 */

/** How long a deleted message waits for Undo before its words are erased: as long as a file in the trash. */
export const DELETED_MESSAGE_DAYS = ARTIFACT_TRASH_DAYS;

/** The job that writes again the copies too far down a channel to be reached in the change's own transaction. */
export const MESSAGE_COPIES_JOB = "message.copies";

export interface MessageChangeDeps {
  db: Database;
  pubsub: PubSub;
  /** The files' store: a deleted message's own files go to the trash. Absent: this server keeps no files. */
  artifacts?: ArtifactDeps;
}

/** What else went with a deleted message, in its version's `meta.undo`. */
interface DeletedWith {
  mentionedUserIds: string[];
  /** Memory learned from it alone, as it was: what is left of it is an empty row. */
  items: ForgottenItem[];
  /** What the receipts of that memory said, by their id. */
  receipts: Record<string, Record<string, unknown>>;
  /** Files uploaded for it alone. */
  fileIds: string[];
  /** Its thread's title, when a model wrote it. */
  title: string | null;
}

type ForgottenItem = Pick<
  typeof contextItems.$inferSelect,
  "id" | "status" | "scopeId" | "subjectKey" | "title" | "content" | "link"
>;

/** Who may delete a message: only the person who wrote it. */
const mayDelete = (m: Message, userId: string) => m.authorType === "person" && m.authorUserId === userId;

/** Roots the server writes in a person's name, which stand for a thread, a task, a file, a mission or a session. */
const STANDS_FOR = ["threadStart", "missionStart", "taskConversation", "fileConversation", "codeSession"];
const standsForSomething = (m: Message) => STANDS_FOR.some((key) => m.meta[key]);

/** Its words are the server's, a recording's, or an answer whose card keeps its own copy of it. */
const NOT_TYPED = ["routine", "routineBrief", "bodyCode", "choiceReply", "blockReply", "answersQuestionId"];
const editable = (m: Message) =>
  m.body.trim() !== "" &&
  !voiceOf(m.meta) &&
  !isConfidential(m.meta) &&
  !standsForSomething(m) &&
  !NOT_TYPED.some((key) => m.meta[key]);

/** An earlier version never shows what an edit may have taken out for safety. */
const withoutSecrets = (text: string) => maskSecrets(maskApiKeys(redactCredentials(text), "•••"), "•••");

/** The message, for the person who wrote it, in a place still open to them. */
async function writtenBy(db: Database, userId: string, orgId: string, messageId: string) {
  const message = await getMessage(db, orgId, messageId);
  if (!message) throw new NotFoundError("Message not found");
  const access = await requireChannelAccess(db, userId, orgId, message.channelId);
  const closed = closedRefusal(access.membership.standing);
  if (closed) throw closed;
  if (!mayDelete(message, userId)) throw new ForbiddenError("Only the person who wrote a message changes it");
  if (await isThreadArchived(db, orgId, message.threadId ?? message.id)) {
    throw new ConflictError("This thread is archived: unarchive it to change it", "thread.archived");
  }
  return { message, ...access };
}

/** The row, locked, as it is now. */
async function locked(tx: Executor, m: Message): Promise<Message> {
  const [row] = await tx
    .select()
    .from(messages)
    .where(and(eq(messages.id, m.id), eq(messages.orgId, m.orgId), inMillisecondOf(messages.createdAt, m.createdAt)))
    .for("update");
  if (!row) throw new NotFoundError("Message not found");
  return row;
}

const NOW = sql`clock_timestamp()`;
const versionOf = (m: Message, kind: "edit" | "delete" | "restore", byUserId: string) => ({
  orgId: m.orgId,
  channelId: m.channelId,
  messageId: m.id,
  messageCreatedAt: m.createdAt,
  kind,
  byUserId,
  createdAt: NOW,
});

/** Changes what a message says. Its earlier words stay readable to whoever reads the conversation (`messageVersions`). */
export async function editMessage(
  deps: MessageChangeDeps,
  userId: string,
  orgId: string,
  messageId: string,
  input: { body: string },
): Promise<MessageView> {
  const { db } = deps;
  const { message, channel, membership, workspace } = await writtenBy(db, userId, orgId, messageId);
  if (message.deletedAt) throw new NotFoundError("Message not found");
  if (!can(membership, "post")) throw postRefusal(workspace);
  await requireDmWriter(db, orgId, membership, channel);
  if (!editable(message) || (await threadIsConfidential(db, orgId, message.threadId ?? message.id))) {
    throw new ConflictError("This message can't be edited", "message.not_editable");
  }
  const body = input.body.trim();
  if (body === "" && fileIdsOf(message.meta).length === 0) throw new ValidationError("Message is empty");
  if (body.length > MAX_MESSAGE_LENGTH) {
    throw new ValidationError(`Message is longer than ${MAX_MESSAGE_LENGTH} characters`, "message.too_long", {
      length: body.length,
      max: MAX_MESSAGE_LENGTH,
    });
  }
  const events = holdEvents(deps.pubsub);
  const edited = await db.transaction(async (tx) => {
    const before = await locked(tx, message);
    if (before.deletedAt) throw new NotFoundError("Message not found");
    if (before.body === body) return null;
    await tx
      .insert(messageVersions)
      .values({ ...versionOf(before, "edit", userId), body: withoutSecrets(before.body) });
    const everyone = before.meta.mentionsEveryone === true && mentionsEveryone(body);
    const named = await peopleNamed(tx, before, body);
    const [row] = await tx
      .update(messages)
      .set({
        body,
        meta: await metaFor(tx, before, body, everyone),
        // Only people: the agents it named were asked then, and an edit asks nobody.
        mentionedUserIds: everyone ? [...new Set([...before.mentionedUserIds, ...named])] : named,
        editedAt: NOW,
      })
      .where(and(eq(messages.id, before.id), inMillisecondOf(messages.createdAt, before.createdAt)))
      .returning();
    const after = row ?? (await locked(tx, before));
    const renamed = await settle({ db: tx, pubsub: events.pubsub }, before, after);
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: userId },
      action: "message.edited",
      target: { type: "message", id: before.id },
      details: { channelId: before.channelId },
    });
    return { after, renamed };
  });
  await events.flush();
  for (const root of edited?.renamed ?? []) await tell(deps, root, true);
  return tell(deps, edited?.after ?? message, edited !== null);
}

/** People an edited message names, by the rule of a new one (`mentioned_people` in `insertMessageWithRuns`). */
async function peopleNamed(tx: Executor, m: Message, body: string): Promise<string[]> {
  const handles = await currentHandles(tx, m.orgId, parseMentionHandles(body));
  if (handles.length === 0) return [];
  const { organizationMembers: om } = schema;
  const rows = await tx
    .select({ userId: om.userId })
    .from(om)
    .innerJoin(channels, eq(channels.id, m.channelId))
    .where(
      and(
        eq(om.orgId, m.orgId),
        inArray(om.handle, handles),
        m.authorUserId ? ne(om.userId, m.authorUserId) : undefined,
        or(
          sql`exists (select 1 from ${channelMembers} cm where cm.channel_id = ${channels.id} and cm.user_id = ${om.userId})`,
          and(eq(channels.kind, "channel"), maySql(om.orgId, om.userId, "administrator")),
          and(
            inArray(channels.kind, ["task", "file"]),
            conversationReaderSql(sql`${m.channelId}::uuid`, sql`${om.userId}`),
          ),
        ),
      ),
    );
  return rows.map((r) => r.userId);
}

/** What an edited message's meta says of its words, written again: its channels, its passages, the whole room. */
async function metaFor(tx: Executor, m: Message, body: string, everyone: boolean): Promise<Message["meta"]> {
  const { channelRefs: known, quotes, mentionsEveryone: _, ...meta } = m.meta;
  const names = parseChannelNames(body);
  const [found] =
    names.length > 0
      ? rowsOf<{ refs: { channelRefs?: Record<string, string> } }>(
          await tx.execute(sql`select ${channelRefsSql(m.orgId, m.channelId, names)} as refs`),
        )
      : [];
  // A channel renamed since keeps its link under the name written here.
  const refs = {
    ...Object.fromEntries(Object.entries((known ?? {}) as Record<string, string>).filter(([n]) => names.includes(n))),
    ...found?.refs.channelRefs,
  };
  const kept = Array.isArray(quotes) ? quotesKept(quotes as QuoteRef[], body) : [];
  return {
    ...meta,
    ...(everyone ? { mentionsEveryone: true } : {}),
    ...(Object.keys(refs).length > 0 ? { channelRefs: refs } : {}),
    ...(kept.length > 0 ? { quotes: kept } : {}),
  };
}

/** Deletes a message: its words leave the row at once and wait 30 days for Undo. Deleted already: nothing happens. */
export async function deleteMessage(deps: MessageChangeDeps, userId: string, orgId: string, messageId: string) {
  const { message } = await writtenBy(deps.db, userId, orgId, messageId);
  if (standsForSomething(message)) {
    throw new ConflictError("This message stands for something else and can't be deleted", "message.not_deletable");
  }
  const events = holdEvents(deps.pubsub);
  const gone = await deps.db.transaction(async (tx) => {
    const before = await locked(tx, message);
    if (before.deletedAt) return null;
    const held = { db: tx, pubsub: events.pubsub };
    const fileIds = deps.artifacts ? await filesOfItsOwn(tx, before) : [];
    const [after] = await tx
      .update(messages)
      .set({ deletedAt: NOW })
      .where(and(eq(messages.id, before.id), inMillisecondOf(messages.createdAt, before.createdAt)))
      .returning();
    if (!after) throw new NotFoundError("Message not found");
    const undo: DeletedWith = {
      mentionedUserIds: before.mentionedUserIds,
      ...(await forgetLearned(tx, before)),
      fileIds,
      title: await renewThreadTitle(tx, after),
    };
    await tx
      .insert(messageVersions)
      .values({ ...versionOf(before, "delete", userId), body: before.body, meta: { ...before.meta, undo } });
    const renamed = await settle(held, before, after);
    for (const id of fileIds)
      if (deps.artifacts) await deleteArtifact({ ...deps.artifacts, ...held }, userId, orgId, id);
    if (undo.items.length > 0) await publishListChanged(events.pubsub, orgId, "memory");
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: userId },
      action: "message.deleted",
      target: { type: "message", id: before.id },
      details: { channelId: before.channelId },
    });
    const [{ replied } = { replied: false }] = await tx
      .select({ replied: sql<boolean>`${hasRepliesSql(orgId, sql`${before.id}::uuid`)}` })
      .from(organizations)
      .where(eq(organizations.id, orgId));
    return { after, replied, renamed };
  });
  await events.flush();
  if (!gone) return;
  const { after, replied } = gone;
  await publishChannelEvent(deps.pubsub, {
    type: "message.deleted",
    channelId: after.channelId,
    threadId: after.threadId,
    messageId: after.id,
    ...(replied ? { tombstone: messageView(after) } : {}),
  });
  await publishMessageChanged(deps.pubsub, listedAt(after));
  for (const root of gone.renamed) await tell(deps, root, true);
}

/** Undo of a delete, for who deleted it, while its words are kept. Not deleted: it is answered as it is. */
export async function restoreMessage(
  deps: MessageChangeDeps,
  userId: string,
  orgId: string,
  messageId: string,
): Promise<MessageView> {
  const { message } = await writtenBy(deps.db, userId, orgId, messageId);
  const events = holdEvents(deps.pubsub);
  const back = await deps.db.transaction(async (tx) => {
    const before = await locked(tx, message);
    if (!before.deletedAt) return null;
    const [kept] = await tx
      .select()
      .from(messageVersions)
      .where(
        and(
          eq(messageVersions.orgId, orgId),
          eq(messageVersions.messageId, before.id),
          eq(messageVersions.kind, "delete"),
          eq(messageVersions.byUserId, userId),
        ),
      )
      .orderBy(desc(messageVersions.createdAt))
      .limit(1);
    // Its thread became confidential meanwhile (ADR 0190): its words would come back unsealed.
    const sealed = !kept?.meta.confidential && (await threadIsConfidential(tx, orgId, before.threadId ?? before.id));
    if (!kept || sealed) throw new NotFoundError("This message can't come back", "message.erased");
    const { undo, ...meta } = kept.meta as Record<string, unknown> & { undo: DeletedWith };
    const [after] = await tx
      .update(messages)
      .set({
        deletedAt: null,
        body: kept.body,
        meta: { ...meta, ...(await freshCopies(tx, orgId, meta)) },
        mentionedUserIds: undo.mentionedUserIds,
      })
      .where(and(eq(messages.id, before.id), inMillisecondOf(messages.createdAt, before.createdAt)))
      .returning();
    if (!after) throw new NotFoundError("Message not found");
    // That it was deleted and came back stays on record; its words are in the row again.
    await tx.update(messageVersions).set({ body: "", meta: {} }).where(eq(messageVersions.id, kept.id));
    await tx.insert(messageVersions).values(versionOf(before, "restore", userId));
    const renamed = await settle({ db: tx, pubsub: events.pubsub }, before, after);
    if (undo.items.length > 0) {
      await rememberAgain(tx, orgId, undo);
      await publishListChanged(events.pubsub, orgId, "memory");
    }
    if (undo.title) {
      await tx
        .update(threads)
        .set({ title: undo.title, titleAuto: true })
        .where(and(eq(threads.orgId, orgId), eq(threads.rootMessageId, before.id), isNull(threads.title)));
    }
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: userId },
      action: "message.restored",
      target: { type: "message", id: before.id },
      details: { channelId: before.channelId },
    });
    return { after, fileIds: undo.fileIds, renamed };
  });
  await events.flush();
  for (const root of back?.renamed ?? []) await tell(deps, root, true);
  // One that can't come back (deleted for good meanwhile, no storage left) says so on the message, as any removed file.
  if (deps.artifacts)
    for (const id of back?.fileIds ?? [])
      await restoreArtifact(deps.artifacts, userId, orgId, id).catch(() => undefined);
  return tell(deps, back?.after ?? message, back !== null);
}

/** What a message has said, its words now first: for whoever reads the conversation. */
export async function messageVersionsOf(
  db: Database,
  userId: string,
  orgId: string,
  messageId: string,
): Promise<{ body: string; at: string }[]> {
  const message = await getMessage(db, orgId, messageId);
  if (!message) throw new NotFoundError("Message not found");
  await requireChannelAccess(db, userId, orgId, message.channelId);
  if (message.deletedAt || isConfidential(message.meta)) throw new NotFoundError("Message not found");
  const edits = await db
    .select({ body: messageVersions.body, until: messageVersions.createdAt })
    .from(messageVersions)
    .where(
      and(eq(messageVersions.orgId, orgId), eq(messageVersions.messageId, messageId), eq(messageVersions.kind, "edit")),
    )
    .orderBy(messageVersions.createdAt, messageVersions.id);
  // Each row holds what it said until then; what it said next was written at that moment.
  const said = [...edits.map((e) => withoutSecrets(e.body)), message.body];
  const at = [message.createdAt, ...edits.map((e) => e.until)];
  return said.map((body, i) => ({ body, at: (at[i] as Date).toISOString() })).reverse();
}

// ── What depends on it ───────────────────────────────────────────────────────

/** Where the lists show a message: a root whose thread goes on is a row of Threads too. */
const listedAt = (m: Message) => ({ channelId: m.channelId, threadId: m.threadId ?? m.id });

async function tell(deps: MessageChangeDeps, message: Message, changed: boolean): Promise<MessageView> {
  const [view = messageView(message)] = await withMessageDetails(deps.db, message.orgId, [message]);
  if (changed) {
    await publishMessageCreated(deps.pubsub, view, { changed: true, byWriter: true, activity: false });
    await publishMessageChanged(deps.pubsub, listedAt(message));
  }
  return view;
}

/**
 * Everything that holds a copy of a message's words says what it says now. Same steps for each of the three changes.
 * Returns the first messages of threads named by its words, whose own words changed with them.
 */
async function settle(deps: { db: Database; pubsub: PubSub }, before: Message, after: Message): Promise<Message[]> {
  const { db: tx } = deps;
  const { orgId, id } = after;
  const text = after.deletedAt ? null : readableBody(after.body, after.meta);
  const next = await rewriteCopies(tx, after, null);
  if (next) await enqueue(tx, { orgId, kind: MESSAGE_COPIES_JOB, payload: { messageId: id, after: next } });
  await syncWikiLinks(tx, orgId, { type: "message", id, channelId: after.channelId }, after.body);
  await indexAgain(tx, orgId, "message", [id], text === null);
  await forgetSummariesOf(tx, after);
  await rewriteAnswers(deps, before, after);
  if (!after.deletedAt) await renewThreadTitle(tx, after);
  const label = (m: Message) => notificationSnippet(readableBody(m.body, m.meta), 80);
  // Brought back, a message has no news to give again: its items went with it.
  if (!before.deletedAt) {
    await requoteNotifications(deps, orgId, after, {
      text: text === null ? null : notificationSnippet(text),
      quote: text === null ? null : notificationSnippet(text, 140),
      keeps: after.mentionedUserIds,
      ...(after.threadId || !label(before)
        ? {}
        : { labels: { from: label(before), to: text === null ? "" : label(after) } }),
    });
  }
  const renamed: Message[] = [];
  for (const root of await renameRangesOf(tx, before, after))
    renamed.push(root.after, ...(await settle(deps, root.before, root.after)));
  return renamed;
}

/**
 * A message that answered an agent's card is kept on it: the question it answered (`meta.answersQuestionId`), or the
 * browser help it ended (its note, of a run it went into).
 */
async function rewriteAnswers(deps: { db: Database; pubsub: PubSub }, before: Message, after: Message) {
  const { answersQuestionId, steeredRunIds } = (after.deletedAt ? before : after).meta;
  if (typeof answersQuestionId === "string") {
    const answer = after.deletedAt ? null : unsealed(after).body;
    await rewriteAnswer(deps, after.orgId, answersQuestionId, answer);
  }
  if (Array.isArray(steeredRunIds) && steeredRunIds.length > 0)
    await rewriteHandoffNotes(deps, after.orgId, steeredRunIds.map(String), [
      unsealed(before).body,
      unsealed(after).body,
    ]);
}

/** Messages of a channel looked at in one statement. */
const COPIES_PAGE = 5_000;

type CopiesCursor = { at: string; id: string };

/**
 * The replies to a message and the messages that quote it, all in its own channel and after it, say what it says now:
 * agents read them from the row, so nothing patched at read time is enough. One page of the channel, in the order of
 * its index on `(channel_id, created_at)`: a page costs the same however long the channel, and the job walks the rest
 * (`rewriteAllCopies`). No index leads to a message's copies: one on `meta` would make every update of any message's
 * `meta` rewrite all its indexes, for something as rare as this. Returns where the next page starts, or null at the end.
 */
async function rewriteCopies(tx: Executor, m: Message, after: CopiesCursor | null): Promise<CopiesCursor | null> {
  const from = after ?? { at: new Date(m.createdAt.getTime() - PLACE_KEPT_MS).toISOString(), id: m.id };
  const [page] = rowsOf<{
    n: number;
    end: CopiesCursor | null;
    hits: { id: string; at: string; replyTo?: ReplyRef; quotes?: QuoteRef[] }[];
  }>(await tx.execute(copiesPageSql(m, from, after !== null)));
  if (!page) return null;
  if (page.hits.length > 0) {
    const [source] = await quotedRows(tx, m.orgId, [m.id]);
    for (const hit of page.hits) {
      const now = copiesOf(hit, m.id, source);
      if (!now) continue;
      await tx
        .update(messages)
        .set({ meta: sql`${messages.meta} || ${JSON.stringify(now)}::jsonb` })
        .where(
          and(eq(messages.id, hit.id), sql`${messages.createdAt} = ${hit.at}::timestamptz`, isNull(messages.deletedAt)),
        );
    }
  }
  return Number(page.n) < COPIES_PAGE ? null : page.end;
}

/** The page `rewriteCopies` reads: how many messages, where it ends, and those that name `m`. */
export const copiesPageSql = (m: Pick<Message, "id" | "orgId" | "channelId">, from: CopiesCursor, past: boolean) =>
  sql`with page as materialized (
      select c.id, c.created_at, c.meta->'replyTo' as reply, c.meta->'quotes' as quotes from ${messages} c
      where c.org_id = ${m.orgId}::uuid and c.channel_id = ${m.channelId}::uuid and c.created_at >= ${from.at}::timestamptz
        ${past ? sql`and (c.created_at, c.id) > (${from.at}::timestamptz, ${from.id}::uuid)` : sql``}
      order by c.created_at, c.id limit ${COPIES_PAGE}
    )
    select (select count(*)::int from page) as n,
      (select json_build_object('at', created_at::text, 'id', id) from page order by created_at desc, id desc limit 1) as "end",
      coalesce((select json_agg(json_build_object('id', id, 'at', created_at::text, 'replyTo', reply, 'quotes', quotes))
        from page where reply->>'messageId' = ${m.id}
          or quotes @> ${JSON.stringify([{ source: { messageId: m.id } }])}::jsonb), '[]'::json) as hits`;

/** Job `MESSAGE_COPIES_JOB`: the rest of a long channel, a page at a time, from the message as it is at each. */
export async function rewriteAllCopies(db: Database, orgId: string, messageId: string, after: CopiesCursor) {
  for (let at: CopiesCursor | null = after; at; ) {
    const message = await getMessage(db, orgId, messageId);
    if (!message) return;
    at = await rewriteCopies(db, message, at);
  }
}

/** A message back from a delete: what it said of others, as those are now (one may be gone meanwhile). */
async function freshCopies(tx: Executor, orgId: string, meta: Record<string, unknown>) {
  const quotes = (Array.isArray(meta.quotes) ? meta.quotes : []) as QuoteRef[];
  const ids = new Set([
    ...((meta.replyTo as ReplyRef | undefined)?.messageId ? [(meta.replyTo as ReplyRef).messageId] : []),
    ...quotes.flatMap((q) => (q.source.kind === "message" ? [q.source.messageId] : [])),
  ]);
  if (ids.size === 0) return {};
  const rows = new Map((await quotedRows(tx, orgId, [...ids])).map((r) => [r.id, r]));
  let now: { replyTo?: unknown; quotes?: unknown } = { replyTo: meta.replyTo, quotes: meta.quotes };
  for (const id of ids) now = { ...now, ...copiesOf(now, id, rows.get(id)) };
  return Object.fromEntries(Object.entries(now).filter(([, v]) => v !== undefined));
}

const SUMMARIES = ["thread_summary", "period_summary"] as const;

/**
 * Empties what was remembered from this message, unless it came from another one still there too or it is the agent's
 * own (`goesWithSources`): people and agents open archived memory. Every version of it. Returns what it said, for Undo.
 */
async function forgetLearned(tx: Executor, m: Message): Promise<Pick<DeletedWith, "items" | "receipts">> {
  const { orgId } = m;
  const sourcesGone = sql<boolean>`not exists (select 1 from unnest(${contextItems.sourceIds}) as s(id) where not exists (
    select 1 from ${messages} g where g.org_id = ${orgId}::uuid and g.id = s.id and g.deleted_at is not null))`;
  const learned = await tx
    .select()
    .from(contextItems)
    .where(
      and(
        eq(contextItems.orgId, orgId),
        arrayContains(contextItems.sourceIds, [m.id]),
        notInArray(contextItems.kind, [...SUMMARIES]),
        notForgottenSql(),
        sourcesGone,
      ),
    )
    .for("update");
  /** Each one that changes, with what stays of its text. */
  const left = new Map<typeof contextItems.$inferSelect, string>();
  for (const i of learned) if (i.kind !== "entity_profile" && goesWithSources(i)) left.set(i, "");
  // A profile keeps notes from many threads, a line each: a version names the messages of its last one, which the
  // later versions repeat. The line goes from all of them, unless one still there says the same.
  const entities = [...new Set(learned.flatMap((i) => (i.kind === "entity_profile" && i.scopeId ? [i.scopeId] : [])))];
  if (entities.length > 0) {
    const versions = await tx
      .select({ item: contextItems, gone: sourcesGone })
      .from(contextItems)
      .where(
        and(
          eq(contextItems.orgId, orgId),
          eq(contextItems.kind, "entity_profile"),
          inArray(contextItems.scopeId, entities),
          notForgottenSql(),
        ),
      )
      .for("update");
    const lastLine = (i: { content: string }) => i.content.split("\n").at(-1) ?? "";
    for (const entity of entities) {
      const its = versions.filter((v) => v.item.scopeId === entity);
      const named = its.filter((v) => v.item.sourceIds.length > 0);
      const lines = new Set(named.filter((v) => v.gone).map((v) => lastLine(v.item)));
      for (const v of named) if (!v.gone) lines.delete(lastLine(v.item));
      for (const { item } of its) {
        const content = item.content
          .split("\n")
          .filter((l) => !lines.has(l))
          .join("\n");
        if (content !== item.content) left.set(item, content);
      }
    }
  }
  const items: ForgottenItem[] = [];
  for (const [{ id, kind, status, scopeId, subjectKey, title, content, link }, stays] of left) {
    items.push({ id, status, scopeId, subjectKey, title, content, link });
    await tx
      .update(contextItems)
      .set({
        content: stays,
        updatedAt: new Date(),
        ...(stays
          ? {}
          : {
              status: "archived" as const,
              title: "",
              subjectKey: "",
              link: null,
              // A profile's is the name it is about.
              ...(kind === "entity_profile" ? { scopeId: null } : {}),
            }),
      })
      .where(eq(contextItems.id, id));
  }
  const kept = new Set([...left].flatMap(([i, stays]) => (stays ? [i.id] : [])));
  const ids = items.map((i) => i.id);
  await indexAgain(tx, orgId, "context_item", [...kept], false);
  await indexAgain(
    tx,
    orgId,
    "context_item",
    ids.filter((id) => !kept.has(id)),
    true,
  );
  return { items, receipts: await forgetReceipts(tx, orgId, new Set(ids), [...left.keys()]) };
}

/** The receipts under the agent's reply ("saved to memory: …") quote the memory, and the one it replaced. */
async function forgetReceipts(
  tx: Executor,
  orgId: string,
  ids: Set<string>,
  items: (typeof contextItems.$inferSelect)[],
): Promise<DeletedWith["receipts"]> {
  if (ids.size === 0) return {};
  const targets = [...new Set([...ids, ...items.flatMap((i) => i.supersededBy ?? [])])];
  const rows = await tx
    .select()
    .from(agentActions)
    .where(
      and(
        eq(agentActions.orgId, orgId),
        eq(agentActions.targetType, "memory"),
        inArray(agentActions.targetId, targets),
      ),
    );
  const said: DeletedWith["receipts"] = {};
  for (const { id, targetId, params, before } of rows) {
    const gone = ["text", "previousText"].filter(
      (key) => typeof params[key] === "string" && ids.has(key === "text" ? targetId : String(before?.itemId)),
    );
    if (gone.length === 0) continue;
    said[id] = Object.fromEntries(gone.map((key) => [key, params[key]]));
    await tx
      .update(agentActions)
      .set({ params: { ...params, ...Object.fromEntries(gone.map((key) => [key, "…"])) } })
      .where(eq(agentActions.id, id));
  }
  return said;
}

/** Puts back what `forgetLearned` took. */
async function rememberAgain(tx: Executor, orgId: string, { items, receipts }: DeletedWith) {
  for (const { id, ...said } of items)
    await tx
      .update(contextItems)
      .set({ ...said, updatedAt: new Date() })
      .where(and(eq(contextItems.orgId, orgId), eq(contextItems.id, id)));
  await indexAgain(
    tx,
    orgId,
    "context_item",
    items.map((i) => i.id),
    false,
  );
  for (const [id, said] of Object.entries(receipts))
    await tx
      .update(agentActions)
      .set({ params: sql`${agentActions.params} || ${JSON.stringify(said)}::jsonb` })
      .where(and(eq(agentActions.orgId, orgId), eq(agentActions.id, id)));
}

/** An upload waits this long in a draft at most to count as made for the message that carries it. */
const DRAFT_MS = 86_400_000;
/** The most messages of the workspace looked at to tell that no other one carries a file. */
const FILE_SEARCH = 5_000;

/**
 * The files uploaded for this message and used nowhere else: its writer's, in this conversation, never filed in a
 * folder, changed, shared or talked about, on no other message of the workspace, on no task and in no mission's
 * delivery. In doubt it stays: it is still theirs to delete in the Drive.
 */
async function filesOfItsOwn(tx: Executor, m: Message): Promise<string[]> {
  const ids = fileIdsOf(m.meta);
  if (ids.length === 0 || !m.authorUserId) return [];
  const [task] = await tx
    .select({ id: issues.id })
    .from(issues)
    .where(and(eq(issues.orgId, m.orgId), sql`${issues.source}->>'messageId' = ${m.id}`))
    .limit(1);
  if (task) return [];
  const files = await tx
    .select({ id: artifacts.id, createdAt: artifacts.createdAt })
    .from(artifacts)
    .where(
      and(
        eq(artifacts.orgId, m.orgId),
        inArray(artifacts.id, ids),
        eq(artifacts.kind, "file"),
        eq(artifacts.channelId, m.channelId),
        eq(artifacts.createdByType, "person"),
        eq(artifacts.createdById, m.authorUserId),
        eq(artifacts.currentVersion, 1),
        eq(artifacts.share, "conversation"),
        isNull(artifacts.folderId),
        isNull(artifacts.conversationChannelId),
        isNull(artifacts.deletedAt),
        sql`${artifacts.createdAt} > ${new Date(m.createdAt.getTime() - DRAFT_MS).toISOString()}::timestamptz`,
      ),
    );
  const own: string[] = [];
  for (const file of files) {
    const attached = (t: typeof issues | typeof missionReviews | typeof missionDeliveries) =>
      sql`exists (select 1 from ${t} t where t.org_id = ${m.orgId}::uuid and t.artifact_ids @> array[${file.id}::uuid])`;
    // Channel by channel, in the order of its index: no index leads to a workspace's messages by date.
    const [seen] = rowsOf<{ n: number; used: boolean | null }>(
      await tx.execute(sql`select count(*)::int as n, bool_or(x.files @> ${JSON.stringify([{ id: file.id }])}::jsonb)
          or ${attached(issues)} or ${attached(missionReviews)} or ${attached(missionDeliveries)} as used
        from (select o.files from ${channels} c cross join lateral (
            select o.meta->'artifacts' as files from ${messages} o
            where o.org_id = ${m.orgId}::uuid and o.channel_id = c.id
              and o.created_at >= ${file.createdAt.toISOString()}::timestamptz and o.id <> ${m.id}::uuid
              and o.deleted_at is null
            order by o.created_at limit ${FILE_SEARCH + 1}) o
          where c.org_id = ${m.orgId}::uuid limit ${FILE_SEARCH + 1}) x`),
    );
    if (Number(seen?.n ?? 0) <= FILE_SEARCH && !seen?.used) own.push(file.id);
  }
  return own;
}

// ── Erasing ──────────────────────────────────────────────────────────────────

const PRUNE_PAGE = 500;

/**
 * The daily erase: a message deleted more than `DELETED_MESSAGE_DAYS` ago loses every version of it, and its recording;
 * one that came back, only the note that it did. A workspace kept from deletion keeps its own. What an edited message
 * said before stays as long as the message does.
 */
export async function pruneMessageVersions(
  deps: { db: Database; blobs?: VoiceDeps["blobs"] },
  now = new Date(),
): Promise<number> {
  const { db } = deps;
  const cutoff = new Date(now.getTime() - DELETED_MESSAGE_DAYS * 86_400_000);
  let erased = 0;
  for (;;) {
    const due = await db
      .select({ version: messageVersions, deletedAt: messages.deletedAt })
      .from(messageVersions)
      .innerJoin(organizations, eq(organizations.id, messageVersions.orgId))
      .leftJoin(messages, and(eq(messages.orgId, messageVersions.orgId), eq(messages.id, messageVersions.messageId)))
      .where(and(ne(messageVersions.kind, "edit"), lt(messageVersions.createdAt, cutoff), sql`not ${keptOrg}`))
      .orderBy(messageVersions.createdAt)
      .limit(PRUNE_PAGE);
    for (const { version: v, deletedAt } of due) {
      const gone = v.kind === "delete" && deletedAt !== null && deletedAt <= cutoff;
      if (gone && v.meta.voice) await dropMessageVoice(deps, v);
      await db
        .delete(messageVersions)
        .where(gone ? eq(messageVersions.messageId, v.messageId) : eq(messageVersions.id, v.id));
      if (gone) erased++;
    }
    if (due.length < PRUNE_PAGE) return erased;
  }
}
