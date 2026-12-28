/** The later look at the storage a workspace's finished move left (`lookAgain` in `storage.ts`, ADR 0019). */
import { desc, type Executor, eq, schema } from "@agenteschat/db";
import { enqueue } from "./outbox";

const { storageMigrations } = schema;

export const MOVE_LOOK_JOB = "storage.look_again";

/**
 * Something came back out of a trash, which a move leaves where it is: `from` are the storages it is in. Has the last move,
 * where it is over, take it along.
 */
export async function lookForRestored(db: Executor, orgId: string, from: (string | null)[]): Promise<void> {
  const [last] = await db
    .select()
    .from(storageMigrations)
    .where(eq(storageMigrations.orgId, orgId))
    .orderBy(desc(storageMigrations.createdAt))
    .limit(1);
  if (last?.status !== "done" || from.every((place) => place === last.toStorageConfigId)) return;
  await enqueue(db, { orgId, kind: MOVE_LOOK_JOB, payload: { migrationId: last.id } });
}
