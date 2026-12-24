import { redactCommon } from "@agenteschat/adapters";
import { and, asc, type Database, eq, isNull, schema, sql } from "@agenteschat/db";
import { reportsSteps } from "@agenteschat/providers/coding";
import { NotFoundError } from "../errors";
import { cutText } from "../format";
import type { CodingDeps, CodingTask } from "./access";
import { readPullFiles } from "./github";
import type { CodingProvider } from "./provider";
import { codingStepsAfter, codingStepView, editedFiles, editsOf, syncCodingSteps, type Watched } from "./steps";
import { currentAccess, readFor, reconcileCodingTask } from "./tasks";

/** A read of the app never keeps a person waiting longer than this. What it brings is there on the next one. */
const PATIENCE_MS = 2500;
const syncing = new Map<string, Promise<unknown>>();

interface Source {
  watched: Watched;
  open: () => Promise<CodingProvider>;
}

/** The session as this person may see it, and the way in to its app: as whoever started it. */
async function sourceFor(deps: CodingDeps, actorId: string, orgId: string, id: string): Promise<Source> {
  const { row } = await readFor(deps.db, actorId, orgId, id);
  return { watched: { kind: "task", row }, open: async () => (await currentAccess(deps, row)).provider };
}

async function refresh(deps: CodingDeps, { watched, open }: Source) {
  const { row } = watched;
  if (!reportsSteps(row.provider)) return;
  let running = syncing.get(row.id);
  if (!running) {
    running = (async () => {
      const state = await syncCodingSteps(deps.db, watched, open);
      if (state && state !== row.state) await reconcileCodingTask(deps, row.orgId, row.id, state);
    })()
      // The app may be off, or its access gone: the card's own poll says so. What was read stays.
      .catch(() => {})
      .finally(() => syncing.delete(row.id));
    syncing.set(row.id, running);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([running, new Promise((done) => (timer = setTimeout(done, PATIENCE_MS)))]);
  clearTimeout(timer);
}

/** What people sent from the card or the panel and, where the app tells no steps, what it said back in the thread. */
async function wordsOf(db: Database, task: CodingTask) {
  const { messages } = schema;
  if (!task.threadId) return [];
  const reply = sql`${messages.meta}->'codingReply'->>'id' = ${task.id}`;
  const update = sql`(${messages.meta}->'codingUpdate'->>'id' = ${task.id} and ${messages.meta}->'codingUpdate'->>'statusOnly' is null)`;
  const rows = await db
    .select({
      id: messages.id,
      userId: messages.authorUserId,
      text: messages.body,
      at: messages.createdAt,
    })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, task.orgId),
        eq(messages.channelId, task.channelId),
        eq(messages.threadId, task.threadId),
        isNull(messages.deletedAt),
        reportsSteps(task.provider) ? reply : sql`(${reply} or ${update})`,
      ),
    )
    .orderBy(asc(messages.createdAt), asc(messages.id))
    .limit(500);
  return rows.map(({ at, ...row }) => ({ ...row, at: at.toISOString() }));
}

/** Everything the session did after `after`, read again from its app when due. */
export async function codingActivity(deps: CodingDeps, actorId: string, orgId: string, id: string, after = -1) {
  const source = await sourceFor(deps, actorId, orgId, id);
  await refresh(deps, source);
  // The read may have moved the session on, or the person out of it.
  const { watched } = await sourceFor(deps, actorId, orgId, id);
  const [rows, words] = await Promise.all([
    codingStepsAfter(deps.db, watched, after),
    watched.kind === "task" ? wordsOf(deps.db, watched.row) : [],
  ]);
  const steps = rows.map(codingStepView);
  const open = steps.find((step) => step.status === "running")?.position;
  return {
    steps,
    words,
    /** Ask again from here: a step still running changes in place. */
    after: open === undefined ? (steps.at(-1)?.position ?? after) : open - 1,
    behind: reportsSteps(watched.row.provider) && !!watched.row.session && watched.row.stepsBehind,
    state: watched.row.state,
  };
}

const pullChange = { added: "create", removed: "delete", renamed: "move" } as Record<string, schema.CodingStepChange>;
const FILES = 400;

/** One person looking at a pull request opens many of its files. GitHub is asked once a minute for them all. */
const pulls = new Map<string, { until: number; files: ReturnType<typeof readPullFiles> }>();
function pullFiles(deps: CodingDeps, row: CodingTask) {
  const key = `${row.id}:${row.revision}`;
  const now = Date.now();
  for (const [old, { until }] of pulls) if (until < now) pulls.delete(old);
  const known = pulls.get(key);
  if (known) return known.files;
  const files = readPullFiles(deps, row).catch(() => null);
  pulls.set(key, { until: now + 60_000, files });
  return files;
}

/** The files a session changed: against the base once there is a pull request, until then as its edits told them. */
export async function codingFiles(deps: CodingDeps, actorId: string, orgId: string, id: string) {
  const { watched } = await sourceFor(deps, actorId, orgId, id);
  const pull = watched.kind === "task" && watched.row.session?.prUrl ? await pullFiles(deps, watched.row) : null;
  if (pull) {
    const files = pull.map(({ filename, status, additions, deletions }) => ({
      path: filename,
      change: pullChange[status] ?? ("edit" as const),
      additions,
      deletions,
    }));
    files.sort((a, b) => b.additions + b.deletions - (a.additions + a.deletions));
    return { files: files.slice(0, FILES), total: files.length, from: "pull" as const };
  }
  const files = await editedFiles(deps.db, watched);
  return { files: files.slice(0, FILES), total: files.length, from: "edits" as const };
}

const PATCH = 200_000;
/** Reads one file's change when a person opens it. Its code is never kept here (ADR 0320). */
export async function codingFileDiff(deps: CodingDeps, actorId: string, orgId: string, id: string, path: string) {
  const { watched, open } = await sourceFor(deps, actorId, orgId, id);
  const pull = watched.kind === "task" && watched.row.session?.prUrl ? await pullFiles(deps, watched.row) : null;
  const file = pull?.find((f) => f.filename === path);
  if (file) {
    const patch = redactCommon(file.patch ?? "");
    return { path, patch: cutText(patch, PATCH), partial: file.patch === undefined || patch.length > PATCH };
  }
  const { itemIds, more } = await editsOf(deps.db, watched, path);
  if (!itemIds.length || !watched.row.session) throw new NotFoundError();
  const provider = await open();
  const edits = (await provider.edits?.(watched.row.session, itemIds)) ?? [];
  const patch = redactCommon(
    edits
      .map((edit) => edit.patch)
      .filter(Boolean)
      .join("\n"),
  );
  return { path, patch: cutText(patch, PATCH), partial: more || patch.length > PATCH };
}
