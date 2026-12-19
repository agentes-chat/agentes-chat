/**
 * The minutes of a conversation a Charm recorded (ADR 0320): a summary, what was decided and the tasks by owner, as a
 * card the recording's agent posts in the person's DM with it (`meta.charmRecap`, the shape of a call's recap card,
 * ADR 0297, so the apps draw both alike). The message's words are the minutes in full, for the agent, for search and
 * for an app that doesn't draw the card. "Make tasks" makes one task per item, once.
 */
import type { PubSub } from "@agenteschat/adapters";
import { and, asc, type Database, eq, schema, sql } from "@agenteschat/db";
import type { CallOwner, CharmRecapCard } from "./calls/types";
import { requireChannelAccess } from "./channels";
import { ForbiddenError, NotFoundError } from "./errors";
import { publishChannelEvent, publishMessageCreated, publishUserEvent } from "./events";
import { clockOf } from "./format";
import type { ModelGateway } from "./gateway";
import { createIssue } from "./issues";
import { insertMessage, messageView } from "./messages";
import { can } from "./organizations";
import { PermanentJobError } from "./outbox";

const { charmRecordings, charmRecordingSegments, organizationMembers, users, messages } = schema;

/** The Charm hears of its minutes on this user event (`rec.done` to a connected Charm). */
export const CHARM_REC_DONE_EVENT = "charm.rec.done";
const TRANSCRIPT_CHARS = 120_000;
/** At most this many people of the workspace are named to the model as owners. */
const PEOPLE_MAX = 80;

export interface CharmMinutesDeps {
  db: Database;
  pubsub?: PubSub;
  gateway: Pick<ModelGateway, "complete">;
  /** The workspace's summary model; null: it has none it can call. */
  resolveModel: (orgId: string) => Promise<string | null>;
}

const MINUTES_SYSTEM = `You write the minutes of a conversation recorded on a small device, from its transcript.
Each line of the transcript is "[m:ss] <words>"; who said what is not known.
The people of the workspace are listed as "<id> <name>": name one as a task's owner only when the conversation clearly gives the task to them, by name.
Answer in the language most of the conversation was in.
- title: what the conversation was about, at most 60 characters.
- summary: two or three sentences.
- actionItems: what someone agreed to do, at most 15, short and concrete. owner is a person's id from the list, or null. due is a date (YYYY-MM-DD) only when one was said, else null.
- decisions: what was decided, at most 10, one line each.
- sections: the conversation's parts in order, at most 8, each with a short title, two or three sentences, and atMs, the milliseconds of the line where it starts.
- minutes: the whole minutes as plain text for a chat message: the title, the summary, then the decisions and the tasks (with their owners' names) as short lists, each list under a heading in the conversation's language.
Never invent anything that wasn't said.`;

const MINUTES_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    summary: { type: "string" },
    actionItems: {
      type: "array",
      items: {
        type: "object",
        properties: {
          text: { type: "string" },
          owner: { type: ["string", "null"] },
          due: { type: ["string", "null"] },
        },
        required: ["text", "owner", "due"],
        additionalProperties: false,
      },
    },
    decisions: { type: "array", items: { type: "string" } },
    sections: {
      type: "array",
      items: {
        type: "object",
        properties: { title: { type: "string" }, text: { type: "string" }, atMs: { type: ["integer", "null"] } },
        required: ["title", "text", "atMs"],
        additionalProperties: false,
      },
    },
    minutes: { type: "string" },
  },
  required: ["title", "summary", "actionItems", "decisions", "sections", "minutes"],
  additionalProperties: false,
};

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** `meta.charmRecap` of a message, or null: tolerates anything stored there. */
export function charmRecapOf(meta: Record<string, unknown> | null | undefined): CharmRecapCard | null {
  const card = meta?.charmRecap as Partial<CharmRecapCard> | undefined;
  return card && card.v === 1 && typeof card.recordingId === "string" && Array.isArray(card.actionItems)
    ? (card as CharmRecapCard)
    : null;
}

/** A recording's lines, where each starts in it: the Charm's count, else the sum of the segments before. */
async function linesOf(db: Database, recordingId: string) {
  const rows = await db
    .select()
    .from(charmRecordingSegments)
    .where(eq(charmRecordingSegments.recordingId, recordingId))
    .orderBy(asc(charmRecordingSegments.seq));
  let at = 0;
  return rows.flatMap((r) => {
    const startMs = r.offsetMs ?? at;
    at = startMs + r.durationMs;
    return r.text ? [{ seq: r.seq, startMs, endMs: at, text: r.text }] : [];
  });
}

/**
 * The `charm.rec.recap` job: the recording's minutes, posted once by its agent in the person's DM with it, and the
 * Charm told (`CHARM_REC_DONE_EVENT`). A recording with no words gets a card that says so, without the model.
 */
export async function postCharmRecap(deps: CharmMinutesDeps, recordingId: string): Promise<string | null> {
  const { db } = deps;
  const [rec] = await db.select().from(charmRecordings).where(eq(charmRecordings.id, recordingId));
  if (rec?.state !== "ended" || rec.recapMessageId) return null;
  const lines = await linesOf(db, recordingId);
  const words = lines.reduce((n, l) => n + l.text.split(/\s+/).filter(Boolean).length, 0);
  const people = await db
    .select({ id: users.id, name: users.name })
    .from(organizationMembers)
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .where(eq(organizationMembers.orgId, rec.orgId))
    .limit(PEOPLE_MAX);
  let raw: Record<string, unknown> = {};
  if (lines.length > 0) {
    const model = await deps.resolveModel(rec.orgId);
    if (!model) throw new PermanentJobError("no summary model for this workspace");
    const transcript = lines
      .map((l) => `[${clockOf(l.startMs / 1000)}] ${l.text}`)
      .join("\n")
      .slice(0, TRANSCRIPT_CHARS);
    const roster = people.map((p) => `u:${p.id} ${p.name}`).join("\n");
    const result = await deps.gateway.complete({
      orgId: rec.orgId,
      agentId: rec.agentId,
      kind: "summary",
      model,
      system: MINUTES_SYSTEM,
      messages: [{ role: "user", content: `People:\n${roster}\n\nTranscript:\n${transcript}` }],
      maxTokens: 4000,
      outputSchema: MINUTES_SCHEMA,
    });
    try {
      raw = JSON.parse(result.text) as Record<string, unknown>;
    } catch {}
  }
  const owners = new Map<string, CardPerson>();
  const ownerOf = (v: unknown): CallOwner | null => {
    const id = typeof v === "string" && v.startsWith("u:") ? v.slice(2) : null;
    const person = people.find((p) => p.id === id);
    if (!person) return null;
    owners.set(person.id, { kind: "person", id: person.id, name: person.name });
    return { kind: "person", id: person.id };
  };
  const list = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
  const endedAt = rec.endedAt ?? new Date();
  const durationMs = Math.max(lines.at(-1)?.endMs ?? 0, endedAt.getTime() - rec.startedAt.getTime(), 0);
  const actionItems = list(raw.actionItems)
    .slice(0, 15)
    .flatMap((i, n) => {
      const text = str(i.text, 1000);
      const due = str(i.due, 10);
      return text
        ? [
            {
              id: `a${n + 1}`,
              text,
              owner: ownerOf(i.owner),
              due: /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : null,
              taskNumber: null,
            },
          ]
        : [];
    });
  const [me] = people.filter((p) => p.id === rec.userId);
  const card: CharmRecapCard = {
    v: 1,
    recordingId,
    title: str(raw.title, 60),
    summary: str(raw.summary, 2000),
    startedAt: rec.startedAt.toISOString(),
    endedAt: endedAt.toISOString(),
    durationMs: Math.min(durationMs, 24 * 3_600_000),
    participants: [...(me ? [{ kind: "person" as const, id: me.id, name: me.name }] : []), ...owners.values()].filter(
      (p, i, all) => all.findIndex((q) => q.id === p.id) === i,
    ),
    actionItems,
    decisions: (Array.isArray(raw.decisions) ? raw.decisions : [])
      .map((d) => str(d, 1000))
      .filter(Boolean)
      .slice(0, 10),
    sections: list(raw.sections)
      .slice(0, 8)
      .flatMap((s) => {
        const title = str(s.title, 200);
        return title
          ? [{ title, text: str(s.text, 4000), atMs: typeof s.atMs === "number" ? Math.round(s.atMs) : null }]
          : [];
      }),
    words,
    state: "posted",
  };
  // Nothing made out of it: the card says the recording had no words, in place of minutes.
  const body = str(raw.minutes, 20_000) || [card.title, card.summary].filter(Boolean).join("\n\n") || "—";
  const posted = await db.transaction(async (tx) => {
    // Two workers on the same job: the second finds the minutes there.
    const [fresh] = await tx.select().from(charmRecordings).where(eq(charmRecordings.id, recordingId)).for("update");
    if (!fresh || fresh.recapMessageId) return null;
    const m = await insertMessage(tx, {
      orgId: rec.orgId,
      channelId: rec.channelId,
      author: { type: "agent", agentId: rec.agentId, runId: null, hop: 1, stretchId: null },
      body,
      meta: { charmRecap: card },
      origin: "system",
    });
    await tx
      .update(charmRecordings)
      .set({ recapMessageId: m.id, title: card.title, summary: card.summary })
      .where(eq(charmRecordings.id, recordingId));
    return m;
  });
  if (posted && deps.pubsub) {
    await publishMessageCreated(deps.pubsub, messageView(posted));
    await publishUserEvent(deps.pubsub, rec.orgId, rec.userId, {
      type: CHARM_REC_DONE_EVENT,
      gadgetId: rec.gadgetId,
      recordingId,
    });
  }
  return posted?.id ?? null;
}

type CardPerson = CharmRecapCard["participants"][number];

/** A recording of someone who may read its DM, or a 404. */
async function readable(db: Database, userId: string, orgId: string, recordingId: string) {
  const [rec] = await db
    .select()
    .from(charmRecordings)
    .where(and(eq(charmRecordings.orgId, orgId), eq(charmRecordings.id, recordingId)));
  if (!rec) throw new NotFoundError("No such recording", "charm_recording.not_found");
  const { membership } = await requireChannelAccess(db, userId, orgId, rec.channelId);
  return { rec, membership };
}

/** What was said in a recording, line by line, for who reads its DM. */
export async function charmRecordingTranscript(db: Database, userId: string, orgId: string, recordingId: string) {
  await readable(db, userId, orgId, recordingId);
  return (await linesOf(db, recordingId)).map((l) => ({ startMs: l.startMs, endMs: l.endMs, text: l.text }));
}

/** "Make tasks" on a recording's minutes: one task per item, its owner assigned, in the DM; decided once. */
export async function makeCharmRecordingTasks(
  deps: { db: Database; pubsub?: PubSub },
  userId: string,
  orgId: string,
  recordingId: string,
): Promise<CharmRecapCard> {
  const { db } = deps;
  const { rec, membership } = await readable(db, userId, orgId, recordingId);
  if (!rec.recapMessageId) throw new NotFoundError("This recording has no minutes yet", "charm_recording.no_recap");
  if (!can(membership, "post")) throw new ForbiddenError();
  const messageId = rec.recapMessageId;
  const claimed = await db
    .update(messages)
    .set({ meta: sql`jsonb_set(${messages.meta}, '{charmRecap,state}', '"tasks_made"')` })
    .where(
      and(
        eq(messages.id, messageId),
        eq(messages.channelId, rec.channelId),
        sql`${messages.meta}->'charmRecap'->>'state' = 'posted'`,
      ),
    )
    .returning({ meta: messages.meta, threadId: messages.threadId });
  if (claimed.length === 0) {
    const [row] = await db.select({ meta: messages.meta }).from(messages).where(eq(messages.id, messageId));
    const card = charmRecapOf(row?.meta as Record<string, unknown>);
    if (!card) throw new NotFoundError("This recording has no minutes yet", "charm_recording.no_recap");
    return card;
  }
  const card = charmRecapOf(claimed[0]?.meta as Record<string, unknown>) as CharmRecapCard;
  const actor = { type: "person" as const, userId };
  const source = { type: "message" as const, channelId: rec.channelId, messageId };
  for (const item of card.actionItems) {
    const input = { title: item.text.slice(0, 300), dueDate: item.due, source, channelId: rec.channelId };
    const owner = item.owner ? [{ type: item.owner.kind, id: item.owner.id }] : [];
    // An owner who may no longer take tasks here leaves the task unassigned rather than unmade.
    const issue = await createIssue(deps, actor, orgId, { ...input, assignees: owner }).catch(() =>
      createIssue(deps, actor, orgId, input),
    );
    item.taskNumber = issue.number;
  }
  card.state = "tasks_made";
  await db
    .update(messages)
    .set({ meta: sql`jsonb_set(${messages.meta}, '{charmRecap}', ${JSON.stringify(card)}::jsonb)` })
    .where(eq(messages.id, messageId));
  await publishChannelEvent(deps.pubsub, {
    type: "charm_recap.updated",
    channelId: rec.channelId,
    threadId: claimed[0]?.threadId ?? null,
    messageId,
    recap: card,
  });
  return card;
}

/** The minutes of this Charm's recordings it wasn't told of yet (`rec.done`), the newest last; few, and recent. */
export async function untoldCharmRecaps(db: Database, gadgetId: string) {
  return db
    .select({
      id: charmRecordings.id,
      key: charmRecordings.key,
      title: charmRecordings.title,
      summary: charmRecordings.summary,
    })
    .from(charmRecordings)
    .where(
      and(
        eq(charmRecordings.gadgetId, gadgetId),
        sql`${charmRecordings.recapMessageId} is not null`,
        sql`${charmRecordings.toldAt} is null`,
        sql`${charmRecordings.endedAt} > now() - interval '7 days'`,
      ),
    )
    .orderBy(asc(charmRecordings.endedAt))
    .limit(5);
}

/** The Charm was told of these minutes. */
export const markCharmRecapTold = (db: Database, recordingId: string) =>
  db.update(charmRecordings).set({ toldAt: new Date() }).where(eq(charmRecordings.id, recordingId));
