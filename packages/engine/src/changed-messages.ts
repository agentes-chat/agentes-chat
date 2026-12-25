import { and, type Executor, eq, inArray, schema, sql } from "@agenteschat/db";
import { runAuthorityById, strangerMail } from "./authority";
import { stubOf } from "./confidential";
import { cutText } from "./format";
import { relayedPersonMessage } from "./message-origin";
import { inChannelRun } from "./run-scope";
import type { AgentRun } from "./runs";
import { neutralizeUntrusted } from "./untrusted";

const { agentRuns, agentRunSteps, messages, messageVersions, users } = schema;

/**
 * What an agent is told of messages that changed after it read them (ADR 0336 §9). A run reads its conversation once and
 * a computer's session goes on from one run to the next, so neither sees an edit, a delete or an Undo by itself. Each
 * change is told once: the step that keeps it (`toldChanges`) is what says so, whichever process told it.
 */

/** One change to a message (`message_versions`) a run hasn't been told of. */
export interface MessageChange {
  id: string;
  kind: "edit" | "delete" | "restore";
  messageId: string;
}

/** How a run ended whose message was deleted before it began (its `continuation` step's `rule`): Undo asks it again. */
export const MESSAGE_DELETED = "message_deleted";

/** The step that says a run was told of these. */
export const toldStep = (changes: MessageChange[]) => ({ toldChanges: changes.map((c) => c.id) });

/** Messages whose changes are told at once; the next step reads on. */
const CHANGES_PAGE = 20;

/** Spelled out: a one-table select renders its columns unqualified. */
const own = sql`"agent_runs"`;

/**
 * SQL, read beside a run's inbox: the changes it hasn't been told of, oldest first. To messages of its conversation that
 * it read (there when it started, or read as they came), and those its agent's run here before it read and that changed
 * since; an earlier run that never had a turn read nothing. A message deleted before the run it was sent to read it is
 * read here once it is back.
 *
 * Read at every step, and almost always empty. The planner can't tell: it guesses a range on `created_at` that comes
 * from the run at a third of the table, and joins the whole of `messages` to it. So the channel's changes of the last
 * day come first (`offset 0` and the `limit`s keep each part apart), and all else is looked up by id for those alone.
 */
export const untoldChanges = sql<MessageChange[]>`coalesce((
  select json_agg(json_build_object('id', c.id, 'kind', c.kind, 'messageId', c.message_id) order by c.created_at, c.id)
  from (select * from (
    select v.id, v.kind, v.message_id, v.created_at, dense_rank() over (order by v.message_id) as nth
    from (select * from ${messageVersions} mv
      where mv.org_id = ${own}.org_id and mv.channel_id = ${own}.channel_id
        and mv.created_at > ${own}.created_at - interval '1 day'
      order by mv.created_at offset 0) v
    cross join lateral (select id, thread_id, meta from ${messages}
      where org_id = v.org_id and id = v.message_id
        and created_at >= v.message_created_at and created_at < v.message_created_at + interval '1 millisecond'
      limit 1) m
    cross join lateral (
      select ${own}.id, ${own}.trigger_message_id, ${own}.created_at where v.created_at > ${own}.created_at
      union all
      (select p.id, p.trigger_message_id, p.created_at from ${agentRuns} p
      where v.created_at <= ${own}.created_at and p.org_id = ${own}.org_id and p.agent_id = ${own}.agent_id
        and p.channel_id = ${own}.channel_id and p.created_at < ${own}.created_at and not p.background
        and p.turns > 0
        and case when ${inChannelRun(own)} then ${inChannelRun(sql`p`)} else p.thread_root_id = ${own}.thread_root_id end
      order by p.created_at desc limit 1)
    ) r
    where (m.id = ${own}.thread_root_id or m.thread_id = ${own}.thread_root_id
        or (m.thread_id is null and ${inChannelRun(own)}))
      and ((v.created_at > r.created_at and (m.id = r.trigger_message_id or v.message_created_at <= r.created_at))
        or exists (select 1 from ${agentRunSteps} s where s.run_id = r.id and s.created_at < v.created_at
          and s.kind = 'context' and s.data->'steeredMessageIds' ? m.id::text)
        or (v.kind = 'restore' and m.meta->'steeredRunIds' ? r.id::text))
      and not exists (select 1 from ${agentRunSteps} s where s.run_id = r.id
        and s.kind = 'context' and s.data->'toldChanges' ? v.id::text offset 0)
    ) told where nth <= ${CHANGES_PAGE}) c), '[]'::json)`;

/** The changes a step's `toldChanges` names. */
export const changesById = (db: Executor, orgId: string, ids: string[]): Promise<MessageChange[]> =>
  db
    .select({ id: messageVersions.id, kind: sql<MessageChange["kind"]>`kind`, messageId: messageVersions.messageId })
    .from(messageVersions)
    .where(and(eq(messageVersions.orgId, orgId), inArray(messageVersions.id, ids)))
    .orderBy(messageVersions.createdAt, messageVersions.id);

export interface ToldChanges {
  /** What the agent reads; null: nothing it needs to know. */
  text: string | null;
  /** The message the run answers is gone. */
  triggerGone: boolean;
}

const at = (d: Date) => `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;

const STOP =
  " Stop what it asked for, unless a step is half done. If you already did something for it, say what in one line; if not and nothing else waits for your answer, end your turn without writing anything.";

/** These changes as the run reads them, each message as it is now. */
export async function changesText(
  db: Executor,
  run: Pick<AgentRun, "id" | "orgId" | "triggerMessageId" | "threadRootId">,
  changes: MessageChange[],
): Promise<ToldChanges> {
  const told: ToldChanges = { text: null, triggerGone: false };
  if (changes.length === 0) return told;
  const authority = await runAuthorityById(db, run.orgId, run.id);
  // What a stranger's run reads can be asked out of it, and these are the words of people here.
  if (strangerMail(authority)) return told;
  const apart = authority.kind === "person" && authority.apart === true;
  const rows = await db
    .select({
      id: messages.id,
      threadId: messages.threadId,
      createdAt: messages.createdAt,
      authorType: messages.authorType,
      origin: messages.origin,
      body: messages.body,
      meta: messages.meta,
      deletedAt: messages.deletedAt,
      name: users.name,
    })
    .from(messages)
    .leftJoin(users, eq(users.id, messages.authorUserId))
    .where(
      and(
        eq(messages.orgId, run.orgId),
        inArray(
          messages.id,
          changes.map((c) => c.messageId),
        ),
      ),
    );
  const byId = new Map(rows.map((m) => [m.id, m]));
  const lines: string[] = [];
  for (const id of new Set(changes.map((c) => c.messageId))) {
    const m = byId.get(id);
    if (!m || (apart && m.id !== run.threadRootId && m.threadId !== run.threadRootId)) continue;
    const kinds = new Set(changes.filter((c) => c.messageId === id).map((c) => c.kind));
    const who = m.name ?? "Someone";
    const isTrigger = id === run.triggerMessageId;
    const steered = m.meta.steeredRunIds;
    const asked = isTrigger || (Array.isArray(steered) && steered.includes(run.id));
    if (m.deletedAt) {
      if (isTrigger) told.triggerGone = true;
      lines.push(
        `[${who} deleted ${asked ? "a message you were working on" : "a message of this conversation"}, sent ${at(m.createdAt)}. Don't act on it or repeat what it said.${asked ? STOP : ""}]`,
      );
      continue;
    }
    const back = kinds.has("restore") && !kinds.has("delete");
    // Deleted and back before it was told of either: nothing happened.
    if (!back && !kinds.has("edit")) continue;
    const words = cutText(stubOf(m).body, 1500);
    const text = relayedPersonMessage(m) ? neutralizeUntrusted(words) : words;
    lines.push(
      back
        ? `[${who} brought back a message they had deleted (id ${id}).${asked ? " It counts again: do what it asks." : ""} It reads: ${text}]`
        : `[${who} edited a message (id ${id}). ${asked ? "Go by the new words" : "Take it into account; by itself it asks nothing new of you"}. It now reads: ${text}\nWhat it said before: expand ${id}]`,
    );
  }
  if (lines.length > 0) told.text = lines.join("\n\n");
  return told;
}
