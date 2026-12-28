import { createHash } from "node:crypto";
import {
  and,
  type Database,
  eq,
  getTableColumns,
  isNull,
  lt,
  lte,
  ne,
  or,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import type { ConnectorConnection } from "./connections";
import type { ServerListing } from "./mcp";

/**
 * One listing of a connection's MCP server for every process (`connector_tool_lists`): a server's whole list may weigh
 * megabytes, so one process asks for it and the others read it here. Between two whole listings the server is only
 * greeted (`initialize`, a few KB), which says as soon as a listing would that it is down or refuses the sign-in.
 *
 * Two processes may still be asking at once: a turn runs out, the server says its tools changed, a person changes the
 * connection. Turns are numbered, and an answer or a failure counts only while no later turn's answer is kept. The
 * numbers and the connection's version decide that, never two processes' clocks.
 */

const lists = schema.connectorToolLists;
const connections = schema.connectorConnections;

/** A server's whole list is asked for this often, and up to a fifth later: a workspace's connections drift apart. */
export const LIST_TTL_MS = 30 * 60_000;
/** Between two whole lists, how often a server in use is greeted. */
const GREET_EVERY_MS = 5 * 60_000;
/** A server that failed is tried again after this. */
const RETRY_MS = 60_000;
/** The process asking has this long before another may: longer than a request to a server may take. */
const TURN_MS = 2 * 60_000;
/** The soonest a server's word that its tools changed brings another listing. */
const LISTINGS_APART_MS = 60_000;
/** A server that fails this long after it last answered is taken as down: its tools are hidden. */
export const STALE_MAX_MS = 10 * 60_000;

type Connection = Pick<ConnectorConnection, "id" | "orgId" | "updatedAt">;

const { listing: _listing, orgId: _orgId, ...TIMES } = getTableColumns(lists);
export type StoredList = Omit<typeof lists.$inferSelect, "listing" | "orgId">;

const after = (ms: number) => new Date(Date.now() + ms);
const stamp = (at: Date) => sql`${at.toISOString()}::timestamptz`;

/** The row this very version of a connection was listed at. */
const at = (c: Connection) =>
  and(eq(lists.connectionId, c.id), eq(lists.orgId, c.orgId), eq(lists.version, c.updatedAt));

/** That row, while no turn later than `turn` was answered. */
const unanswered = (c: Connection, turn: number) => and(at(c), lt(lists.answeredTurn, turn));

/** `then` while `turn` is the last one; `other` once another process took one, or the server's word came. */
const ifLast = (turn: number, then: SQL, other: SQL) =>
  sql`case when ${lists.turn} = ${turn} then ${then} else ${other} end`;

/** The connection is still there, as `c` has it: neither removed nor changed. In milliseconds, as `c` holds the time. */
const current = (c: Connection) =>
  and(
    eq(connections.id, c.id),
    eq(connections.orgId, c.orgId),
    isNull(connections.revokedAt),
    sql`date_trunc('milliseconds', ${connections.updatedAt}) = ${stamp(c.updatedAt)}`,
  );

export const listingPrint = (text: string) => createHash("sha256").update(text).digest("hex");

/** When a connection's server was listed, greeted and is asked next; undefined when it never was, or changed since. */
export async function storedList(db: Database, c: Connection): Promise<StoredList | undefined> {
  const [row] = await db.select(TIMES).from(lists).where(at(c));
  return row;
}

/** The listing itself, with the print of that very text; null once it is gone. */
export async function storedListing(
  db: Database,
  c: Connection,
): Promise<{ listing: ServerListing; print: string } | null> {
  const [row] = await db.select({ listing: lists.listing, print: lists.print }).from(lists).where(at(c));
  return row ? { listing: JSON.parse(row.listing) as ServerListing, print: row.print } : null;
}

/** The row with this process's turn in it when it is the one to ask the server now: one is, however many look at once. */
export async function takeTurn(db: Database, c: Connection): Promise<StoredList | undefined> {
  const [taken] = await db
    .update(lists)
    .set({ checkAt: after(TURN_MS), turn: sql`${lists.turn} + 1` })
    .where(and(at(c), lte(lists.checkAt, after(0))))
    .returning(TIMES);
  return taken;
}

/** Whether what `turn` just read is still news: the connection is as it was, and no later turn was answered. */
export async function stillNews(db: Database, c: Connection, turn: number): Promise<boolean> {
  const [row] = await db
    .select({ answered: lists.answeredTurn })
    .from(connections)
    .leftJoin(lists, at(c))
    .where(current(c));
  return row !== undefined && (row.answered === null || row.answered < turn);
}

/**
 * Keeps what the server just answered. `whole`: its list was asked for, not only a greeting. `before`: the row with
 * this turn, whose text isn't written twice; undefined at a connection's first listing.
 */
export async function keepListing(
  db: Database,
  c: Connection,
  got: { text: string; print: string; serves: boolean },
  { whole, before }: { whole: boolean; before: StoredList | undefined },
): Promise<void> {
  const turn = before?.turn ?? 0;
  // Whom a key serves decides what an agent may be given: asked as often as a process looks.
  const greetAt = after(got.serves ? RETRY_MS : GREET_EVERY_MS);
  const now = after(0);
  const same = got.print === before?.print;
  const words = same ? {} : { listing: got.text, print: got.print };
  const answered = { seenAt: now, answeredTurn: turn, failing: false, down: false };
  if (!whole) {
    // A whole listing that is due sooner isn't put off by a greeting.
    const checkAt = ifLast(turn, sql`least(${stamp(greetAt)}, ${lists.listAt})`, sql`${lists.checkAt}`);
    await db
      .update(lists)
      .set({ ...words, ...answered, checkAt })
      .where(unanswered(c, turn));
    return;
  }
  const listAt = after(LIST_TTL_MS * (1 + Math.random() / 5));
  // Some servers say their tools changed in every session: once that word brought the same list, only the time counts.
  const early = before !== undefined && before.listAt.getTime() - before.listedAt.getTime() < LIST_TTL_MS;
  const row = { ...answered, listedAt: now, mutedUntil: same && early ? after(LIST_TTL_MS) : null };
  const first = { ...row, version: c.updatedAt, checkAt: greetAt, listAt, listing: got.text, print: got.print };
  if (!before) {
    await db
      .insert(lists)
      .values({ connectionId: c.id, orgId: c.orgId, ...first })
      .onConflictDoUpdate({
        target: lists.connectionId,
        set: { ...first, turn: 0 },
        // Another version's row: replaced unless this one is the old one.
        setWhere: and(ne(lists.version, c.updatedAt), sql`exists (select 1 from ${connections} where ${current(c)})`),
      });
    return;
  }
  // The server's word came while this list was on the way: it may be from before, so another one is due in a minute.
  const soon = stamp(after(LISTINGS_APART_MS));
  await db
    .update(lists)
    .set({
      ...row,
      ...words,
      checkAt: ifLast(turn, stamp(greetAt), sql`greatest(${lists.checkAt}, ${soon})`),
      listAt: ifLast(turn, stamp(listAt), sql`greatest(${lists.listAt}, ${soon})`),
    })
    .where(unanswered(c, turn));
}

/**
 * The server failed: tried again in a minute, by whichever process looks first. One failed try after a spell in which
 * nobody asked says little, so it takes two in a row to be down. True when it is; false too when a later turn was
 * answered meanwhile.
 */
export async function keepFailure(db: Database, c: Connection, turn: number): Promise<boolean> {
  const [row] = await db
    .update(lists)
    .set({
      failing: true,
      down: sql`${lists.down} or (${lists.failing} and ${lists.seenAt} <= ${stamp(after(-STALE_MAX_MS))})`,
      checkAt: ifLast(turn, stamp(after(RETRY_MS)), sql`${lists.checkAt}`),
    })
    .where(unanswered(c, turn))
    .returning({ down: lists.down });
  return row?.down ?? false;
}

export async function dropListing(db: Database, c: Connection): Promise<void> {
  await db.delete(lists).where(at(c));
}

/**
 * The server's own word says its tools changed: its whole list is due now, not at its time. That word counts once a
 * minute at most, and not at all for a while after it brought the same list (`mutedUntil`). False when it doesn't count.
 */
export async function askAgain(db: Database, c: Connection): Promise<boolean> {
  const now = after(0);
  const due = sql`greatest(${stamp(now)}, ${lists.listedAt} + ${`${LISTINGS_APART_MS} milliseconds`}::interval)`;
  const asked = await db
    .update(lists)
    .set({
      listAt: sql`least(${lists.listAt}, ${due})`,
      checkAt: sql`least(${lists.checkAt}, ${due})`,
      turn: sql`${lists.turn} + 1`,
    })
    .where(and(at(c), or(isNull(lists.mutedUntil), lte(lists.mutedUntil, now))))
    .returning({ id: lists.connectionId });
  return asked.length > 0;
}
