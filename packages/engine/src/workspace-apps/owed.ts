/**
 * What a computer still has to let go of for apps: their browser profiles (ADR 0411 §7) and the folders agents had of their
 * source (ADR 0412 §2). Each is a row until its computer said that it did. One that is off is asked once it is back.
 */
import { and, type Database, eq, inArray, isNull, lt, notInArray, or, type SQL, schema, sql } from "@agenteschat/db";
import { type MachineCaller, MachineRequestError } from "../machine-hub";
import { MachineDroppedError, MachineOfflineError, machineOnline } from "../machines";

const { machines, workspaceAppBrowserRemovals, workspaceAppFolders } = schema;

export interface OwedDeps {
  db: Database;
  machines: Pick<MachineCaller, "call">;
  log?: { warn(message: string, fields?: Record<string, unknown>): void };
}
type OwedTable = typeof workspaceAppBrowserRemovals | typeof workspaceAppFolders;
type Row<T extends OwedTable> = T["$inferSelect"];
interface OwedOf<T extends OwedTable> {
  table: T;
  /** Those of its rows that are owed. */
  isOwed?: SQL;
  /** Asks the computer. It answers once it let go. */
  call(row: Row<T>, options: { timeoutMs?: number }): Promise<unknown>;
  /** It did. */
  done(row: Row<T>): Promise<unknown>;
  /** What is said in the log of one that couldn't. */
  stays: string;
  /** The oldest runner that knows how. An older one is asked once it is updated, or `none`: it has nothing of it. */
  since: number | "none";
}

/** A computer that was asked and said nothing is asked again after this. */
const AGAIN_AFTER_MS = 2 * 60_000;
const AT_ONCE = 50;
/** How often it is looked whether what another server asked for came to its end. */
const LOOK_MS = 250;

export function createOwed<T extends OwedTable>(
  { db, log }: OwedDeps,
  { table, isOwed, call, done, stays, since }: OwedOf<T>,
) {
  // One table or the other: they are alike in all that is read here.
  const owed = table as typeof workspaceAppFolders;
  const isFree = or(isNull(owed.askedAt), lt(owed.askedAt, sql`now() - ${AGAIN_AFTER_MS} * interval '1 ms'`));

  /** Asks for one. Null: another server just did, and said twice the second could take what the app kept since. */
  async function ask(row: Row<T>, timeoutMs?: number): Promise<boolean | null> {
    const { id, machineId, appId: app } = row;
    const [mine] = (await db
      .update(owed)
      .set({ askedAt: sql`now()` })
      .where(and(eq(owed.id, id), isFree, isOwed))
      .returning()) as Row<T>[];
    if (!mine) return null;
    try {
      await call(mine, { timeoutMs });
    } catch (error) {
      const isOlder = error instanceof MachineRequestError && ["bad_request", "unsupported"].includes(error.code);
      if (error instanceof MachineOfflineError && !(error instanceof MachineDroppedError)) {
        await db.update(owed).set({ askedAt: null }).where(eq(owed.id, id));
        return false;
      }
      if (!isOlder || since !== "none") {
        log?.warn(stays, { app, machineId, error: String(error) });
        return false;
      }
    }
    await done(mine);
    return true;
  }

  /** What is left for the computers that are there now, a workspace's alone where one is given. */
  async function due(orgId?: string, but: string[] = []): Promise<Row<T>[]> {
    const its = and(isOwed, orgId ? eq(owed.orgId, orgId) : undefined);
    const owing = await db.selectDistinct({ machineId: owed.machineId }).from(owed).where(its);
    if (owing.length === 0) return [];
    const ids = owing.map(({ machineId }) => machineId);
    const all = await db.select().from(machines).where(inArray(machines.id, ids));
    const of = (some: typeof all) => some.map(({ id }) => id);
    const gone = all.filter(({ deletedAt }) => deletedAt);
    const there = all.filter((one) => machineOnline(one) && (since === "none" || one.protocol >= since));
    if (gone.length > 0) await db.delete(owed).where(and(isOwed, inArray(owed.machineId, of(gone))));
    if (there.length === 0) return [];
    return db
      .select()
      .from(owed)
      .where(and(its, inArray(owed.machineId, of(there)), but.length > 0 ? notInArray(owed.id, but) : undefined))
      .orderBy(owed.id)
      .limit(AT_ONCE) as Promise<Row<T>[]>;
  }

  return {
    ask,
    /** The workers' tick. */
    async work(): Promise<void> {
      await Promise.all((await due()).map((row) => ask(row)));
    },
    /**
     * Before a workspace's computers are let go: its computers that are there are asked for all they owe, each thing once,
     * and nobody waits past `withinMs`. What is left then says so in the log alone, for the caller goes on.
     */
    async workOff(orgId: string, withinMs: number): Promise<void> {
      const until = Date.now() + withinMs;
      const failed: string[] = [];
      for (let left = withinMs; left > 0; left = until - Date.now()) {
        const rows = await due(orgId, failed);
        if (rows.length === 0) return;
        const said = await Promise.all(rows.map(async (row) => ({ id: row.id, isDone: await ask(row, left) })));
        failed.push(...said.flatMap(({ id, isDone }) => (isDone === false ? [id] : [])));
        if (said.every(({ isDone }) => isDone === null)) await Bun.sleep(LOOK_MS);
      }
    },
  };
}
