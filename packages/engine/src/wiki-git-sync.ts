import { createHash } from "node:crypto";
import { holdEvents } from "@agenteschat/adapters";
import { and, type Database, eq, isNotNull, isNull, lte, not, or, schema, sql } from "@agenteschat/db";
import type { ConnectorDeps } from "./connectors/connections";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { githubToken, hostConnectionToken } from "./git/branches";
import { basic, type GitHostId, gitHostOf } from "./git/hosts";
import { can, requireChangePermission, requirePermission } from "./organizations";
import { deleteWikiPage, updateWikiPage, type WikiDeps } from "./wiki";
import {
  failingSince,
  listRuns,
  recordFailure,
  recordRun,
  type WikiGitRunFile,
  withMembers,
} from "./wiki-git-activity";
import { readWikiGitNote } from "./wiki-git-format";
import { wikiBranch, wikiDirectory, wikiRepositoryPath } from "./wiki-git-paths";
import { eligible, FORGOTTEN, planWikiGit, syncedLinks } from "./wiki-git-plan";
import { checkOutgoing, clearedConflict, fileOf, reconcileWiki, recordPublished } from "./wiki-git-reconcile";
import {
  branchMissing,
  checkNote,
  type GitRemote,
  type GitSnapshot,
  type WithGitRepository,
  wikiGitRemote,
  withWikiGitRepository,
} from "./wiki-git-repository";
import { wikiPageVisibleSql } from "./wiki-links";

export { wikiGitPathOf } from "./wiki-git-paths";

const { connectorConnections, organizations, wikiGitSyncs, wikiGitSyncFiles: files, wikiPages: pages } = schema;
type Sync = typeof wikiGitSyncs.$inferSelect;
const clock = (deps: WikiGitSyncDeps) => deps.now?.() ?? new Date();
const missing = () => new NotFoundError("Git sync is not configured", "wiki.git_sync_missing");
const conflictMissing = () => new NotFoundError("Conflict not found", "wiki.git_conflict_missing");

async function requireManager(db: Database, userId: string, orgId: string, write = true) {
  const membership = await (write ? requireChangePermission : requirePermission)(db, userId, orgId, "edit_wiki");
  if (!can(membership, "manage_connectors")) throw new ForbiddenError();
  // A reset may be waiting on its job while a run fetches or prepares a push. Check the current mark at each write.
  if (write) {
    const [org] = await db
      .select({ resetting: organizations.resetRequestedAt })
      .from(organizations)
      .where(eq(organizations.id, orgId));
    if (org?.resetting) {
      throw new ConflictError("The workspace is being reset", "org.resetting", { name: membership.orgName });
    }
  }
}

function assertIdle(sync: Sync, now: Date) {
  if (sync.syncingUntil && sync.syncingUntil > now) {
    throw new ConflictError("A Git sync is already running", "wiki.git_sync_running");
  }
}

export interface WikiGitSyncDeps {
  db: Database;
  connectors: ConnectorDeps;
  wiki: WikiDeps;
  /** GitHub App tokens are scoped to the repository and are preferred when present. */
  github?: {
    app: () => import("./git/github-app").GitHubAppConfig | null;
    http: import("./git/github-app").GitHubHttp;
  };
  now?: () => Date;
  withRepository?: WithGitRepository;
  remote?: GitRemote;
}

async function readConfiguration(deps: WikiGitSyncDeps, orgId: string) {
  const { db } = deps;
  const [sync] = await db.select().from(wikiGitSyncs).where(eq(wikiGitSyncs.orgId, orgId)).limit(1);
  if (!sync) return null;
  const scope = and(eq(files.syncId, sync.id), eq(files.orgId, orgId), eq(files.pageId, pages.id));
  const [connection] = await db
    .select({ serverUrl: connectorConnections.serverUrl })
    .from(connectorConnections)
    .where(eq(connectorConnections.id, sync.connectionId));
  const conflicts = await db
    .select({
      id: files.id,
      path: files.filePath,
      pageId: pages.id,
      title: pages.title,
      kind: files.conflictKind,
      at: files.conflictAt,
      gitBy: files.conflictBy,
      wikiBy: { type: pages.updatedByType, id: pages.updatedById, at: pages.updatedAt },
    })
    .from(files)
    .innerJoin(pages, scope)
    .where(and(eligible(orgId), isNotNull(files.conflictAt)))
    .orderBy(files.conflictAt, files.filePath);
  const pending = await db
    .select({ id: pages.id, title: pages.title, folder: pages.folder, total: sql<number>`count(*) over()::integer` })
    .from(pages)
    .leftJoin(files, scope)
    .where(
      and(
        eligible(orgId),
        isNull(files.conflictAt),
        or(
          isNull(files.id),
          eq(files.conflictKind, "restore"),
          // Matched before versions were kept: only the texts can tell.
          sql`case when ${files.pageVersion} is null then ${pages.body} <> ${files.commonBody}
            else ${pages.version} <> ${files.pageVersion} end`,
        ),
      ),
    )
    .orderBy(pages.folder, pages.title, pages.id)
    .limit(10);
  const host = gitHostOf(sync.host);
  return {
    id: sync.id,
    connectionId: sync.connectionId,
    host: sync.host as GitHostId,
    repoPath: sync.repoPath,
    /** Its page on the host. A server known only by its Git address has none. */
    url:
      host && host.id !== "git" && connection ? `${host.at(connection.serverUrl, fetch).git}/${sync.repoPath}` : null,
    branch: sync.branch,
    directory: sync.directory,
    enabled: sync.enabled,
    intervalMinutes: sync.intervalMinutes,
    lastSyncedAt: sync.lastSyncedAt?.toISOString() ?? null,
    lastCommit: sync.lastCommit,
    lastError: sync.lastError,
    failingSince: sync.lastError ? await failingSince(db, sync.id) : null,
    nextSyncAt: sync.enabled ? nextRunOf(sync).toISOString() : null,
    running: !!sync.syncingUntil && sync.syncingUntil > clock(deps),
    pendingCount: pending[0]?.total ?? 0,
    pending: pending.map(({ id, title, folder }) => ({ id, title, folder })),
    conflicts: conflicts.flatMap((row) =>
      row.at
        ? [
            {
              ...row,
              at: row.at.toISOString(),
              kind: row.kind ?? "content",
              wikiBy: { ...row.wikiBy, at: row.wikiBy.at.toISOString() },
            },
          ]
        : [],
    ),
  };
}
export type WikiGitSyncView = NonNullable<Awaited<ReturnType<typeof readConfiguration>>>;

export async function getWikiGitSync(deps: WikiGitSyncDeps, userId: string, orgId: string) {
  await requireManager(deps.db, userId, orgId, false);
  return readConfiguration(deps, orgId);
}

type Target = Pick<Sync, "orgId" | "connectionId" | "host" | "repoPath">;

/** A repository someone is choosing: the team's own active account, and a path its host understands. */
async function chosenRepository(
  db: Database,
  orgId: string,
  input: { connectionId: string; repoPath: string },
): Promise<Target> {
  const [connection] = await db
    .select()
    .from(connectorConnections)
    .where(
      and(
        eq(connectorConnections.id, input.connectionId),
        eq(connectorConnections.orgId, orgId),
        isNull(connectorConnections.revokedAt),
        isNull(connectorConnections.ownerUserId),
      ),
    )
    .limit(1);
  const host = connection && gitHostOf(connection.connector);
  if (!connection || !host || connection.status !== "active") {
    throw new ValidationError("Choose an active team Git connection", "wiki.git_connection_unavailable");
  }
  const repoPath = wikiRepositoryPath(host.id, input.repoPath);
  return { orgId, connectionId: connection.id, host: host.id, repoPath };
}

/** The branches of a repository about to be connected, so its branch is picked and never guessed. */
export async function listWikiGitBranches(
  deps: WikiGitSyncDeps,
  userId: string,
  orgId: string,
  input: { connectionId: string; repoPath: string },
) {
  await requireManager(deps.db, userId, orgId, false);
  const at = await address(deps, await chosenRepository(deps.db, orgId, input), "read");
  return (deps.remote ?? wikiGitRemote).branches(at);
}

/** The folders of one of its branches, each with how many Markdown files a sync would read there. */
export async function listWikiGitFolders(
  deps: WikiGitSyncDeps,
  userId: string,
  orgId: string,
  input: { connectionId: string; repoPath: string; branch: string },
) {
  await requireManager(deps.db, userId, orgId, false);
  const branch = wikiBranch(input.branch);
  const at = await address(deps, await chosenRepository(deps.db, orgId, input), "read");
  return { folders: await (deps.remote ?? wikiGitRemote).folders(at, branch) };
}

/**
 * Before a destination is kept: its branch has to be there. One that isn't is made only when the person said so, from
 * the branch the repository opens on. An empty repository gets its branch from the first sync.
 */
async function settleBranch(deps: WikiGitSyncDeps, target: Target, branch: string, create = false) {
  const remote = deps.remote ?? wikiGitRemote;
  const at = await address(deps, target, "write");
  const { defaultBranch, branches } = await remote.branches(at);
  if (!defaultBranch || branches.includes(branch)) return;
  if (!create) throw branchMissing();
  await remote.createBranch(at, branch, defaultBranch);
}

const PREVIEWED = 50;
const someOf = (all: { path: string; title: string }[]) => ({ count: all.length, some: all.slice(0, PREVIEWED) });

/**
 * What connecting to a repository, or moving to another branch or folder of it, would do: what a sync would send, bring
 * and leave for a person to choose, and the pages that stay here. Nothing is written on either side.
 */
export async function previewWikiGitSync(
  deps: WikiGitSyncDeps,
  userId: string,
  orgId: string,
  input: { connectionId: string; repoPath: string; branch: string; createBranch?: boolean; directory?: string },
) {
  const { db } = deps;
  await requireManager(db, userId, orgId, false);
  const branch = wikiBranch(input.branch);
  const directory = wikiDirectory(input.directory);
  const target = await chosenRepository(db, orgId, input);
  const at = await address(deps, target, "read");
  const { defaultBranch, branches } = await (deps.remote ?? wikiGitRemote).branches(at);
  const missing = !!defaultBranch && !branches.includes(branch);
  if (missing && !input.createBranch) throw branchMissing();
  const [current] = await db.select().from(wikiGitSyncs).where(eq(wikiGitSyncs.orgId, orgId));
  const same = current?.connectionId === target.connectionId && current.repoPath === target.repoPath ? current : null;
  const elsewhere = same?.branch !== branch || same.directory !== directory;
  const read = (repo: Pick<GitSnapshot, "files">) =>
    planWikiGit(db, { orgId, directory, id: same?.id }, repo, elsewhere);
  // A new branch starts as the default one is now.
  const plan = defaultBranch
    ? await (deps.withRepository ?? withWikiGitRepository)(
        { ...at, branch: missing ? defaultBranch : branch, directory },
        read,
      )
    : await read({ files: new Map() });
  const kept = await db
    .select({ title: pages.title, folder: pages.folder })
    .from(pages)
    .where(and(eq(pages.orgId, orgId), isNull(pages.deletedAt), not(eligible(orgId)), wikiPageVisibleSql(userId)))
    .orderBy(pages.folder, pages.title);
  const byPage = (items: { page: { id: string; title: string }; path: string }[]) => [
    ...new Map(items.map(({ page, path }) => [page.id, { path, title: page.title }])).values(),
  ];
  return {
    sent: someOf(byPage(plan.outgoing)),
    received: someOf([
      ...plan.imports.map(({ path, title }) => ({ path, title })),
      ...byPage([...plan.renames, ...plan.edits]),
    ]),
    differ: someOf(byPage(plan.conflicts)),
    kept: someOf(kept.map(({ title, folder }) => ({ title, path: folder }))),
  };
}
export type WikiGitPreview = Awaited<ReturnType<typeof previewWikiGitSync>>;

export async function configureWikiGitSync(
  deps: WikiGitSyncDeps,
  userId: string,
  orgId: string,
  input: {
    connectionId: string;
    repoPath: string;
    branch: string;
    /** Make the branch when the repository doesn't have it. */
    createBranch?: boolean;
    directory?: string;
    enabled?: boolean;
    intervalMinutes?: number;
  },
) {
  await requireManager(deps.db, userId, orgId);
  const branch = wikiBranch(input.branch);
  const directory = wikiDirectory(input.directory);
  const intervalMinutes = input.intervalMinutes ?? 5;
  if (![1, 5, 15, 30, 60].includes(intervalMinutes))
    throw new ValidationError("Choose a supported sync interval", "wiki.git_invalid_interval");
  const target = await chosenRepository(deps.db, orgId, input);
  const [current] = await deps.db
    .select({ branch: wikiGitSyncs.branch, connectionId: wikiGitSyncs.connectionId, repoPath: wikiGitSyncs.repoPath })
    .from(wikiGitSyncs)
    .where(eq(wikiGitSyncs.orgId, orgId));
  const sameRepository = (sync: Pick<Sync, "connectionId" | "repoPath">) =>
    sync.connectionId === target.connectionId && sync.repoPath === target.repoPath;
  if (!current || (sameRepository(current) && current.branch !== branch))
    await settleBranch(deps, target, branch, input.createBranch);
  const now = deps.now?.() ?? new Date();
  const saved = await deps.db.transaction(async (tx) => {
    // Asking the repository takes a while, and what allowed it may have changed.
    await requireManager(tx, userId, orgId);
    const [existing] = await tx.select().from(wikiGitSyncs).where(eq(wikiGitSyncs.orgId, orgId)).for("update");
    if (existing) {
      assertIdle(existing, now);
      if (!sameRepository(existing)) {
        throw new ConflictError(
          "Disconnect the current repository before choosing another",
          "wiki.git_sync_reconfigure",
        );
      }
      const moved = existing.branch !== branch || existing.directory !== directory;
      if (moved) {
        // Which file is each page's stays. What both sides had in common belongs to the place left behind.
        await tx
          .update(files)
          .set({ ...FORGOTTEN, updatedAt: now })
          .where(and(eq(files.orgId, orgId), eq(files.syncId, existing.id), isNotNull(files.pageId)));
      }
      const [updated] = await tx
        .update(wikiGitSyncs)
        .set({
          branch,
          directory,
          intervalMinutes,
          enabled: input.enabled,
          updatedAt: now,
          createdById: userId,
          ...(moved ? { lastError: null } : {}),
        })
        .where(and(eq(wikiGitSyncs.id, existing.id), eq(wikiGitSyncs.orgId, orgId)))
        .returning();
      return updated;
    }
    const [created] = await tx
      .insert(wikiGitSyncs)
      .values({
        ...target,
        branch,
        directory,
        intervalMinutes,
        enabled: input.enabled ?? true,
        createdById: userId,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning();
    return created;
  });
  if (!saved) throw new ConflictError("Git sync settings have changed", "wiki.git_sync_reconfigure");
  const view = await readConfiguration(deps, orgId);
  if (!view || view.id !== saved.id)
    throw new ConflictError("Git sync settings have changed", "wiki.git_sync_reconfigure");
  return view;
}

export async function removeWikiGitSync(deps: WikiGitSyncDeps, userId: string, orgId: string) {
  await requireManager(deps.db, userId, orgId);
  await deps.db.transaction(async (tx) => {
    const [sync] = await tx.select().from(wikiGitSyncs).where(eq(wikiGitSyncs.orgId, orgId)).for("update");
    if (!sync) return;
    assertIdle(sync, deps.now?.() ?? new Date());
    await tx.delete(wikiGitSyncs).where(and(eq(wikiGitSyncs.id, sync.id), eq(wikiGitSyncs.orgId, orgId)));
  });
}

export async function setWikiGitSyncEnabled(deps: WikiGitSyncDeps, userId: string, orgId: string, enabled: boolean) {
  await requireManager(deps.db, userId, orgId);
  await deps.db.transaction(async (tx) => {
    const [sync] = await tx.select().from(wikiGitSyncs).where(eq(wikiGitSyncs.orgId, orgId)).for("update");
    if (!sync) throw new NotFoundError("Git sync is not configured", "wiki.git_sync_missing");
    const now = deps.now?.() ?? new Date();
    assertIdle(sync, now);
    await tx
      .update(wikiGitSyncs)
      .set({ enabled, updatedAt: now, ...(enabled ? { createdById: userId } : {}) })
      .where(and(eq(wikiGitSyncs.id, sync.id), eq(wikiGitSyncs.orgId, orgId)));
  });
  return readConfiguration(deps, orgId);
}

const unavailable = () =>
  new ForbiddenError("Reconnect the workspace Git account to sync this repository", "wiki.git_auth_required");
async function teamConnection(db: Database, sync: Target) {
  const [connection] = await db
    .select()
    .from(connectorConnections)
    .where(
      and(
        eq(connectorConnections.id, sync.connectionId),
        eq(connectorConnections.orgId, sync.orgId),
        isNull(connectorConnections.revokedAt),
        isNull(connectorConnections.ownerUserId),
        eq(connectorConnections.status, "active"),
        eq(connectorConnections.connector, sync.host),
      ),
    )
    .limit(1);
  if (!connection) throw unavailable();
  return connection;
}

async function address(deps: WikiGitSyncDeps, target: Target, access: "read" | "write") {
  const connection = await teamConnection(deps.db, target);
  const host = gitHostOf(connection.connector);
  if (!host) throw unavailable();
  const repoPath = wikiRepositoryPath(host.id, target.repoPath);
  const at = host.at(connection.serverUrl, deps.connectors.http ?? fetch);
  const [owner, repo] = repoPath.split("/");
  const token =
    host.id === "github" && deps.github && owner && repo
      ? await githubToken(
          { connectors: deps.connectors, app: deps.github.app() },
          deps.github.http,
          { db: deps.db, orgId: target.orgId },
          connection,
          { owner, repo },
          { contents: access },
        )
      : await hostConnectionToken(deps.connectors, connection).catch(() => null);
  if (!token) throw unavailable();
  return {
    remote: host.remote(at, repoPath),
    authorization: basic(host.gitLogin(token)),
    resolveHost: deps.connectors.resolveHost,
  };
}

const destination = async (deps: WikiGitSyncDeps, sync: Sync) => ({
  ...(await address(deps, sync, "write")),
  branch: sync.branch,
  directory: sync.directory,
});

const idle = (now: Date) => or(isNull(wikiGitSyncs.syncingUntil), lte(wikiGitSyncs.syncingUntil, now));
const nextRun = sql`(case when ${wikiGitSyncs.lastError} is not null then ${wikiGitSyncs.updatedAt}
  else coalesce(${wikiGitSyncs.lastSyncedAt}, ${wikiGitSyncs.updatedAt}) end)
  + ${wikiGitSyncs.intervalMinutes} * interval '1 minute'`;
const due = (now: Date) =>
  and(eq(wikiGitSyncs.enabled, true), idle(now), sql`${nextRun} <= ${now.toISOString()}::timestamptz`);
/** `nextRun`, for one sync already read. */
const nextRunOf = ({ lastError, lastSyncedAt, updatedAt, intervalMinutes }: Sync) =>
  new Date(((lastError ? null : lastSyncedAt) ?? updatedAt).getTime() + intervalMinutes * 60_000);
const leaseLost = () => new ConflictError("Git sync settings have changed", "wiki.git_sync_reconfigure");

const byAuthor = (author: { name: string; userId?: string } | undefined): Pick<WikiGitRunFile, "by"> =>
  !author ? {} : { by: author.userId ? { type: "person", id: author.userId } : { type: "git", name: author.name } };

async function run(deps: WikiGitSyncDeps, userId: string, orgId: string, scheduledId?: string) {
  const { db } = deps;
  const now = clock(deps);
  const until = new Date(now.getTime() + 20 * 60_000);
  const [sync] = await db
    .update(wikiGitSyncs)
    .set({ syncingUntil: until })
    .where(
      and(
        eq(wikiGitSyncs.orgId, orgId),
        scheduledId ? and(eq(wikiGitSyncs.id, scheduledId), eq(wikiGitSyncs.createdById, userId), due(now)) : idle(now),
      ),
    )
    .returning();
  if (!sync) {
    if (scheduledId) return null;
    const [configured] = await db
      .select({ id: wikiGitSyncs.id })
      .from(wikiGitSyncs)
      .where(eq(wikiGitSyncs.orgId, orgId));
    if (!configured) throw missing();
    throw new ConflictError("A Git sync is already running", "wiki.git_sync_running");
  }
  // A stale worker can neither advance the bases nor release the next worker's lease.
  const lease = and(eq(wikiGitSyncs.id, sync.id), eq(wikiGitSyncs.orgId, orgId), eq(wikiGitSyncs.syncingUntil, until));
  const check = async (db: Database, lock = false) => {
    const query = db
      .select({ id: wikiGitSyncs.id })
      .from(wikiGitSyncs)
      .where(and(lease, eq(wikiGitSyncs.connectionId, sync.connectionId)));
    const [owned] = await (lock ? query.for("update") : query);
    if (!owned || until <= clock(deps)) throw leaseLost();
    await requireManager(db, userId, orgId);
    await teamConnection(db, sync);
  };
  const line = { orgId, syncId: sync.id, userId: scheduledId ? null : userId };
  try {
    await requireManager(db, userId, orgId);
    const open = deps.withRepository ?? withWikiGitRepository;
    return await open(await destination(deps, sync), async (repo) => {
      const events = holdEvents(deps.wiki.pubsub);
      const { outgoing, pulled, conflicts, found } = await db.transaction(async (tx) => {
        await check(tx, true);
        return reconcileWiki({ ...deps.wiki, db: tx, pubsub: events.pubsub }, sync, userId, repo, clock(deps));
      });
      await events.flush();
      const authors = await withMembers(
        db,
        orgId,
        await repo.authors([...pulled.values(), ...found.map(({ path }) => path)]),
      );
      const changed: WikiGitRunFile[] = [
        ...found.map((file) => ({ ...file, way: "differs" as const, ...byAuthor(authors.get(file.path)) })),
        ...[...pulled].map(([pageId, path]) => ({ way: "in" as const, path, pageId, ...byAuthor(authors.get(path)) })),
        ...outgoing.map(({ page, path }) => ({
          way: "out" as const,
          path,
          pageId: page.id,
          by: { type: page.updatedByType === "agent" ? ("agent" as const) : ("person" as const), id: page.updatedById },
        })),
      ];
      const changes = new Map(outgoing.map(({ path, text }) => [path, text]));
      const lastCommit = await repo.publish(changes, async () => {
        await check(db);
        await checkOutgoing(db, orgId, outgoing);
      });
      await db.transaction(async (tx) => {
        await check(tx, true);
        const at = clock(deps);
        await recordPublished(tx, sync, repo, outgoing, at);
        for (const { path } of found) {
          const conflictBy = authors.get(path);
          if (conflictBy) await tx.update(files).set({ conflictBy }).where(fileOf(sync, path));
        }
        await recordRun(tx, {
          ...line,
          at,
          pulled: pulled.size,
          pushed: changes.size,
          commit: changes.size ? lastCommit : null,
          files: changed,
        });
        await tx
          .update(wikiGitSyncs)
          .set({ lastSyncedAt: at, lastCommit, lastError: null, updatedAt: at, syncingUntil: null })
          .where(lease);
      });
      return { pulled: pulled.size, pushed: changes.size, conflicts, lastCommit };
    });
  } catch (error) {
    const code =
      error instanceof ForbiddenError ||
      error instanceof ValidationError ||
      error instanceof ConflictError ||
      error instanceof NotFoundError
        ? error.code
        : "wiki.git_sync_failed";
    const at = clock(deps);
    await db.transaction(async (tx) => {
      const [mine] = await tx
        .update(wikiGitSyncs)
        .set({ lastError: code, updatedAt: at, syncingUntil: null })
        .where(lease)
        .returning({ id: wikiGitSyncs.id });
      if (mine) await recordFailure(tx, { ...line, at, error: code });
    });
    throw error;
  }
}

export async function syncWikiGitRepository(deps: WikiGitSyncDeps, userId: string, orgId: string) {
  await requireManager(deps.db, userId, orgId);
  const result = await run(deps, userId, orgId);
  if (!result) throw missing();
  return result;
}

export async function runDueWikiGitSyncs(deps: WikiGitSyncDeps, limit = 20) {
  const rows = await deps.db
    .select({ id: wikiGitSyncs.id, createdById: wikiGitSyncs.createdById, orgId: wikiGitSyncs.orgId })
    .from(wikiGitSyncs)
    .innerJoin(organizations, eq(organizations.id, wikiGitSyncs.orgId))
    .where(and(isNull(organizations.resetRequestedAt), due(clock(deps))))
    .orderBy(nextRun, wikiGitSyncs.id)
    .limit(limit);
  let synced = 0;
  for (const config of rows) {
    try {
      if (await run(deps, config.createdById, config.orgId, config.id)) synced++;
    } catch {
      // The run stores a stable error code. Count failed attempts toward the batch limit too.
    }
  }
  return synced;
}

/** What the sync did, newest first, and only the failures when asked. */
export async function listWikiGitRuns(
  deps: WikiGitSyncDeps,
  userId: string,
  orgId: string,
  options: { failed?: boolean; cursor?: string } = {},
) {
  await requireManager(deps.db, userId, orgId, false);
  const [sync] = await deps.db
    .select({ id: wikiGitSyncs.id, orgId: wikiGitSyncs.orgId })
    .from(wikiGitSyncs)
    .where(eq(wikiGitSyncs.orgId, orgId));
  return sync ? listRuns(deps.db, userId, sync, options) : { runs: [], nextCursor: null };
}

async function loadConflict(db: Database, orgId: string, fileId: string, lock = false) {
  const query = db
    .select({
      file: files,
      title: pages.title,
      body: pages.body,
      version: pages.version,
      by: { type: pages.updatedByType, id: pages.updatedById, at: pages.updatedAt },
      directory: wikiGitSyncs.directory,
    })
    .from(files)
    .innerJoin(pages, and(eq(files.pageId, pages.id), eligible(orgId)))
    .innerJoin(wikiGitSyncs, eq(wikiGitSyncs.id, files.syncId))
    .where(and(eq(files.orgId, orgId), eq(files.id, fileId), isNotNull(files.conflictAt)));
  const [row] = await (lock ? query.for("update", { of: [files, pages] }) : query);
  if (!row?.file.conflictAt || !row.file.pageId) throw conflictMissing();
  const { file, body, version } = row;
  const links = await syncedLinks(db, { id: file.syncId, orgId, directory: row.directory });
  const git = readWikiGitNote(file.conflictRemote ?? "");
  // Both versions as the wiki writes them: a file's header and its links by path are no difference to choose between.
  const inWiki = (text: string, source: string) =>
    links.write(links.read(text, file.filePath, "file"), file.filePath, "wiki", source);
  const page = file.pageVersion === null && git.header ? readWikiGitNote(body).body : body;
  const revision = createHash("sha256")
    .update(JSON.stringify([file.id, file.conflictAt, file.conflictKind, file.conflictRemote, version]))
    .digest("hex");
  return {
    id: file.id,
    pageId: row.file.pageId,
    path: file.filePath,
    kind: file.conflictKind ?? "content",
    at: row.file.conflictAt.toISOString(),
    revision,
    title: row.title,
    wikiBody: page,
    wikiBy: { ...row.by, at: row.by.at.toISOString() },
    gitBody: inWiki(git.body, page),
    gitBy: file.conflictBy,
    baseBody: file.conflictBase === null ? null : inWiki(readWikiGitNote(file.conflictBase).body, page),
    version,
    syncId: file.syncId,
    remote: file.conflictRemote ?? "",
    pageVersion: file.pageVersion,
  };
}

/** The settings response contains paths only. Only the person reviewing one file needs its full text. */
export async function getWikiGitConflict(deps: WikiGitSyncDeps, userId: string, orgId: string, fileId: string) {
  await requireManager(deps.db, userId, orgId, false);
  const {
    syncId: _,
    version: __,
    remote: ___,
    pageVersion: ____,
    ...detail
  } = await loadConflict(deps.db, orgId, fileId);
  return detail;
}

export async function resolveWikiGitConflict(
  deps: WikiGitSyncDeps,
  userId: string,
  orgId: string,
  fileId: string,
  resolution: { choice: "wiki" | "git" | "merge"; revision: string; body?: string },
) {
  await requireManager(deps.db, userId, orgId);
  const events = holdEvents(deps.wiki.pubsub);
  await deps.db.transaction(async (tx) => {
    const [sync] = await tx.select().from(wikiGitSyncs).where(eq(wikiGitSyncs.orgId, orgId)).for("update");
    if (!sync) throw missing();
    const now = clock(deps);
    assertIdle(sync, now);
    const conflict = await loadConflict(tx, orgId, fileId, true);
    if (conflict.syncId !== sync.id) throw conflictMissing();
    if (resolution.revision !== conflict.revision) {
      throw new ConflictError("This conflict changed. Review it again.", "wiki.git_conflict_changed");
    }
    const wiki = { ...deps.wiki, db: tx, pubsub: events.pubsub };
    const actor = { type: "person" as const, userId };
    const where = fileOf(sync, conflict.path);
    if (conflict.kind === "deleted" && resolution.choice === "git") {
      await deleteWikiPage(wiki, actor, orgId, conflict.pageId);
      await tx.delete(files).where(where);
      return;
    }
    let version = conflict.pageVersion === null ? null : 0;
    if (resolution.choice !== "wiki") {
      const body = resolution.choice === "merge" ? resolution.body : conflict.gitBody;
      if (body === undefined) throw new ValidationError("Enter the combined Markdown", "wiki.git_invalid_markdown");
      checkNote(body);
      const saved = await updateWikiPage(wiki, actor, orgId, conflict.pageId, {
        baseVersion: conflict.version,
        body,
        note: "Resolved Git conflict",
      });
      version = resolution.choice === "git" ? saved.version : 0;
    }
    await tx
      .update(files)
      .set({
        ...clearedConflict,
        commonBody: conflict.remote,
        blobSha: null,
        pageVersion: version,
        conflictKind: conflict.kind === "deleted" ? "restore" : null,
        updatedAt: now,
      })
      .where(where);
  });
  await events.flush();
  return readConfiguration(deps, orgId);
}
