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
/** The soonest a server's word that its tools changed, or a refused call, brings another listing. */
const LISTINGS_APART_MS = 60_000;
/** A server that fails this long after it last answered is taken as down: its tools are hidden. */
export const STALE_MAX_MS = 10 * 60_000;

type Connection = Pick<ConnectorConnection, "id" | "orgId" | "updatedAt">;

const { listing: _listing, orgId: _orgId, ...TIMES } = getTableColumns(lists);
export type StoredList = Omit<typeof lists.$inferSelect, "listing" | "orgId">;
type Row = typeof lists.$inferInsert;
type Changes = { [K in keyof Row]?: Row[K] | SQL };

const after = (ms: number) => new Date(Date.now() + ms);
const stamp = (at: Date) => sql`${at.toISOString()}::timestamptz`;

/** The row of this very version of a connection. */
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

/** The listing itself, with the print of that very text; null while there is none. */
export async function storedListing(
  db: Database,
  c: Connection,
): Promise<{ listing: ServerListing; print: string } | null> {
  const [row] = await db.select({ listing: lists.listing, print: lists.print }).from(lists).where(at(c));
  return row?.listing && row.print ? { listing: JSON.parse(row.listing) as ServerListing, print: row.print } : null;
}

/**
 * The row of a connection with none, or with another version's, before its server is asked: the turns are numbered from
 * its very first list. They go on over a change of version, and one that isn't the connection's any more starts none.
 */
export async function startList(db: Database, c: Connection): Promise<void> {
  const now = after(0);
  const none = { version: c.updatedAt, askedAt: now, seenAt: now, checkAt: now, listAt: now };
  await db
    .insert(lists)
    .values({ connectionId: c.id, orgId: c.orgId, ...none })
    .onConflictDoUpdate({
      target: lists.connectionId,
      set: { ...none, listing: null, print: null, heard: false, mutedUntil: null, failing: false, down: false },
      setWhere: and(ne(lists.version, c.updatedAt), sql`exists (select 1 from ${connections} where ${current(c)})`),
    });
}

/**
 * The row with this process's turn in it when it is the one to ask the server now: one is, however many look at once,
 * and with no listing to share every one of them. `whole`: the server's whole list is due, not only a greeting.
 */
export async function takeTurn(db: Database, c: Connection): Promise<(StoredList & { whole: boolean }) | undefined> {
  const now = after(0);
  const whole = sql`${lists.print} is null or ${lists.down} or ${lists.listAt} <= ${stamp(now)}`;
  const [taken] = await db
    .update(lists)
    .set({
      checkAt: after(TURN_MS),
      turn: sql`${lists.turn} + 1`,
      askedAt: sql`case when ${whole} then ${stamp(now)} else ${lists.askedAt} end`,
    })
    .where(and(at(c), or(lte(lists.checkAt, now), isNull(lists.print))))
    .returning(TIMES);
  return taken && { ...taken, whole: taken.askedAt.getTime() === now.getTime() };
}

/**
 * Whether what `turn` just read is still news: the connection is as it was, and no later turn was answered. With no
 * listing to share, each process goes by its own.
 */
export async function stillNews(db: Database, c: Connection, turn: number): Promise<boolean> {
  const rows = await db
    .select({ id: lists.connectionId })
    .from(connections)
    .innerJoin(lists, at(c))
    .where(and(current(c), or(lt(lists.answeredTurn, turn), isNull(lists.print))));
  return rows.length > 0;
}

/**
 * Keeps what the server just answered to `before`'s turn; false when a later turn's answer is kept already. `text`:
 * null when it holds what we sign in with. `from`: the print of the listing a greeting began with; undefined for a
 * whole list. `settled`: its tools have their levels; else it is listed again in a minute.
 */
export async function keepListing(
  db: Database,
  c: Connection,
  got: { text: string | null; print: string | null; serves: boolean; settled: boolean },
  before: StoredList,
  from: string | undefined,
): Promise<boolean> {
  const { turn } = before;
  const now = after(0);
  const words = { listing: got.text, print: got.print };
  const write = async (set: Changes, only?: SQL) => {
    const kept = await db
      .update(lists)
      .set({ seenAt: now, answeredTurn: turn, failing: false, down: false, ...set })
      .where(and(unanswered(c, turn), only))
      .returning({ id: lists.connectionId });
    return kept.length > 0;
  };
  // Whom a key serves decides what an agent may be given: asked as often as a process looks.
  const greetAt = after(got.serves ? RETRY_MS : GREET_EVERY_MS);
  if (from !== undefined) {
    // A whole listing that is due sooner isn't put off by a greeting, nor one made meanwhile undone.
    const checkAt = ifLast(turn, sql`least(${stamp(greetAt)}, ${lists.listAt})`, sql`${lists.checkAt}`);
    return write({ ...(got.print === from ? {} : words), checkAt }, eq(lists.print, from));
  }
  const soon = after(LISTINGS_APART_MS);
  const listAt = after(LIST_TTL_MS * (1 + Math.random() / 5));
  const times = {
    // The server's word came while this list was on the way: it may be from before, so another one is due in a minute.
    checkAt: ifLast(turn, stamp(got.settled ? greetAt : soon), sql`greatest(${lists.checkAt}, ${stamp(soon)})`),
    listAt: ifLast(turn, stamp(got.settled ? listAt : soon), sql`greatest(${lists.listAt}, ${stamp(soon)})`),
    heard: got.settled ? sql`${lists.heard} and ${lists.turn} <> ${turn}` : sql`${lists.heard}`,
  };
  // Some servers say their tools changed in every session: once that word brought the same list, only the time counts.
  const muted = before.heard && got.settled && got.print === before.print ? { mutedUntil: after(LIST_TTL_MS) } : {};
  // The text goes to the database only when the row holds another one now, whatever it held when this turn began.
  if (got.print && (await write({ ...times, ...muted }, eq(lists.print, got.print)))) return true;
  return write({ ...times, ...words, mutedUntil: null });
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

/**
 * The server's tools changed: its whole list is due now, not at its time, and a minute after the last time it was asked
 * for at the soonest. `refused`: a call was; else the server only said so, which doesn't count for a while after that
 * word brought the same list (`mutedUntil`). False when it doesn't count, or with no listing to share yet.
 */
export async function askAgain(db: Database, c: Connection, refused: boolean): Promise<boolean> {
  const now = after(0);
  const due = sql`greatest(${stamp(now)}, ${lists.askedAt} + ${`${LISTINGS_APART_MS} milliseconds`}::interval)`;
  const [asked] = await db
    .update(lists)
    .set({
      listAt: sql`least(${lists.listAt}, ${due})`,
      checkAt: sql`least(${lists.checkAt}, ${due})`,
      turn: sql`${lists.turn} + 1`,
      ...(refused ? {} : { heard: true }),
    })
    .where(and(at(c), refused ? undefined : or(isNull(lists.mutedUntil), lte(lists.mutedUntil, now))))
    .returning({ print: lists.print });
  return Boolean(asked?.print);
}
