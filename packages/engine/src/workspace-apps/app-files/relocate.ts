/** An app's files on their way to where the workspace keeps new ones (`storage.migrate`, ADR 0019). */
import { APP_FILE_OLD_BYTES_MS, APP_FILE_WRITING_MS } from "@agenteschat/adapters";
import { and, type Database, eq, gt, isNotNull, or, schema, sql } from "@agenteschat/db";
import { notKeptAt } from "../../blob-copy";
import { count, isLive, keyOf, lockTotals, type StoredFile } from "./records";

const { workspaceAppStoredFiles: files } = schema;

/** The files its apps keep that aren't where new ones go. `target`: null is this server's storage. */
export const appFilesNotAt = (orgId: string, target: string | null) =>
  and(notAt(orgId, target), sql`${files.state} = 'live'`);
/** The ones the apps deleted that can still be restored (ADR 0415 §10). */
export const deletedAppFilesNotAt = (orgId: string, target: string | null) => and(notAt(orgId, target), isDeleted());
const isDeleted = () => and(sql`${files.state} = 'deleted'`, gt(files.dropAfter, sql`now()`));
const notAt = (orgId: string, target: string | null) =>
  and(eq(files.orgId, orgId), isNotNull(files.appId), notKeptAt(files.storageConfigId, target));

/** Whether one of its apps' files is being written where new ones went before: it is kept there once its last byte came. */
export async function isWritingElsewhere(db: Database, orgId: string, target: string | null): Promise<boolean> {
  const since = new Date(Date.now() - APP_FILE_WRITING_MS);
  const [one] = await db
    .select({ id: files.id })
    .from(files)
    .where(and(notAt(orgId, target), sql`${files.state} = 'writing'`, gt(files.beatAt, since)))
    .limit(1);
  return one !== undefined;
}

/**
 * Has one kept elsewhere from now on: `copy` puts its bytes at the key it is given. The copy is a file on its way until it
 * takes the place of the one it was made of, so what a server that ended leaves is swept as any other. One that nobody
 * can have any more by then stays as it is, and the answer is false. `beat`: a part of it is there, of the upload it
 * names, so that the sweep finds it.
 */
export async function relocateAppFile(
  db: Database,
  { id: from, ...file }: StoredFile,
  to: { prefix: string; storageConfigId: string | null; partSize: number },
  copy: (key: string, beat: (storeUploadId: string) => Promise<unknown>) => Promise<void>,
): Promise<boolean> {
  const id = Bun.randomUUIDv7();
  const { prefix, ...where } = to;
  const app = { id: file.appId as string, orgId: file.orgId };
  const its = {
    ...file,
    ...where,
    id,
    blobKey: keyOf(prefix, app, id),
    ...{ storeUploadId: null, dropAfter: null, deletedAt: null },
  };
  await db.insert(files).values({ ...its, state: "writing", beatAt: new Date() });
  const drop = () =>
    db.update(files).set({ state: "dropped", dropAfter: new Date(), words: null }).where(eq(files.id, id));
  try {
    await copy(its.blobKey, (storeUploadId) =>
      db.update(files).set({ beatAt: new Date(), storeUploadId }).where(eq(files.id, id)),
    );
  } catch (error) {
    await drop();
    throw error;
  }
  return db.transaction(async (tx) => {
    await lockTotals(tx, app);
    const isStill = eq(files.id, from);
    const isCopied = and(eq(files.id, id), sql`${files.state} = 'writing'`);
    const swept = () => new Error("the copy of an app's file was swept before it was done");
    const [now] = await tx
      .select({ state: files.state })
      .from(files)
      .where(and(isStill, or(isLive, isDeleted())))
      .for("update");
    if (!now) {
      await tx.update(files).set({ state: "dropped", dropAfter: new Date(), words: null }).where(eq(files.id, id));
      return false;
    }
    if (now.state === "deleted") {
      // It keeps its row, by which somebody may be about to restore it, and what was written for the copy takes the old bytes.
      const [made] =
        file.storageConfigId === null
          ? await tx
              .update(files)
              .set({
                ...{ state: "dropped", dropAfter: new Date(Date.now() + APP_FILE_OLD_BYTES_MS), words: null },
                ...{ storageConfigId: null, blobKey: file.blobKey, partSize: file.partSize, storeUploadId: null },
              })
              .where(isCopied)
              .returning({ id: files.id })
          : await tx.delete(files).where(isCopied).returning({ id: files.id });
      if (!made) throw swept();
      await tx
        .update(files)
        .set({ ...where, blobKey: its.blobKey, storeUploadId: null })
        .where(isStill);
      return true;
    }
    const [old] =
      file.storageConfigId === null
        ? await tx
            .update(files)
            .set({ state: "dropped", dropAfter: new Date(Date.now() + APP_FILE_OLD_BYTES_MS), words: null })
            .where(isStill)
            .returning()
        : // A workspace's own bucket is theirs, and what was in it stays there.
          await tx.delete(files).where(isStill).returning();
    const [made] = await tx
      .update(files)
      .set({ state: "live", path: old?.path })
      .where(isCopied)
      .returning({ id: files.id });
    if (!made) throw swept();
    const own = (to.storageConfigId === null ? 0 : file.size) - (file.storageConfigId === null ? 0 : file.size);
    await count(tx, app, { files: 0, platform: -own, own });
    return true;
  });
}
