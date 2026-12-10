import { and, type Executor, eq, isNotNull, isNull, rowsOf, schema, sql } from "@agenteschat/db";
import { agentDmKey } from "./dms";
import { handOffThreadOf, inChannelRun, opensHandOffThread } from "./run-scope";
import { type AgentRun, type RunStatus, replyThreadOf } from "./runs";

const { agentRuns, channels, handOffLabelCounters, messages, threads } = schema;

/**
 * Threads an agent opens in its DM with another agent, one per hand-off (ADR 0095 addendum of 2026-12-09): `thread`
 * on `tell_agent` and `ask_agent`, closed with `close_thread`. Each is a conversation of its own: one run of the other
 * agent per thread (`startOrJoinRun` reads `meta.handOffThread` on the root), reading only that thread (`context.ts`).
 */

/** The longest title a hand-off thread takes. */
export const HAND_OFF_TITLE_MAX = 120;
/** How long an open hand-off thread stays listed to the agent that opened it. */
const LISTED_DAYS = 14;
/** How many open hand-off threads the block lists. */
const THREADS_LISTED = 8;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Where a hand-off goes: the DM's main timeline (null), a new thread, or an open one. */
export type ThreadChoice = null | { new: { title?: string } } | { rootId: string };

/** The `thread` and `title` inputs of `tell_agent` and `ask_agent`, as a choice, or why they can't be one. */
export function threadChoiceOf(input: Record<string, unknown>): { choice: ThreadChoice } | { refused: string } {
  const raw = typeof input.thread === "string" ? input.thread.trim() : "";
  const title = typeof input.title === "string" ? input.title.replace(/\s+/g, " ").trim() : "";
  if (!raw) {
    return title ? { refused: 'A title names a new thread: send it with `thread: "new"`.' } : { choice: null };
  }
  if (raw.toLowerCase() === "new")
    return { choice: { new: title ? { title: title.slice(0, HAND_OFF_TITLE_MAX) } : {} } };
  if (title) return { refused: "A title is only for a new thread: leave it out when you write in one." };
  if (!UUID.test(raw))
    return { refused: 'Write `thread` as "new" or as the id of a thread you opened with that agent.' };
  return { choice: { rootId: raw.toLowerCase() } };
}

/**
 * The root of an open hand-off thread `senderAgentId` opened in its DM with `targetAgentId`, or why a note can't go
 * there: another agent's thread, another DM's, or a closed one.
 */
export async function openHandOffRoot(
  db: Executor,
  input: { orgId: string; senderAgentId: string; targetAgentId: string; rootId: string; handle: string },
): Promise<{ channelId: string; rootId: string } | { refused: string }> {
  const [found] = await db
    .select({ id: messages.id, channelId: messages.channelId, meta: messages.meta, state: threads.state })
    .from(messages)
    .innerJoin(channels, and(eq(channels.orgId, messages.orgId), eq(channels.id, messages.channelId)))
    .leftJoin(threads, and(eq(threads.orgId, messages.orgId), eq(threads.rootMessageId, messages.id)))
    .where(
      and(
        eq(messages.orgId, input.orgId),
        eq(messages.id, input.rootId),
        eq(channels.dmKey, agentDmKey(input.senderAgentId, input.targetAgentId)),
        isNull(messages.threadId),
        isNull(messages.deletedAt),
      ),
    );
  if (!found || handOffThreadOf(found.meta)?.by !== input.senderAgentId) {
    return {
      refused: `You have no thread ${input.rootId} with @${input.handle}. Leave \`thread\` out, or open one with \`thread: "new"\`.`,
    };
  }
  if ((found.state ?? "open") !== "open") {
    return {
      refused: `Your thread ${input.rootId} with @${input.handle} is closed: nothing more goes there. Open a new one with \`thread: "new"\` if there is more to do.`,
    };
  }
  return { channelId: found.channelId, rootId: found.id };
}

/** The thread's row (its title, its label, its state), written with its root. */
export async function addHandOffThreadRow(
  tx: Executor,
  root: { orgId: string; channelId: string; id: string },
  title: string | undefined,
  label?: number,
) {
  await tx
    .insert(threads)
    .values({
      orgId: root.orgId,
      channelId: root.channelId,
      rootMessageId: root.id,
      title: title ?? null,
      handOffLabel: label ?? null,
    })
    .onConflictDoNothing({ target: [threads.orgId, threads.rootMessageId] });
}

/**
 * The label and title of a hand-off thread about to open from the run `runId` (ADR 0095 addendum of 2026-12-09 on
 * labels). A run at work in a labelled hand-off thread passes its label on, and its title for a new thread given none:
 * one task keeps one number down the chain of agents (an orchestrator's #1 to @spec is @spec's #1 to @coder). From
 * anywhere else, the workspace's next number. Read from the run's own thread, never from what the agent wrote.
 */
export async function handOffLabelFor(
  tx: Executor,
  input: { orgId: string; runId: string; title?: string },
): Promise<{ label: number; title?: string }> {
  const [from] = await tx
    .select({ label: threads.handOffLabel, title: threads.title })
    .from(agentRuns)
    .innerJoin(
      threads,
      and(
        eq(threads.orgId, agentRuns.orgId),
        eq(threads.channelId, agentRuns.channelId),
        eq(threads.rootMessageId, agentRuns.threadRootId),
      ),
    )
    .where(and(eq(agentRuns.orgId, input.orgId), eq(agentRuns.id, input.runId), isNotNull(threads.handOffLabel)));
  if (from?.label != null) {
    const title = input.title ?? from.title ?? undefined;
    return { label: from.label, ...(title ? { title } : {}) };
  }
  const [next] = await tx
    .insert(handOffLabelCounters)
    .values({ orgId: input.orgId, last: 1 })
    .onConflictDoUpdate({ target: handOffLabelCounters.orgId, set: { last: sql`${handOffLabelCounters.last} + 1` } })
    .returning({ last: handOffLabelCounters.last });
  return { label: next?.last ?? 1, ...(input.title ? { title: input.title } : {}) };
}

/**
 * "#1 login by SSO", "#1": how a hand-off thread is named to agents and people. A title that already starts with its
 * label (a work named after its thread) keeps it once.
 */
export function handOffName(t: { label: number | null; title: string | null | undefined }) {
  const title = t.title?.trim() ?? "";
  if (t.label == null) return title;
  const label = `#${t.label}`;
  return title === label || title.startsWith(`${label} `) ? title : [label, title].filter(Boolean).join(" ");
}

/** A hand-off thread as the apps show it: its label, title and state, and, closed with `close_thread`, by whom and why. */
export interface HandOffThreadView {
  /** Its root message. */
  id: string;
  /** Null on a thread opened before labels. */
  label: number | null;
  title: string | null;
  state: "open" | "closed";
  /** Closed by `close_thread`: the agent that opened and closed it. */
  closedByAgentId: string | null;
  closeReason: string | null;
  /** When, as an ISO time. */
  closedAt: string | null;
}

/**
 * The hand-off threads these messages are in (each its root or a reply under it), by message id; a message in none
 * is left out. Read by org, channel and id: `messages` is partitioned by time (ADR 0009).
 */
export async function handOffThreadsOf(
  db: Executor,
  orgId: string,
  refs: readonly { channelId: string; messageId: string }[],
): Promise<Map<string, HandOffThreadView>> {
  const out = new Map<string, HandOffThreadView>();
  const unique = [...new Map(refs.map((r) => [r.messageId, r])).values()];
  if (unique.length === 0) return out;
  const rows = rowsOf<{
    message_id: string;
    id: string;
    label: number | null;
    title: string | null;
    meta_title: string | null;
    state: string | null;
    closed_by_agent_id: string | null;
    close_reason: string | null;
    closed_at: string | Date | null;
  }>(
    await db.execute(sql`select m.id as message_id, root.id, t.hand_off_label as label, t.title,
        root.meta->'handOffThread'->>'title' as meta_title, t.state, t.closed_by_agent_id, t.close_reason, t.closed_at
      from (values ${sql.join(
        unique.map((r) => sql`(${r.channelId}::uuid, ${r.messageId}::uuid)`),
        sql`, `,
      )}) as ref(channel_id, message_id)
      join ${messages} m on m.org_id = ${orgId}::uuid and m.channel_id = ref.channel_id and m.id = ref.message_id
      join ${messages} root on root.org_id = m.org_id and root.channel_id = m.channel_id
        and root.id = coalesce(m.thread_id, m.id) and ${opensHandOffThread(sql`root`)}
      left join ${threads} t on t.org_id = root.org_id and t.root_message_id = root.id`),
  );
  for (const r of rows) {
    const closed = r.state === "closed";
    out.set(r.message_id, {
      id: r.id,
      label: r.label == null ? null : Number(r.label),
      title: r.title ?? r.meta_title,
      // Archived reads as closed: nothing more goes there either.
      state: !r.state || r.state === "open" ? "open" : "closed",
      closedByAgentId: closed ? r.closed_by_agent_id : null,
      closeReason: closed ? r.close_reason : null,
      closedAt: closed && r.closed_at ? new Date(r.closed_at).toISOString() : null,
    });
  }
  return out;
}

/** An open hand-off thread as the agent that opened it reads it. */
export interface OpenHandOffThread {
  id: string;
  /** Its chain's label; null on a thread opened before labels. */
  label: number | null;
  title: string | null;
  /** The first words of the note or question that opened it. */
  opening: string;
  handle: string;
  /** The other agent's latest run there, null when none took it yet. */
  status: RunStatus | null;
  createdAt: Date;
}

/**
 * The hand-off threads this agent opened from the conversation `run` works in and hasn't closed, from the last
 * `LISTED_DAYS` days, newest first. In a channel or another agents' DM, from its thread or main timeline; in a person's
 * DM, from anywhere in it.
 */
export async function openHandOffThreads(
  db: Executor,
  run: Pick<AgentRun, "orgId" | "agentId" | "channelId" | "threadRootId" | "triggerMessageId" | "replyInThread">,
  withPerson: boolean,
): Promise<OpenHandOffThread[]> {
  const conversation = withPerson
    ? sql`true`
    : replyThreadOf(run)
      ? sql`ar.thread_root_id = ${run.threadRootId}::uuid`
      : inChannelRun(sql`ar`);
  const rows = rowsOf<{
    id: string;
    label: number | null;
    title: string | null;
    opening: string;
    handle: string;
    status: RunStatus | null;
    created_at: string | Date;
  }>(
    await db.execute(sql`select t.root_message_id as id, t.hand_off_label as label, t.title, left(c.question, 200) as opening, a.handle,
        (select r.status from agent_runs r where r.org_id = t.org_id and r.channel_id = t.channel_id
          and r.thread_root_id = t.root_message_id and r.agent_id = c.target_agent_id
          order by r.created_at desc limit 1) as status,
        t.created_at
      from threads t
      join agent_consultations c on c.org_id = t.org_id and c.message_id = t.root_message_id
      join agent_runs ar on ar.id = c.asker_run_id
      join agents a on a.id = c.target_agent_id
      where t.org_id = ${run.orgId}::uuid and t.state = 'open' and c.asker_agent_id = ${run.agentId}::uuid
        and t.created_at > now() - make_interval(days => ${LISTED_DAYS})
        and ar.channel_id = ${run.channelId}::uuid and ${conversation}
      order by t.created_at desc
      limit ${THREADS_LISTED}`),
  );
  return rows.map((r) => ({
    id: r.id,
    label: r.label == null ? null : Number(r.label),
    title: r.title,
    opening: r.opening,
    handle: r.handle,
    status: r.status,
    createdAt: new Date(r.created_at),
  }));
}

/** How a thread's other agent stands there, in a word or two. */
function threadState(status: RunStatus | null) {
  if (status === null || status === "queued") return "not started yet";
  if (status === "running") return "working";
  if (status === "waiting_input" || status === "waiting_approval")
    return "waiting (a person, an approval or a colleague)";
  if (status === "done") return "answered; idle";
  return "its last run ended without finishing";
}

/** "# Your threads with other agents": the open hand-off threads, so the agent knows where its next note goes. */
export function handOffThreadsBlock(rows: OpenHandOffThread[]): string | null {
  if (rows.length === 0) return null;
  const lines = rows.map((t) => {
    const name = t.title ? `"${t.title}"` : `opened with "${t.opening.replace(/\s+/g, " ").slice(0, 80)}"`;
    const label = t.label != null ? `#${t.label} ` : "";
    return `- ${label}${t.id} with @${t.handle}, ${name}: ${threadState(t.status)}`;
  });
  return [
    "# Your threads with other agents",
    "Hand-off threads you opened from here and haven't closed. Each is its own conversation with that agent: it sees only that thread. #N is the task's label: a thread you open from inside one keeps it, so the same task reads the same number with every agent.",
    ...lines,
    'To add to one, pass its id as `thread` in tell_agent or ask_agent; for new work open another (`thread: "new"`). Close one with close_thread once its work is done or no longer wanted.',
  ].join("\n");
}
