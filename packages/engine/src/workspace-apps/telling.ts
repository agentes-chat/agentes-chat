/** Keeping the inboxes of whoever looks after an app at what stands of it now, whatever that is (ADR 0401 §7, ADR 0408 §7). */
import { and, desc, type Executor, eq, inArray, isNotNull, isNull, like, schema, sql } from "@agenteschat/db";
import { type NotificationKind, type NotifyInput, notify, resolveNotifications } from "../notifications";

const { notifications } = schema;

/**
 * Those of `userIds` this notice is for now: not whoever has it, nor whoever put it away. One that was taken from them
 * as the app was archived, or as they stopped looking after it, is told again.
 */
export async function untold(
  db: Executor,
  orgId: string,
  groupKey: string,
  userIds: readonly string[],
): Promise<string[]> {
  if (userIds.length === 0) return [];
  const its = and(eq(notifications.orgId, orgId), eq(notifications.groupKey, groupKey));
  await db
    .delete(notifications)
    .where(
      and(
        its,
        inArray(notifications.userId, [...userIds]),
        isNotNull(notifications.doneAt),
        eq(notifications.doneByUser, false),
      ),
    );
  const told = await db.select({ userId: notifications.userId }).from(notifications).where(its);
  return userIds.filter((id) => !told.some(({ userId }) => userId === id));
}

/**
 * Takes from the inboxes every notice of this kind whose group begins with `prefix` and is none of these, for these
 * people. Open rows are found by kind and group (`notifications_open_kind_idx`): without the kind, all of them are read.
 */
export async function resolveOthers(
  deps: Parameters<typeof resolveNotifications>[0] & { db: Executor },
  orgId: string,
  kind: NotificationKind,
  prefix: string,
  stay: readonly { groupKey: string; people: readonly string[] }[],
) {
  const open = await deps.db
    .select({ id: notifications.id, userId: notifications.userId, groupKey: notifications.groupKey })
    .from(notifications)
    .where(
      and(
        eq(notifications.orgId, orgId),
        eq(notifications.kind, kind),
        like(notifications.groupKey, `${prefix}%`),
        isNull(notifications.doneAt),
      ),
    );
  const over = open.filter(
    (one) => !stay.some(({ groupKey, people }) => groupKey === groupOf(one.groupKey) && people.includes(one.userId)),
  );
  await resolveNotifications(deps, orgId, { ids: over.map(({ id }) => id) });
}

/*
 * A notice of several things that come one after another is told again as more come, once it was put away or is over. Each
 * telling has a key of its own, its group's and when the newest of them came, so that two servers that look at once tell
 * it once.
 */
const SINCE = "@";
const groupOf = (key: string) => key.split(SINCE)[0] as string;

/** What this person was last told of the group. */
export async function lastTold(db: Executor, orgId: string, kind: NotificationKind, groupKey: string, userId: string) {
  const [row] = await db
    .select()
    .from(notifications)
    .where(
      and(
        ...[eq(notifications.orgId, orgId), eq(notifications.userId, userId), eq(notifications.kind, kind)],
        like(notifications.groupKey, `${groupKey}${SINCE}%`),
      ),
    )
    .orderBy(desc(notifications.createdAt))
    .limit(1);
  return row ?? null;
}

/** Tells this person of the group as it is since `newest` came. Nothing, where they have that or put it away since. */
export async function tellSince(
  deps: Parameters<typeof notify>[0],
  { userId, groupKey, newest, ...told }: Omit<NotifyInput, "userIds"> & { userId: string; newest: Date },
): Promise<void> {
  const last = await lastTold(deps.db, told.orgId, told.kind, groupKey, userId);
  if (last?.doneByUser && last.doneAt && last.doneAt >= newest) return;
  const key = `${groupKey}${SINCE}${newest.getTime()}`;
  await notify(deps, { ...told, groupKey: key, userIds: await untold(deps.db, told.orgId, key, [userId]) });
}

/** Those of `userIds` who put this notice away with nothing more Halted since. */
export async function putAwaySince(db: Executor, orgId: string, groupKey: string, userIds: string[], newest: Date) {
  if (userIds.length === 0) return new Set<string>();
  const rows = await db
    .selectDistinct({ userId: notifications.userId })
    .from(notifications)
    .where(
      and(
        eq(notifications.orgId, orgId),
        eq(notifications.groupKey, groupKey),
        inArray(notifications.userId, userIds),
        notifications.doneByUser,
        sql`${notifications.doneAt} >= ${newest.toISOString()}::timestamptz`,
      ),
    );
  return new Set(rows.map(({ userId }) => userId));
}
