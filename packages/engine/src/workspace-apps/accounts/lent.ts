/** What the workspace's apps hold of one person, for their own settings (ADR 0409 §8). Nobody else reads it. */
import { and, asc, count, type Database, eq, inArray, isNotNull, isNull, or, schema, sql } from "@agenteschat/db";
import { requirePermission } from "../../organizations";
import { areAppsOn } from "../../tools/scopes";
import { isThereSql, seesAppSql } from "../seen";
import { accountOf, holdsSql, itsAnswer } from "./own";

const {
  workspaceAppAccounts: accounts,
  workspaceAppLending: lending,
  workspaceAppNoticePeople: people,
  workspaceApps,
  workspaceAppViews: views,
} = schema;

export interface LentAccount {
  account: string;
  away: boolean;
  needsReconnect: boolean;
  /** Of a collection, how many of theirs there are. Null: there is one. */
  many: number | null;
}
export interface LentApp {
  app: { id: string; handle: string; name: string };
  archived: boolean;
  /** It isn't open to them any more, and is listed for what it read in their name until then. */
  closed: boolean;
  muted: boolean;
  /** Their own accounts it was lent. */
  accounts: LentAccount[];
  /** What they see of the workspace, where they lend it. */
  view: { away: boolean } | null;
}

/** Every app that is open to them, and one that is Archived or closed to them for as long as it holds something of theirs. */
export async function listLentApps(
  db: Database,
  { orgId, userId }: { orgId: string; userId: string },
): Promise<LentApp[]> {
  await requirePermission(db, userId, orgId, "read");
  if (!areAppsOn()) return [];
  const isOpen = seesAppSql(userId);
  const apps = await db
    .select({ app: workspaceApps, mutedAt: people.mutedAt, isOpen })
    .from(workspaceApps)
    .leftJoin(people, and(eq(people.appId, workspaceApps.id), eq(people.userId, userId), isNotNull(people.mutedAt)))
    .where(
      and(
        ...[eq(workspaceApps.orgId, orgId), isThereSql],
        or(and(isOpen, isNull(workspaceApps.archivedAt)), holdsSql(sql`${workspaceApps.id}`, userId)),
      ),
    )
    .orderBy(asc(sql`lower(${workspaceApps.name})`), asc(workspaceApps.id));
  const ids = apps.map(({ app }) => app.id);
  if (ids.length === 0) return [];
  const [lent, seen] = await Promise.all([
    db
      .select({
        ...{ appId: lending.appId, what: lending.what, away: lending.away },
        total: count(accounts.id),
        broken: count(accounts.broken),
        one: sql<boolean>`coalesce(bool_or(${accounts.key} = ''), false)`,
      })
      .from(lending)
      .leftJoin(accounts, itsAnswer)
      .where(and(inArray(lending.appId, ids), eq(lending.userId, userId), isNotNull(lending.away)))
      .groupBy(lending.appId, lending.what, lending.away)
      .orderBy(asc(lending.what)),
    db
      .select()
      .from(views)
      .where(and(inArray(views.appId, ids), eq(views.userId, userId))),
  ]);
  return apps.map(({ app: { id, handle, name, archivedAt }, mutedAt, isOpen }) => ({
    app: { id, handle, name },
    archived: archivedAt !== null,
    closed: !isOpen,
    muted: mutedAt !== null,
    accounts: lent.flatMap(({ appId, what, away, total, broken, one }): LentAccount[] =>
      appId === id
        ? [
            {
              ...{ account: accountOf(what), away: away === true, needsReconnect: broken > 0 },
              many: one && total === 1 ? null : total,
            },
          ]
        : [],
    ),
    view: seen.flatMap(({ appId, away }) => (appId === id ? [{ away }] : []))[0] ?? null,
  }));
}
