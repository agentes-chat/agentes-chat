/**
 * What the platform wrote in an agent's folder of an app (ADR 0412 §2), by the hashes it wrote: once the app is deleted, its
 * computer takes away the files that still are so (ADR 0414 §6). A file that somebody changed since, or made, is on no
 * record, a submitted one too: it is an agent's or a person's own work, and stays.
 */
import { APP_FOLDER_LET_GO_PROTOCOL } from "@agenteschat/adapters";
import { and, type Database, eq, isNotNull, isNull, lt, schema, sql, type Transaction } from "@agenteschat/db";
import { MachineRequestError } from "../machine-hub";
import { noSuchApp } from "./builds";
import { createOwed, type OwedDeps } from "./owed";

const { agents, workspaceApps, workspaceAppFolders: folders } = schema;

export interface FolderOf {
  orgId: string;
  agentId: string;
  machineId: string;
}
interface App {
  id: string;
  orgId: string;
  handle: string;
}
type Written = Record<string, string[]>;

/** The last of the app's id, for its start is the minute it was made in: apps made together share it. */
export const folderName = ({ id, handle }: Pick<App, "id" | "handle">) =>
  `${handle}-${id.replaceAll("-", "").slice(-8)}`;

const rowOf = ({ id }: Pick<App, "id">, { orgId, agentId, machineId }: FolderOf) =>
  and(eq(folders.orgId, orgId), eq(folders.appId, id), eq(folders.agentId, agentId), eq(folders.machineId, machineId));

/**
 * Before the first file is written: what is there by an earlier write and still so (`stands`), and what comes now. Refused
 * once the app is deleted, for nobody would take it away again.
 */
export function willWrite(
  db: Database,
  app: App,
  where: FolderOf,
  { stands, writes }: { stands: (path: string) => string | null | undefined; writes: readonly [string, string][] },
): Promise<Written> {
  return db.transaction(async (tx) => {
    const isThere = and(
      eq(workspaceApps.id, app.id),
      eq(workspaceApps.orgId, app.orgId),
      isNull(workspaceApps.deletedAt),
    );
    const [there] = await tx.select({ id: workspaceApps.id }).from(workspaceApps).where(isThere).for("share");
    if (!there) throw noSuchApp();
    const [known] = await tx.select({ files: folders.files }).from(folders).where(rowOf(app, where)).for("update");
    const files: Written = {};
    for (const [path, was] of Object.entries(known?.files ?? {})) {
      const now = stands(path);
      if (now && was.includes(now)) files[path] = [now];
    }
    for (const [path, sha256] of writes) files[path] = [...new Set([...(files[path] ?? []), sha256])];
    const its = { files, handle: app.handle };
    await tx
      .insert(folders)
      .values({ ...where, appId: app.id, ...its })
      .onConflictDoUpdate({ target: [folders.appId, folders.agentId, folders.machineId], set: its });
    return files;
  });
}

/** After the last one: what is there by us now. Where the app was deleted meanwhile, its computer is asked once more. */
export async function wrote(db: Database, app: App, where: FolderOf, files: Written): Promise<void> {
  const isOwed = sql`${folders.owedAt} is not null`;
  await db
    .update(folders)
    .set({
      files,
      askedAt: sql`case when ${isOwed} then null else ${folders.askedAt} end`,
      doneAt: sql`case when ${isOwed} then null else ${folders.doneAt} end`,
    })
    .where(rowOf(app, where));
}

/** The app is deleted: every computer has to let go of what is there of it. */
export async function oweFolders(tx: Transaction, { id, orgId, handle }: App): Promise<void> {
  await tx
    .update(folders)
    .set({ owedAt: sql`now()`, handle })
    .where(and(eq(folders.orgId, orgId), eq(folders.appId, id)));
}

/** The name that an app which is gone had, where this agent has or had a folder of it here. Null: it knows of none. */
export async function deletedFolder(
  db: Database,
  { orgId, agentId, machineId, handle }: FolderOf & { handle: string },
): Promise<{ suffix: string } | null> {
  const [row] = await db
    .select({ id: folders.appId, handle: folders.handle })
    .from(folders)
    .where(
      and(
        ...[eq(folders.orgId, orgId), eq(folders.agentId, agentId), eq(folders.machineId, machineId)],
        ...[eq(folders.handle, handle), isNotNull(folders.owedAt)],
      ),
    )
    .limit(1);
  return row ? { suffix: folderName(row).slice(row.handle.length) } : null;
}

/** What the computer itself refuses to look into: nothing of ours is to be found there, however often it is asked. */
const REFUSED = ["bad_request", "outside_workspace"];

export function createFolderRemovals(deps: OwedDeps) {
  const { db, machines: hub } = deps;
  return createOwed(deps, {
    table: folders,
    isOwed: and(isNotNull(folders.owedAt), isNull(folders.doneAt)),
    async call({ machineId, agentId, appId, handle, files }, options) {
      const [agent] = await db
        .select({ handle: agents.handle, deletedAt: agents.deletedAt })
        .from(agents)
        .where(eq(agents.id, agentId));
      // Its other files are there still, and are nobody's to look at: asked as it, a computer would make its user again.
      if (!agent || agent.deletedAt) return;
      await hub
        .call(
          machineId,
          {
            ...{ op: "app.folder", action: "let_go", folder: folderName({ id: appId, handle }) },
            agent: { id: agentId, handle: agent.handle },
            files: Object.entries(files).map(([path, was]) => ({ path, was })),
          },
          options,
        )
        .catch((error: unknown) => {
          if (!(error instanceof MachineRequestError && REFUSED.includes(error.code))) throw error;
        });
    },
    // Written to again meanwhile (`wrote`), it is asked once more.
    done: ({ id }) =>
      db
        .update(folders)
        .set({ doneAt: sql`now()`, files: {} })
        .where(and(eq(folders.id, id), isNotNull(folders.askedAt))),
    since: APP_FOLDER_LET_GO_PROTOCOL,
    stays: "an app's files are in an agent's folder still",
  });
}

/** How long an agent hears that an app it had a folder of was deleted. */
const TOLD_FOR_DAYS = 90;
export const pruneAppFolders = (db: Database) =>
  db.delete(folders).where(lt(folders.doneAt, sql`now() - ${TOLD_FOR_DAYS} * interval '1 day'`));
