import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { and, type Database, eq, isNotNull, isNull, lt, or, schema } from "@agenteschat/db";
import type { ConnectorDeps } from "./connectors/connections";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { hostConnectionToken } from "./git/branches";
import { type GitHostId, gitHostOf } from "./git/hosts";
import { assertPublicHttpsUrl } from "./net-guard";
import { can, requireChangePermission, requirePermission } from "./organizations";
import { createWikiPage, deleteWikiPage, updateWikiPage, type WikiDeps } from "./wiki";
import { mergeWikiText } from "./wiki-git-merge";
import { safeWikiPath as safePath, wikiBranch, wikiDirectory, wikiRepositoryPath } from "./wiki-git-paths";

const { connectorConnections, wikiGitSyncs, wikiGitSyncFiles, wikiPages } = schema;
const MAX_NOTES = 2_000;
const MAX_NOTE_BYTES = 200_000;
const MAX_TOTAL_BYTES = 20_000_000;
type Sync = typeof wikiGitSyncs.$inferSelect;

function writablePage(page: typeof wikiPages.$inferSelect) {
  return (
    !page.deletedAt &&
    !page.locked &&
    !page.restricted &&
    !page.agentsLimited &&
    !page.editorsLimited &&
    !page.agentEditorsLimited
  );
}

async function requireManager(db: Database, userId: string, orgId: string, write = true) {
  const membership = await (write ? requireChangePermission : requirePermission)(db, userId, orgId, "edit_wiki");
  if (!can(membership, "manage_connectors")) throw new ForbiddenError();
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
}

export interface WikiGitSyncView {
  id: string;
  connectionId: string;
  host: GitHostId;
  repoPath: string;
  branch: string;
  directory: string;
  enabled: boolean;
  intervalMinutes: number;
  lastSyncedAt: string | null;
  lastCommit: string | null;
  lastError: string | null;
  conflicts: {
    id: string;
    path: string;
    pageId: string | null;
    kind: string;
    at: string;
    wikiBody: string;
    gitBody: string;
  }[];
}

function viewOf(
  sync: typeof wikiGitSyncs.$inferSelect,
  conflicts: { file: typeof wikiGitSyncFiles.$inferSelect; wikiBody: string }[],
): WikiGitSyncView {
  return {
    id: sync.id,
    connectionId: sync.connectionId,
    host: sync.host as GitHostId,
    repoPath: sync.repoPath,
    branch: sync.branch,
    directory: sync.directory,
    enabled: sync.enabled,
    intervalMinutes: sync.intervalMinutes,
    lastSyncedAt: sync.lastSyncedAt?.toISOString() ?? null,
    lastCommit: sync.lastCommit,
    lastError: sync.lastError,
    conflicts: conflicts.flatMap(({ file, wikiBody }) =>
      file.conflictAt
        ? [
            {
              id: file.id,
              path: file.filePath,
              pageId: file.pageId,
              kind: file.conflictKind ?? "content",
              at: file.conflictAt.toISOString(),
              wikiBody: wikiBody.slice(0, 2_000),
              gitBody: (file.conflictRemote ?? "").slice(0, 2_000),
            },
          ]
        : [],
    ),
  };
}

async function readConfiguration(db: Database, orgId: string) {
  const [sync] = await db.select().from(wikiGitSyncs).where(eq(wikiGitSyncs.orgId, orgId)).limit(1);
  if (!sync) return null;
  const conflicts = await db
    .select({ file: wikiGitSyncFiles, page: wikiPages })
    .from(wikiGitSyncFiles)
    .innerJoin(wikiPages, and(eq(wikiGitSyncFiles.pageId, wikiPages.id), eq(wikiPages.orgId, orgId)))
    .where(and(eq(wikiGitSyncFiles.syncId, sync.id), isNotNull(wikiGitSyncFiles.conflictAt)))
    .limit(50);
  const visible = conflicts
    .filter(({ page }) => writablePage(page))
    .map(({ file, page }) => ({ file, wikiBody: page?.body ?? "" }));
  return viewOf(sync, visible);
}

export async function getWikiGitSync(deps: WikiGitSyncDeps, userId: string, orgId: string) {
  await requireManager(deps.db, userId, orgId, false);
  return readConfiguration(deps.db, orgId);
}

export async function configureWikiGitSync(
  deps: WikiGitSyncDeps,
  userId: string,
  orgId: string,
  input: {
    connectionId: string;
    repoPath: string;
    branch: string;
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
  const [connection] = await deps.db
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
  const now = deps.now?.() ?? new Date();
  const saved = await deps.db.transaction(async (tx) => {
    const [existing] = await tx.select().from(wikiGitSyncs).where(eq(wikiGitSyncs.orgId, orgId)).for("update");
    if (existing) {
      assertIdle(existing, now);
      if (
        existing.connectionId !== connection.id ||
        existing.repoPath !== repoPath ||
        existing.branch !== branch ||
        existing.directory !== directory
      ) {
        throw new ConflictError(
          "Disconnect the current repository before choosing another",
          "wiki.git_sync_reconfigure",
        );
      }
      const [updated] = await tx
        .update(wikiGitSyncs)
        .set({ intervalMinutes, enabled: input.enabled, updatedAt: now, createdById: userId })
        .where(eq(wikiGitSyncs.id, existing.id))
        .returning();
      return updated;
    }
    const [created] = await tx
      .insert(wikiGitSyncs)
      .values({
        orgId,
        connectionId: connection.id,
        host: host.id,
        repoPath,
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
  return (await readConfiguration(deps.db, orgId)) ?? viewOf(saved, []);
}

export async function removeWikiGitSync(deps: WikiGitSyncDeps, userId: string, orgId: string) {
  await requireManager(deps.db, userId, orgId);
  await deps.db.transaction(async (tx) => {
    const [sync] = await tx.select().from(wikiGitSyncs).where(eq(wikiGitSyncs.orgId, orgId)).for("update");
    if (!sync) return;
    assertIdle(sync, deps.now?.() ?? new Date());
    await tx.delete(wikiGitSyncs).where(eq(wikiGitSyncs.id, sync.id));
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
      .where(eq(wikiGitSyncs.id, sync.id));
  });
  return readConfiguration(deps.db, orgId);
}

async function runGit(cwd: string, args: string[], env: Record<string, string>, maxMs = 90_000) {
  const child = Bun.spawn(["git", ...args], {
    cwd,
    env: {
      ...process.env,
      ...env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
      GIT_LFS_SKIP_SMUDGE: "1",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => child.kill(), maxMs);
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (stdout.length + stderr.length > 1_000_000) throw new Error("git output limit exceeded");
    if (exitCode !== 0) {
      const error = new Error(`git ${args[0] ?? "command"} failed`);
      Object.assign(error, { code: "wiki.git_operation_failed" });
      throw error;
    }
    return stdout.trim();
  } finally {
    clearTimeout(timer);
  }
}

async function markdownFiles(root: string, directory: string) {
  const base = resolve(root, directory);
  const result: { path: string; body: string }[] = [];
  let total = 0;
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const at = join(dir, entry.name);
      if (entry.isDirectory()) await walk(at);
      else if (entry.isFile() && /\.(md|markdown)$/i.test(entry.name)) {
        const info = await stat(at);
        if (info.size > MAX_NOTE_BYTES)
          throw new ValidationError("A Markdown file is too large to sync", "wiki.git_file_too_large");
        total += info.size;
        if (total > MAX_TOTAL_BYTES || result.length >= MAX_NOTES) {
          throw new ValidationError(
            "The selected folder has too many Markdown files to sync",
            "wiki.git_too_many_files",
          );
        }
        const body = await readFile(at, "utf8");
        if (body.includes("\0"))
          throw new ValidationError("A Markdown file is not plain text", "wiki.git_invalid_markdown");
        const path = relative(base, at).split(sep).join("/");
        if (!safePath(path)) continue;
        result.push({ path, body });
      }
    }
  };
  try {
    await walk(base);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return result;
}

function pageName(path: string) {
  const parts = path.split("/");
  const filename = parts.pop() ?? path;
  const title = filename
    .replace(/\.(md|markdown)$/i, "")
    .replace(/[-_]+/g, " ")
    .trim();
  return { title, folder: parts.join("/") };
}

export function wikiGitPathOf(page: { title: string; folder: string }) {
  const file = page.title
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return [page.folder, `${file}.md`].filter(Boolean).join("/");
}

async function authFor(
  deps: WikiGitSyncDeps,
  sync: typeof wikiGitSyncs.$inferSelect,
  connection: typeof connectorConnections.$inferSelect,
) {
  const host = gitHostOf(connection.connector);
  if (!host) throw new ValidationError("The selected Git connection is unavailable", "wiki.git_connection_unavailable");
  const at = host.at(connection.serverUrl, deps.connectors.http ?? fetch);
  await assertPublicHttpsUrl(host.remote(at, sync.repoPath), deps.connectors.resolveHost);
  let token: string | null = null;
  if (host.id === "github" && deps.github?.app()) {
    const [owner, repo] = sync.repoPath.split("/");
    const { appRepoToken } = await import("./git/github-app");
    const got = await appRepoToken(
      deps.github.app()!,
      deps.github.http,
      { db: deps.db, orgId: sync.orgId },
      owner!,
      repo!,
      [{ contents: "write" }, { contents: "read" }],
    );
    if ("token" in got) token = got.token;
  }
  if (!token) token = await hostConnectionToken(deps.connectors, connection).catch(() => null);
  if (!token)
    throw new ForbiddenError("Reconnect the workspace Git account to sync this repository", "wiki.git_auth_required");
  return { host, at, token };
}

async function syncLocked(deps: WikiGitSyncDeps, userId: string, sync: typeof wikiGitSyncs.$inferSelect) {
  const { db } = deps;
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
  if (!connection)
    throw new ForbiddenError("Reconnect the workspace Git account to sync this repository", "wiki.git_auth_required");
  const { host, at, token } = await authFor(deps, sync, connection);
  const remote = host.remote(at, sync.repoPath);
  const temp = await mkdtemp(join(tmpdir(), "agentes-wiki-git-"));
  const auth = `Basic ${Buffer.from(host.gitLogin(token)).toString("base64")}`;
  const origin = new URL(remote).origin;
  const gitEnv = {
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: `http.${origin}/.extraheader`,
    GIT_CONFIG_VALUE_0: `Authorization: ${auth}`,
    GIT_CONFIG_KEY_1: "core.hooksPath",
    GIT_CONFIG_VALUE_1: "/dev/null",
  };
  const actor = { type: "person" as const, userId };
  try {
    await runGit(
      temp,
      [
        "clone",
        "--quiet",
        "--depth=1",
        "--single-branch",
        "--branch",
        sync.branch,
        "--sparse",
        "--no-checkout",
        remote,
        "repo",
      ],
      gitEnv,
    );
    const work = join(temp, "repo");
    await runGit(work, ["sparse-checkout", "set", "--no-cone", sync.directory || "/*"], gitEnv);
    await runGit(work, ["checkout", "--quiet", sync.branch], gitEnv);
    const files = await markdownFiles(work, sync.directory);
    const mappedRows = await db.select().from(wikiGitSyncFiles).where(eq(wikiGitSyncFiles.syncId, sync.id));
    const mappedPageIds = new Set(mappedRows.flatMap((row) => (row.pageId ? [row.pageId] : [])));
    const mappedPaths = new Set(mappedRows.map((row) => row.filePath));
    const remoteBodies = new Map(files.map((file) => [file.path, file.body]));
    const livePages = await db
      .select()
      .from(wikiPages)
      .where(and(eq(wikiPages.orgId, sync.orgId), isNull(wikiPages.deletedAt)));
    for (const page of livePages) {
      if (mappedPageIds.has(page.id) || !writablePage(page)) {
        continue;
      }
      const filePath = wikiGitPathOf(page);
      if (!safePath(filePath) || mappedPaths.has(filePath)) continue;
      await db.insert(wikiGitSyncFiles).values({
        orgId: sync.orgId,
        syncId: sync.id,
        pageId: page.id,
        filePath,
        commonBody: remoteBodies.get(filePath) ?? "",
      });
      mappedPageIds.add(page.id);
      mappedPaths.add(filePath);
    }
    const currentMappings = await db.select().from(wikiGitSyncFiles).where(eq(wikiGitSyncFiles.syncId, sync.id));
    const byPath = new Map(currentMappings.map((row) => [row.filePath, row]));
    const seen = new Set<string>();
    let pulled = 0;
    let pushed = 0;
    let conflicts = 0;
    let totalBytes = 0;
    const pendingBases: { id: string; body: string }[] = [];
    const pushPaths = new Set<string>();
    for (const file of files) {
      seen.add(file.path);
      totalBytes += Buffer.byteLength(file.body);
      if (file.body.length > MAX_NOTE_BYTES)
        throw new ValidationError("A Markdown file is too large to sync", "wiki.git_file_too_large");
      let mapping = byPath.get(file.path);
      let page = mapping?.pageId
        ? (
            await db
              .select()
              .from(wikiPages)
              .where(and(eq(wikiPages.id, mapping.pageId), eq(wikiPages.orgId, sync.orgId)))
              .limit(1)
          )[0]
        : undefined;
      if (mapping?.conflictAt) {
        conflicts++;
        continue;
      }
      if (!mapping) {
        const { title, folder } = pageName(file.path);
        if (!title) continue;
        page = (
          await db
            .select()
            .from(wikiPages)
            .where(
              and(
                eq(wikiPages.orgId, sync.orgId),
                eq(wikiPages.title, title),
                eq(wikiPages.folder, folder),
                isNull(wikiPages.deletedAt),
              ),
            )
            .limit(1)
        )[0];
        if (page && (page.restricted || page.agentsLimited || page.editorsLimited || page.agentEditorsLimited)) {
          throw new ForbiddenError(
            "Pages with limited access cannot be synced to a Git repository",
            "wiki.git_restricted_page",
          );
        }
        if (!page) {
          const created = await createWikiPage(deps.wiki, actor, sync.orgId, {
            title,
            folder,
            body: file.body,
          });
          page = await db
            .select()
            .from(wikiPages)
            .where(eq(wikiPages.id, created.id))
            .then((rows) => rows[0]);
          pulled++;
        }
        if (!page) continue;
        const [made] = await db
          .insert(wikiGitSyncFiles)
          .values({ orgId: sync.orgId, syncId: sync.id, pageId: page.id, filePath: file.path, commonBody: file.body })
          .onConflictDoUpdate({
            target: [wikiGitSyncFiles.syncId, wikiGitSyncFiles.filePath],
            set: { pageId: page.id, commonBody: file.body, updatedAt: new Date() },
          })
          .returning();
        mapping = made;
        if (!mapping) continue;
      }
      if (!page || !writablePage(page)) continue;
      const merged = mergeWikiText(mapping.commonBody, page.body, file.body);
      if (merged === null) {
        await db
          .update(wikiGitSyncFiles)
          .set({
            conflictBase: mapping.commonBody,
            conflictRemote: file.body,
            conflictKind: "content",
            conflictAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(wikiGitSyncFiles.id, mapping.id));
        conflicts++;
        continue;
      }
      if (merged !== page.body) {
        try {
          await updateWikiPage(deps.wiki, actor, sync.orgId, page.id, {
            baseVersion: page.version,
            body: merged,
            note: "Synced from Git",
          });
          pulled++;
        } catch (error) {
          if (!(error instanceof ConflictError) || error.code !== "version_conflict") throw error;
          await db
            .update(wikiGitSyncFiles)
            .set({
              conflictBase: mapping.commonBody,
              conflictRemote: file.body,
              conflictKind: "content",
              conflictAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(wikiGitSyncFiles.id, mapping.id));
          conflicts++;
          continue;
        }
      }
      const diskPath = resolve(work, sync.directory, file.path);
      if (!diskPath.startsWith(`${resolve(work, sync.directory)}${sep}`))
        throw new ValidationError("Invalid repository file path", "wiki.git_invalid_path");
      if (merged !== file.body) {
        await mkdir(dirname(diskPath), { recursive: true });
        await writeFile(diskPath, merged, { encoding: "utf8", mode: 0o600 });
        pushed++;
        pushPaths.add(`${sync.directory}/${file.path}`);
      }
      pendingBases.push({ id: mapping.id, body: merged });
    }
    if (totalBytes > MAX_TOTAL_BYTES)
      throw new ValidationError("The selected folder is too large to sync", "wiki.git_too_large");
    for (const mapping of currentMappings) {
      if (seen.has(mapping.filePath) || mapping.conflictAt) continue;
      const page = mapping.pageId
        ? (
            await db
              .select()
              .from(wikiPages)
              .where(and(eq(wikiPages.id, mapping.pageId), eq(wikiPages.orgId, sync.orgId)))
              .limit(1)
          )[0]
        : undefined;
      if (!page || !writablePage(page)) continue;
      if (page.body !== mapping.commonBody) {
        const diskPath = resolve(work, sync.directory, mapping.filePath);
        if (!diskPath.startsWith(`${resolve(work, sync.directory)}${sep}`)) continue;
        await mkdir(dirname(diskPath), { recursive: true });
        await writeFile(diskPath, page.body, { encoding: "utf8", mode: 0o600 });
        pushed++;
        pushPaths.add(`${sync.directory}/${mapping.filePath}`);
      } else {
        await db
          .update(wikiGitSyncFiles)
          .set({
            conflictBase: mapping.commonBody,
            conflictRemote: "",
            conflictKind: "deleted",
            conflictAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(wikiGitSyncFiles.id, mapping.id));
        conflicts++;
      }
    }
    let commit: string | null = null;
    if (pushed > 0) {
      await runGit(work, ["add", "--", ...pushPaths], gitEnv);
      const changed = await runGit(work, ["status", "--porcelain"], gitEnv);
      if (changed) {
        await runGit(
          work,
          [
            "-c",
            "user.name=agentes.chat Wiki",
            "-c",
            "user.email=wiki@users.noreply.github.com",
            "commit",
            "--quiet",
            "-m",
            `Sync wiki: ${pushed} page${pushed === 1 ? "" : "s"}`,
          ],
          gitEnv,
        );
        commit = await runGit(work, ["rev-parse", "HEAD"], gitEnv);
        await runGit(work, ["push", "--quiet", "origin", `HEAD:refs/heads/${sync.branch}`], gitEnv);
      }
    }
    for (const item of pendingBases) {
      await db
        .update(wikiGitSyncFiles)
        .set({
          commonBody: item.body,
          conflictBase: null,
          conflictRemote: null,
          conflictKind: null,
          conflictAt: null,
          updatedAt: new Date(),
        })
        .where(eq(wikiGitSyncFiles.id, item.id));
    }
    const now = (deps.now ?? (() => new Date()))();
    await db
      .update(wikiGitSyncs)
      .set({ lastSyncedAt: now, lastCommit: commit, lastError: null, updatedAt: now })
      .where(eq(wikiGitSyncs.id, sync.id));
    return { pulled, pushed, conflicts, lastCommit: commit };
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function syncWikiGitRepository(deps: WikiGitSyncDeps, userId: string, orgId: string) {
  await requireManager(deps.db, userId, orgId);
  const [sync] = await deps.db.select().from(wikiGitSyncs).where(eq(wikiGitSyncs.orgId, orgId)).limit(1);
  if (!sync) throw new NotFoundError("Git sync is not configured", "wiki.git_sync_missing");
  if (!sync.enabled) throw new ConflictError("Git sync is paused", "wiki.git_sync_paused");
  const now = (deps.now ?? (() => new Date()))();
  const [locked] = await deps.db
    .update(wikiGitSyncs)
    .set({ syncingUntil: new Date(now.getTime() + 20 * 60_000) })
    .where(and(eq(wikiGitSyncs.id, sync.id), or(isNull(wikiGitSyncs.syncingUntil), lt(wikiGitSyncs.syncingUntil, now))))
    .returning({ id: wikiGitSyncs.id });
  if (!locked) throw new ConflictError("A Git sync is already running", "wiki.git_sync_running");
  try {
    return await syncLocked(deps, userId, sync);
  } catch (error) {
    const code =
      typeof (error as { code?: unknown })?.code === "string"
        ? String((error as { code: string }).code)
        : "wiki.git_sync_failed";
    await deps.db
      .update(wikiGitSyncs)
      .set({ lastError: code, updatedAt: new Date() })
      .where(eq(wikiGitSyncs.id, sync.id));
    throw error;
  } finally {
    await deps.db.update(wikiGitSyncs).set({ syncingUntil: null }).where(eq(wikiGitSyncs.id, sync.id));
  }
}

export async function resolveWikiGitConflict(
  deps: WikiGitSyncDeps,
  userId: string,
  orgId: string,
  fileId: string,
  choice: "wiki" | "git",
) {
  await requireManager(deps.db, userId, orgId);
  const [mapping] = await deps.db
    .select()
    .from(wikiGitSyncFiles)
    .where(and(eq(wikiGitSyncFiles.id, fileId), eq(wikiGitSyncFiles.orgId, orgId)))
    .limit(1);
  if (!mapping?.conflictAt) throw new NotFoundError("Conflict not found", "wiki.git_conflict_missing");
  if (!mapping.pageId)
    throw new NotFoundError("The linked wiki page no longer exists", "wiki.git_conflict_page_missing");
  const [page] = await deps.db
    .select()
    .from(wikiPages)
    .where(and(eq(wikiPages.id, mapping.pageId), eq(wikiPages.orgId, orgId)))
    .limit(1);
  if (!page || !writablePage(page))
    throw new NotFoundError("The linked wiki page no longer exists", "wiki.git_conflict_page_missing");
  const remote = mapping.conflictRemote ?? "";
  if (choice === "git") {
    if (mapping.conflictKind === "deleted") await deleteWikiPage(deps.wiki, { type: "person", userId }, orgId, page.id);
    else
      await updateWikiPage(deps.wiki, { type: "person", userId }, orgId, page.id, {
        baseVersion: page.version,
        body: remote,
        note: "Resolved Git sync conflict",
      });
    await deps.db
      .update(wikiGitSyncFiles)
      .set({
        commonBody: remote,
        conflictAt: null,
        conflictBase: null,
        conflictRemote: null,
        conflictKind: null,
        updatedAt: new Date(),
      })
      .where(eq(wikiGitSyncFiles.id, mapping.id));
  } else {
    await deps.db
      .update(wikiGitSyncFiles)
      .set({
        commonBody: remote,
        conflictAt: null,
        conflictBase: null,
        conflictRemote: null,
        conflictKind: null,
        updatedAt: new Date(),
      })
      .where(eq(wikiGitSyncFiles.id, mapping.id));
  }
  return readConfiguration(deps.db, orgId);
}

export async function runDueWikiGitSyncs(deps: WikiGitSyncDeps, limit = 20) {
  const now = (deps.now ?? (() => new Date()))();
  const rows = await deps.db
    .select()
    .from(wikiGitSyncs)
    .where(eq(wikiGitSyncs.enabled, true))
    .orderBy(wikiGitSyncs.updatedAt)
    .limit(200);
  let synced = 0;
  for (const config of rows) {
    const cadence = config.intervalMinutes * 60_000;
    const dueAt = config.lastError ? config.updatedAt : (config.lastSyncedAt ?? config.updatedAt);
    if (now.getTime() - dueAt.getTime() < cadence) continue;
    try {
      await syncWikiGitRepository(deps, config.createdById, config.orgId);
      synced++;
    } catch {
      // The run records a stable error code. The next attempt waits a full configured interval.
    }
    if (synced >= limit) break;
  }
  return synced;
}
