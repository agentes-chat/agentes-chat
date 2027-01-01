/**
 * Every kind of file a workspace has in the storage it chose, and what becomes of each when it chooses another
 * (`storage.migrate` in `storage.ts`, ADR 0019 with its addendum of 2026-12-27). A table whose rows say where a file is
 * (`storage_config_id`) is on one of the two lists here: `KEPT_KINDS` are moved, `PASSING_KINDS` are only on their way,
 * and the move waits for the ones that began in the old storage. A test fails for a table that is on neither.
 */
import { type BlobLocation, type BlobStoreResolver, StorageError } from "@agenteschat/adapters";
import {
  and,
  asc,
  type Database,
  eq,
  getTableName,
  gt,
  isNotNull,
  isNull,
  rowsOf,
  type SQL,
  type SQLWrapper,
  schema,
  sql,
} from "@agenteschat/db";
import { uploadPartBytes } from "@agenteschat/tokens/files";
import { ARTIFACT_TRASH_DAYS } from "./artifacts";
import { copyObject, notKeptAt } from "./blob-copy";
import { transcriptKey } from "./file-reader";
import { enqueue } from "./outbox";
import {
  appFilesNotAt,
  deletedAppFilesNotAt,
  isWritingElsewhere,
  relocateAppFile,
} from "./workspace-apps/app-files/relocate";
import { waitForStores } from "./workspace-apps/builds";
import { downloadsNotAt, relocateDownload } from "./workspace-apps/download";
import { relocateVersionFile, versionFilesNotAt } from "./workspace-apps/files";

const {
  artifacts,
  artifactVersions,
  callRecordings,
  fileUploads,
  liveAssets,
  machineFilePulls,
  skillFiles,
  voiceClips,
  workspaceAppDownloads,
  workspaceAppFiles,
  workspaceAppStoredFiles,
} = schema;

/** One go at a workspace's move. */
export interface StorageMove {
  db: Database;
  orgId: string;
  blobs: BlobStoreResolver;
  /** Where new files go. */
  to: BlobLocation;
  /** Rows read at a time. */
  batch: number;
  /** Everything was gone through once before: this looks for what came since. */
  again: boolean;
  /** Files the old storage turned out not to have, which stay named there. */
  lost: Set<string>;
  /** Buckets that turned out to be no more: none of what is named there is asked for again. Null: this server's storage. */
  gone: Set<string | null>;
  /** So many more are in the new storage. */
  moved(files: number): Promise<unknown>;
  /** Part of a long copy is there: the move isn't taken for a dead one. */
  beat(): PromiseLike<unknown>;
}

/** What a kind has that isn't where new files go. `bytes`: what they take of this server's storage once they are there. */
export interface StillThere {
  files: number;
  bytes: number;
}

interface KeptKind {
  table: string;
  /** `target`: null is this server's storage. */
  left(db: Database, orgId: string, target: string | null): Promise<StillThere>;
  /** Moves them, each of which stops being among the ones left. Throws where one can't be. */
  move(move: StorageMove): Promise<void>;
}

/** Asks for a batch at a time until none is left, and moves its files `sideBySide`. A move that answers false isn't counted. */
async function moveEach<T>(
  m: StorageMove,
  next: (limit: number) => Promise<T[]>,
  move: (one: T) => Promise<unknown>,
  sideBySide = 1,
) {
  for (;;) {
    const batch = await next(m.batch);
    if (batch.length === 0) return;
    for (let i = 0; i < batch.length; i += sideBySide) {
      const ended = await Promise.allSettled(batch.slice(i, i + sideBySide).map(move));
      await m.moved(ended.filter((one) => one.status === "fulfilled" && one.value !== false).length);
      const failed = ended.find((one) => one.status === "rejected");
      if (failed) throw failed.reason;
    }
  }
}

/** Not in a bucket that is no more. */
const isReachable = (storageConfigId: SQLWrapper, { gone }: StorageMove) =>
  and(...[...gone].map((place) => notKeptAt(storageConfigId, place)));

/**
 * Whether this failure says that the old storage lost the file, which nobody could read before either: it is then left
 * named there, and doesn't keep the rest from moving.
 */
async function isGivenUp(m: StorageMove, file: Pick<StoredObject, "storageConfigId" | "blobKey">, error: unknown) {
  if (!(error instanceof StorageError)) return false;
  if (error.code === "not_found") m.lost.add(placeOf(file));
  // The new storage may be the one that is missing.
  else if (error.code === "bucket_missing" && !(await isMissing(m.to))) m.gone.add(file.storageConfigId);
  else return false;
  return true;
}

/** Small files, most of them: object storage takes them side by side. Each is whole in memory. */
const SMALL_AT_A_TIME = 8;

type PlainTable = typeof artifactVersions | typeof voiceClips | typeof liveAssets | typeof skillFiles;

/** An object of the workspace's and the rows that name it. */
interface StoredObject {
  storageConfigId: string | null;
  blobKey: string;
  size: number;
  contentType: string;
  /** Its name in the new storage, `once` in it: no object is ever written where another was. */
  name(once: string): string;
  /** Where its rows are found, by an index. */
  rows: SQL | undefined;
}

interface PlainKind {
  /** Which of its rows have a file that is kept. */
  kept(orgId: string): SQL | undefined;
  /** Which of those go in this turn. One that stops being so while it is copied is named by its copy all the same. */
  which?: SQL;
  next(db: Database, where: SQL | undefined, limit: number): Promise<StoredObject[]>;
  sideBySide?: number;
  /** One the storage lost doesn't keep the rest from moving (`isGivenUp`). */
  leavesLost?: true;
}

/** How long an object stays on this server's storage once it moved: a link, a computer or a page had begun to read it there. */
export const OLD_COPY_MS = 60 * 60_000;
/** Drops one of those (`dropOldCopy` in `storage.ts`). */
export const DROP_OLD_COPY_JOB = "storage.drop_old_copy";

const isAt = (table: PlainTable, { storageConfigId, blobKey }: Pick<StoredObject, "storageConfigId" | "blobKey">) =>
  and(sql`${table.storageConfigId} is not distinct from ${storageConfigId}::uuid`, sql`${table.blobKey} = ${blobKey}`);

/**
 * A kind that is a plain object in the store, named by one row or by several. Each is read from where its row says until its
 * copy is whole, and the rows then name the copy. One that goes meanwhile, to a trash too, takes its copy with it. The old
 * object stays for a while where it is this server's, and for good in a workspace's own bucket, which is theirs.
 */
function plainKind(table: PlainTable, size: SQLWrapper, kind: PlainKind): KeptKind {
  const notAt = (orgId: string, target: string | null) =>
    and(kind.kept(orgId), kind.which, notKeptAt(table.storageConfigId, target));
  const named = (orgId: string, object: StoredObject) => and(object.rows, isAt(table, object), kind.kept(orgId));
  const isKept = async (m: StorageMove, object: StoredObject) =>
    rowsOf(await m.db.execute(sql`select 1 from ${table} where ${named(m.orgId, object)} limit 1`)).length > 0;
  const moveOne = async (m: StorageMove, object: StoredObject) => {
    const { storageConfigId, blobKey } = object;
    const source = await m.blobs.forConfig(m.orgId, storageConfigId);
    const key = `${m.to.prefix}${object.name(Bun.randomUUIDv7())}`;
    try {
      await copyObject(source, blobKey, m.to.store, key, object, m.beat);
    } catch (error) {
      const isLost = error instanceof StorageError && (error.code === "not_found" || error.code === "bucket_missing");
      // It went since it was read of.
      if (isLost && !(await isKept(m, object))) return false;
      if (kind.leavesLost && (await isGivenUp(m, object, error))) return false;
      throw error;
    }
    // What is said in it, kept beside it (`fileForModel`).
    const words = /^(audio|video)\//.test(object.contentType)
      ? await source.get(transcriptKey(blobKey)).catch(() => null)
      : null;
    if (words) await m.to.store.put(transcriptKey(key), words.body, { contentType: words.contentType });
    const isThere = await m.db.transaction(async (tx) => {
      const rows = rowsOf(
        await tx.execute(sql`update ${table} set storage_config_id = ${m.to.storageConfigId}::uuid, blob_key = ${key}
          where ${named(m.orgId, object)} returning 1`),
      );
      if (rows.length > 0 && storageConfigId === null)
        await enqueue(tx, {
          ...{ orgId: m.orgId, kind: DROP_OLD_COPY_JOB, payload: { blobKey } },
          runAt: new Date(Date.now() + OLD_COPY_MS),
        });
      return rows.length > 0;
    });
    if (isThere) return true;
    await m.to.store.delete(key).catch(() => undefined);
    if (words) await m.to.store.delete(transcriptKey(key)).catch(() => undefined);
    return false;
  };
  return {
    table: getTableName(table),
    async left(db, orgId, target) {
      const [sum] = await db
        .select({
          files: sql<number>`count(distinct (${table.storageConfigId}, ${table.blobKey}))::int`,
          bytes: sql<string>`coalesce(sum(${size}), 0)`,
        })
        .from(table as typeof artifactVersions)
        .where(notAt(orgId, target));
      return { files: sum?.files ?? 0, bytes: Number(sum?.bytes ?? 0) };
    },
    move: (m) =>
      moveEach(
        m,
        async (limit) => {
          const left = and(notAt(m.orgId, m.to.storageConfigId), isReachable(table.storageConfigId, m));
          const next = await kind.next(m.db, left, limit + m.lost.size);
          return next.filter((object) => !m.lost.has(placeOf(object))).slice(0, limit);
        },
        (object) => moveOne(m, object),
        kind.sideBySide,
      ),
  };
}

const placeOf = ({ storageConfigId, blobKey }: Pick<StoredObject, "storageConfigId" | "blobKey">) =>
  `${storageConfigId ?? ""}/${blobKey}`;
const isMissing = async ({ store, prefix }: BlobLocation) =>
  store.list(prefix, 1).then(
    () => false,
    (error) => error instanceof StorageError && error.code === "bucket_missing",
  );

const isOfOne = (artifactId: SQLWrapper, which: SQL) =>
  sql`exists (select 1 from ${artifacts} where ${artifacts.id} = ${artifactId} and ${which})`;
const isOutOfTrash = (artifactId: SQLWrapper) => isOfOne(artifactId, sql`${artifacts.deletedAt} is null`);
const isInTrash = (artifactId: SQLWrapper) => isOfOne(artifactId, sql`${artifacts.deletedAt} is not null`);
/** Out of the Drive's trash, or in it and still to be restored. One past that is about to be deleted where it is. */
const isKeptFile = (artifactId: SQLWrapper) =>
  isOfOne(
    artifactId,
    sql`(${artifacts.deletedAt} is null
      or ${artifacts.deletedAt} > now() - ${ARTIFACT_TRASH_DAYS} * interval '1 day')`,
  );
/** What the trash holds takes no part in a workspace's storage (`storedBytes`), so a move of it asks for no room. */
const UNCOUNTED = sql`0`;

const tally = async (rows: PromiseLike<{ files: number; bytes: string }[]>): Promise<StillThere> => {
  const [sum] = await rows;
  return { files: sum?.files ?? 0, bytes: Number(sum?.bytes ?? 0) };
};
const sumOf = (size: SQLWrapper) => ({
  files: sql<number>`count(*)::int`,
  bytes: sql<string>`coalesce(sum(${size}), 0)`,
});

/** Every version of a file of the Drive. */
const drive: PlainKind = {
  // One made of an upload that hasn't said so yet is still the upload's: it is found by its key (`finishFileUpload`).
  kept: (orgId) =>
    and(
      eq(artifactVersions.orgId, orgId),
      isKeptFile(artifactVersions.artifactId),
      sql`not exists (select 1 from ${fileUploads} where ${fileUploads.orgId} = ${orgId}
        and ${fileUploads.status} <> 'done' and ${fileUploads.blobKey} = ${artifactVersions.blobKey})`,
    ),
  next: async (db, where, limit) =>
    (await db.select().from(artifactVersions).where(where).orderBy(asc(artifactVersions.id)).limit(limit)).map(
      (version) => ({
        ...version,
        name: (once) => `artifacts/${version.artifactId}/v${version.version}-${once}`,
        rows: eq(artifactVersions.id, version.id),
      }),
    ),
};
/** Live files' pictures, fonts and screens (ADR 0196 §8). */
const pictures: PlainKind = {
  kept: (orgId) => and(eq(liveAssets.orgId, orgId), isKeptFile(liveAssets.artifactId)),
  next: async (db, where, limit) =>
    (await db.select().from(liveAssets).where(where).limit(limit)).map((asset) => ({
      ...asset,
      name: (once) => `artifacts/${asset.artifactId}/assets/${asset.id}-${once}`,
      rows: and(eq(liveAssets.artifactId, asset.artifactId), eq(liveAssets.id, asset.id)),
    })),
};

export const KEPT_KINDS: readonly KeptKind[] = [
  // The Drive's files, those attached to messages, tasks and pages and calls' recordings among them.
  plainKind(artifactVersions, artifactVersions.size, { ...drive, which: isOutOfTrash(artifactVersions.artifactId) }),
  // Voice messages' recordings; of those already swept nothing is left to copy (ADR 0100).
  plainKind(voiceClips, voiceClips.size, {
    kept: (orgId) => and(eq(voiceClips.orgId, orgId), isNull(voiceClips.audioDeletedAt)),
    next: async (db, where, limit) =>
      (await db.select().from(voiceClips).where(where).limit(limit)).map((clip) => ({
        ...clip,
        name: (once) => `voice/${clip.id}-${once}`,
        rows: eq(voiceClips.id, clip.id),
      })),
  }),
  plainKind(liveAssets, liveAssets.size, { ...pictures, which: isOutOfTrash(liveAssets.artifactId) }),
  // The files its apps keep (ADR 0415).
  {
    table: getTableName(workspaceAppStoredFiles),
    left: (db, orgId, target) =>
      tally(
        db
          .select(sumOf(workspaceAppStoredFiles.size))
          .from(workspaceAppStoredFiles)
          .where(appFilesNotAt(orgId, target)),
      ),
    move: async (m) => {
      const { storageConfigId } = m.to;
      const left = appFilesNotAt(m.orgId, storageConfigId);
      for (;;) {
        await moveEach(
          m,
          (limit) => m.db.select().from(workspaceAppStoredFiles).where(left).limit(limit),
          (file) => moveAppFile(m, file),
        );
        // One that is still being written goes where new files went as it began.
        if (!(await isWritingElsewhere(m.db, m.orgId, storageConfigId))) return;
        await m.beat();
        await Bun.sleep(1000);
      }
    },
  },
  // What its apps' Versions are made of (ADR 0403 §5): their source and what was built of it.
  {
    table: getTableName(workspaceAppFiles),
    left: (db, orgId, target) =>
      tally(db.select(sumOf(workspaceAppFiles.size)).from(workspaceAppFiles).where(versionFilesNotAt(orgId, target))),
    move: async (m) => {
      // A Version that began to be kept before the storage changed may have put its files where they went then.
      if (m.again) await waitForStores(m.db, m.orgId);
      // One that is lost stays where it is named, so each is asked for once, and is no news the next time.
      let after: string | undefined;
      await moveEach(
        m,
        async (limit) => {
          const left = and(
            versionFilesNotAt(m.orgId, m.to.storageConfigId),
            after ? gt(workspaceAppFiles.id, after) : undefined,
            m.again ? isNull(workspaceAppFiles.lostAt) : undefined,
          );
          const next = await m.db
            .select()
            .from(workspaceAppFiles)
            .where(left)
            .orderBy(asc(workspaceAppFiles.id))
            .limit(limit);
          after = next.at(-1)?.id;
          return next;
        },
        (file) => relocateVersionFile(m, file, m.to),
        SMALL_AT_A_TIME,
      );
    },
  },
  // The zips of its apps' data that wait for whoever asked for them, a day at most.
  {
    table: getTableName(workspaceAppDownloads),
    left: async (db, orgId, target) => ({
      files: await db.$count(workspaceAppDownloads, downloadsNotAt(orgId, target)),
      bytes: 0,
    }),
    move: (m) =>
      moveEach(
        m,
        (limit) =>
          m.db.select().from(workspaceAppDownloads).where(downloadsNotAt(m.orgId, m.to.storageConfigId)).limit(limit),
        (row) => relocateDownload(m, row, m.to, m.beat),
      ),
  },
  // Skills' files, of every version and of skills in the trash, which come back whole. Versions share what didn't change
  // between them, so each object goes once, under the first version that has it. From here on, what until 2026-12-27
  // stayed behind: it goes last, for it may be all that is left in a bucket that was closed since.
  plainKind(skillFiles, skillFiles.size, {
    kept: (orgId) => and(eq(skillFiles.orgId, orgId), isNotNull(skillFiles.blobKey)),
    next: async (db, where, limit) =>
      (
        await db
          .selectDistinctOn([skillFiles.storageConfigId, skillFiles.blobKey])
          .from(skillFiles)
          .where(where)
          .orderBy(asc(skillFiles.storageConfigId), asc(skillFiles.blobKey), asc(skillFiles.version))
          .limit(limit)
      ).map((file) => ({
        ...file,
        blobKey: file.blobKey as string,
        contentType: file.mime,
        name: (once) => `skills/${file.skillId}/v${file.version}-${once}/${file.path}`,
        rows: eq(skillFiles.skillId, file.skillId),
      })),
    sideBySide: SMALL_AT_A_TIME,
    leavesLost: true,
  }),
  // The Drive's trash, and what the apps deleted, until nobody can restore it any more.
  plainKind(artifactVersions, UNCOUNTED, {
    ...{ ...drive, which: isInTrash(artifactVersions.artifactId) },
    leavesLost: true,
  }),
  plainKind(liveAssets, UNCOUNTED, { ...pictures, which: isInTrash(liveAssets.artifactId), leavesLost: true }),
  {
    table: getTableName(workspaceAppStoredFiles),
    left: async (db, orgId, target) => ({
      files: await db.$count(workspaceAppStoredFiles, deletedAppFilesNotAt(orgId, target)),
      bytes: 0,
    }),
    move: async (m) => {
      let after: string | undefined;
      await moveEach(
        m,
        async (limit) => {
          const { id, storageConfigId } = workspaceAppStoredFiles;
          const next = await m.db
            .select()
            .from(workspaceAppStoredFiles)
            .where(
              and(
                deletedAppFilesNotAt(m.orgId, m.to.storageConfigId),
                after ? gt(id, after) : undefined,
                isReachable(storageConfigId, m),
              ),
            )
            .orderBy(asc(id))
            .limit(limit);
          after = next.at(-1)?.id;
          return next;
        },
        async (file) => {
          if (m.lost.has(placeOf(file))) return false;
          try {
            return await moveAppFile(m, file);
          } catch (error) {
            if (await isGivenUp(m, file, error)) return false;
            throw error;
          }
        },
      );
    },
  },
];

/** One of the files its apps keep, or deleted. False: it went meanwhile. */
async function moveAppFile(m: StorageMove, file: typeof workspaceAppStoredFiles.$inferSelect): Promise<boolean> {
  const source = await m.blobs.forConfig(m.orgId, file.storageConfigId);
  const { prefix, storageConfigId } = m.to;
  const to = { prefix, storageConfigId, partSize: uploadPartBytes(file.size) };
  return relocateAppFile(m.db, file, to, (key, beat) =>
    copyObject(source, file.blobKey, m.to.store, key, file, async (uploadId) => {
      await beat(uploadId);
      await m.beat();
    }),
  );
}

/** What a move waits for, as the apps say it. */
export type StorageMoveWait = "uploads" | "recordings" | "computers";

interface PassingKind {
  table: string;
  is: StorageMoveWait;
  /** The ones a move waits for: they end by themselves, and what they become is then moved with the rest. */
  standing(orgId: string): SQL | undefined;
  /** What they are to take of the storage. */
  bytes?: SQLWrapper;
}

/** For how long a recording that stopped is waited for: its link takes the video for an hour. */
const RECORDING_ARRIVES_MS = 24 * 60 * 60_000;

/** The one that may take the longest first: it is what people are told of. */
export const PASSING_KINDS: readonly PassingKind[] = [
  // An upload in parts (ADR 0328): the store has its parts, and the app or the computer that sends them has its links. It
  // becomes a file of the Drive, or is given up a day after its last part (`sweepFileUploads`).
  {
    table: getTableName(fileUploads),
    is: "uploads",
    standing: (orgId) => and(eq(fileUploads.orgId, orgId), sql`${fileUploads.status} <> 'done'`),
    bytes: fileUploads.size,
  },
  // A call's recording on its way to the link the voice service was given. Once it is there it is a file of the Drive, whose
  // version says where, and nothing reads this row's place again.
  {
    table: getTableName(callRecordings),
    is: "recordings",
    standing: (orgId) =>
      and(
        eq(callRecordings.orgId, orgId),
        isNotNull(callRecordings.blobKey),
        sql`${callRecordings.state} in ('recording', 'processing')`,
        gt(
          sql`coalesce(${callRecordings.stoppedAt}, ${callRecordings.createdAt})`,
          sql`now() - ${RECORDING_ARRIVES_MS / 1000} * interval '1 second'`,
        ),
      ),
  },
  // A file of the Drive, a skill or an app that a computer is about to fetch, named again for minutes (`offerPull`).
  {
    table: getTableName(machineFilePulls),
    is: "computers",
    standing: (orgId) => and(eq(machineFilePulls.orgId, orgId), gt(machineFilePulls.expiresAt, sql`now()`)),
  },
];

/** What is on its way where new files went before. `waitsFor`: what of it takes the longest. */
export async function standingElsewhere(
  db: Database,
  orgId: string,
  target: string | null,
): Promise<StillThere & { waitsFor: StorageMoveWait | null }> {
  const all = { files: 0, bytes: 0, waitsFor: null as StorageMoveWait | null };
  for (const { table, is, standing, bytes } of PASSING_KINDS) {
    const rows = rowsOf<{ files: number; bytes: string }>(
      await db.execute(sql`select ${sumOf(bytes ?? sql`0`).files} as files, ${sumOf(bytes ?? sql`0`).bytes} as bytes
        from ${sql.identifier(table)} where ${and(standing(orgId), notKeptAt(sql.identifier("storage_config_id"), target))}`),
    );
    const files = rows[0]?.files ?? 0;
    if (files > 0) all.waitsFor ??= is;
    all.files += files;
    all.bytes += Number(rows[0]?.bytes ?? 0);
  }
  return all;
}

/** Whether something is kept on this server's storage under this key. */
export async function isKeptHere(db: Database, orgId: string, blobKey: string): Promise<boolean> {
  const named = [...new Set(KEPT_KINDS.map(({ table }) => table))].map(
    (table) => sql`select 1 from ${sql.identifier(table)}
      where org_id = ${orgId}::uuid and storage_config_id is null and blob_key = ${blobKey}`,
  );
  return rowsOf(await db.execute(sql`${sql.join(named, sql` union all `)} limit 1`)).length > 0;
}

/** Whether a computer has yet to fetch it from there. */
export async function isAwaitedHere(db: Database, orgId: string, blobKey: string): Promise<boolean> {
  const { storageConfigId, expiresAt } = machineFilePulls;
  const awaited = and(isNull(storageConfigId), eq(machineFilePulls.blobKey, blobKey), gt(expiresAt, sql`now()`));
  return (await db.$count(machineFilePulls, and(eq(machineFilePulls.orgId, orgId), awaited))) > 0;
}
