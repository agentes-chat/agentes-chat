/**
 * What becomes of a go-live somebody pressed (ADR 0403 §6, ADR 0404 §7), and who is told of one that failed after they
 * left the screen. A closed connection says nothing of what was read, so the screen that shows why says so itself, and
 * the inbox tells whoever pressed only of a failure that no screen has said that of a little later.
 */
import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, eq, isNotNull, isNull, lt, or, schema, sql, type Transaction } from "@agenteschat/db";
import { publishListChanged } from "../events";
import { type NotificationDeps, notify, resolveNotifications } from "../notifications";
import { getMembership } from "../organizations";
import { redactCredentials } from "../tool-detail";
import type { AppRef } from "./database/records";
import { type InSourceDeps, inSource } from "./in-source";
import { settleShape } from "./migrations";
import type { AppNotLive } from "./publish";
import { appLevelSql, managesApp } from "./seen";
import { isRowHeld } from "./standing";
import { resolveOthers, untold } from "./telling";
import { type AppVersion, isAfter } from "./versions";
import { withoutAddresses } from "./webhooks/address";

const { workspaceAppGoLives, workspaceApps, workspaceAppVersions } = schema;
type GoLiveRow = typeof workspaceAppGoLives.$inferSelect;
const KIND = "workspace_app_update";
const groupOf = (appId: string, id = "") => `app-live:${appId}:${id}`;

/** How long a screen has to say that it showed why, before the inbox does. */
const READ_WITHIN_MS = 2 * 60_000;
/** A server that said nothing for this long is gone, and what it was making live with it. */
const QUIET_MS = 2 * 60_000;
const SAYS_SO_MS = 30_000;

type Went = Pick<AppNotLive, "text" | "file"> & { why: string };

/** Why it isn't live, of what refused it: its code. Its words may quote the app's source. */
const refusedFor = (error: unknown): Went => {
  const code = (error as { code?: unknown } | null)?.code;
  return { why: typeof code === "string" && /^[a-z_]+\.[a-z_]+$/.test(code) ? code : "server", text: "" };
};

/**
 * Runs a go-live of a Version, and keeps beside the Version why it failed if it does. `tells`: who is told where no screen
 * shows it to them; null is whoever owns the app.
 */
export async function pressed(
  { db, pubsub }: { db: Database; pubsub?: PubSub },
  { id: versionId, orgId, appId }: AppVersion,
  tells: string | null,
  run: () => Promise<AppNotLive | null>,
): Promise<AppNotLive | null> {
  const id = Bun.randomUUIDv7();
  const runs = () => ({ runsUntil: new Date(Date.now() + QUIET_MS) });
  const fresh = { id, userId: tells, failedAt: null, why: null, text: null, file: null, readAt: null, toldAt: null };
  await db
    .insert(workspaceAppGoLives)
    .values({ versionId, orgId, appId, ...fresh, ...runs() })
    .onConflictDoUpdate({ target: workspaceAppGoLives.versionId, set: { ...fresh, ...runs() } });
  // Pressed again meanwhile, or live, it is another's row, or none.
  const change = (set: Partial<GoLiveRow>) =>
    db.update(workspaceAppGoLives).set(set).where(eq(workspaceAppGoLives.id, id));
  const failed = async ({ why, text, file }: Went) => {
    await change({
      ...{ failedAt: new Date(), why, file: file ?? null },
      text: text ? redactCredentials(withoutAddresses(text)) : null,
    });
    // Whoever still has its page open reads it there.
    if (pubsub) await publishListChanged(pubsub, orgId, "workspace_apps");
  };
  const saying = setInterval(() => void change(runs()).catch(() => {}), SAYS_SO_MS);
  try {
    const problem = await run();
    if (problem) await failed(problem);
    // Live already as it was pressed, nothing else took it away.
    else await db.delete(workspaceAppGoLives).where(eq(workspaceAppGoLives.id, id));
    return problem;
  } catch (error) {
    // Whoever asked hears why it isn't live, not why that couldn't be written down.
    await failed(refusedFor(error)).catch(() => {});
    throw error;
  } finally {
    clearInterval(saying);
  }
}

/** A Version is live: what was pressed of it, and of those before it, is over. The caller tells the inbox of the change. */
export async function goLivesOver(tx: Transaction, live: AppVersion): Promise<void> {
  const its = await tx
    .select({
      id: workspaceAppGoLives.id,
      number: workspaceAppVersions.number,
      rebuiltOf: workspaceAppVersions.rebuiltOf,
    })
    .from(workspaceAppGoLives)
    .innerJoin(workspaceAppVersions, eq(workspaceAppVersions.id, workspaceAppGoLives.versionId))
    .where(eq(workspaceAppGoLives.appId, live.appId));
  for (const one of its)
    if (!isAfter(one, live)) await tx.delete(workspaceAppGoLives).where(eq(workspaceAppGoLives.id, one.id));
}

/** Why the last go-live of a Version failed. */
export interface AppGoLiveFailure {
  /** `source`, `server` or `full` (`AppNotLive`), or the code of what refused it. */
  why: string;
  /** What the database said, for whoever wrote the source. Empty: `why` is all there is. */
  text: string;
  file?: string;
  at: Date;
  /** It is the reader's to hear of, and no screen of theirs has shown it yet. */
  unread: boolean;
}

/** Who hears of it: whoever pressed or, where an agent did it, the app's owner. */
const hears = ({ userId }: GoLiveRow, ownerUserId: string | null) => userId ?? ownerUserId;

export async function goLiveFailure(
  deps: InSourceDeps,
  version: AppVersion,
  reader: { userId: string; ownerUserId: string | null },
): Promise<AppGoLiveFailure | null> {
  const [row] = await deps.db
    .select()
    .from(workspaceAppGoLives)
    .where(and(eq(workspaceAppGoLives.versionId, version.id), isNotNull(workspaceAppGoLives.failedAt)));
  if (!row?.failedAt || !row.why) return null;
  const [text = ""] = await inSource(deps, version, [row.text ?? ""]);
  return {
    ...{ why: row.why, text, at: row.failedAt },
    ...(row.file && { file: row.file }),
    unread: row.readAt === null && hears(row, reader.ownerUserId) === reader.userId,
  };
}

/** A screen showed this person why a Version isn't live. Somebody else's stays unread. */
export async function goLiveFailureRead(
  db: Database,
  version: AppVersion,
  { userId, ownerUserId }: { userId: string; ownerUserId: string | null },
): Promise<void> {
  await db
    .update(workspaceAppGoLives)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(workspaceAppGoLives.versionId, version.id),
        isNotNull(workspaceAppGoLives.failedAt),
        isNull(workspaceAppGoLives.readAt),
        userId === ownerUserId
          ? or(eq(workspaceAppGoLives.userId, userId), isNull(workspaceAppGoLives.userId))
          : eq(workspaceAppGoLives.userId, userId),
      ),
    );
}

/** Failed a while ago, and no screen said that it was read. */
const isDue = (now: Date) =>
  and(isNull(workspaceAppGoLives.readAt), lt(workspaceAppGoLives.failedAt, new Date(now.getTime() - READ_WITHIN_MS)));

/**
 * Makes the inboxes say which Versions of an app didn't go live, and nothing of one that is live since or came before one
 * that is. Whoever can't open the app any more is told nothing. Asking again does no more.
 */
export async function tellOfGoLives(deps: NotificationDeps, { id, orgId }: AppRef): Promise<void> {
  const { db } = deps;
  const [app] = await db.select().from(workspaceApps).where(eq(workspaceApps.id, id));
  const rows =
    app && !app.archivedAt && !isRowHeld(app)
      ? await db
          .select({ row: workspaceAppGoLives, version: workspaceAppVersions.number })
          .from(workspaceAppGoLives)
          .innerJoin(workspaceAppVersions, eq(workspaceAppVersions.id, workspaceAppGoLives.versionId))
          .where(
            and(
              eq(workspaceAppGoLives.appId, id),
              or(isNotNull(workspaceAppGoLives.toldAt), isDue(deps.now?.() ?? new Date())),
            ),
          )
      : [];
  const theirs = [];
  for (const { row, version } of rows) {
    const userId = hears(row, app?.ownerUserId ?? null);
    if (userId && (await opensVersions(db, { id, orgId }, userId)))
      theirs.push({ id: row.id, version, groupKey: groupOf(id, row.id), people: [userId] });
  }
  await resolveOthers(deps, orgId, KIND, groupOf(id), theirs);
  for (const { id: goLive, version, groupKey, people } of theirs) {
    await notify(deps, {
      ...{ orgId, kind: KIND, groupKey, waiting: true },
      userIds: await untold(db, orgId, groupKey, people),
      source: { workspaceAppId: id, label: app?.name },
      latest: { title: app?.name, statusTo: "not_live", version },
    });
    const [stands] = await db
      .update(workspaceAppGoLives)
      .set({ toldAt: sql`coalesce(${workspaceAppGoLives.toldAt}, now())` })
      .where(eq(workspaceAppGoLives.id, goLive))
      .returning({ id: workspaceAppGoLives.id });
    // It went live, or was pressed again, as this was being told.
    if (!stands) await resolveNotifications(deps, orgId, { kind: KIND, groupKey });
  }
}

/** Whether they read what an app's Versions are. */
async function opensVersions(db: Database, { id, orgId }: AppRef, userId: string): Promise<boolean> {
  const membership = await getMembership(db, userId, orgId);
  if (!membership) return false;
  const [app] = await db
    .select({ ownerUserId: workspaceApps.ownerUserId, level: appLevelSql(userId) })
    .from(workspaceApps)
    .where(eq(workspaceApps.id, id));
  return app !== undefined && (app.level === "edit" || managesApp(membership, userId, app.ownerUserId));
}

/**
 * Each minute: ends what a server that is gone left, live where its App migrations were kept, and tells of what failed
 * and nobody read. `failed` hears of an app it didn't work for.
 */
export async function sweepGoLives(
  deps: NotificationDeps & { db: Database },
  failed: (appId: string, error: unknown) => void,
): Promise<void> {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const open = and(isNull(workspaceAppGoLives.readAt), isNull(workspaceAppGoLives.toldAt));
  const left = await db
    .select()
    .from(workspaceAppGoLives)
    .where(and(open, isNull(workspaceAppGoLives.failedAt), lt(workspaceAppGoLives.runsUntil, now)));
  for (const { id, appId, orgId, runsUntil } of left)
    try {
      await settleShape(db, { id: appId, orgId });
      await db
        .update(workspaceAppGoLives)
        .set({ failedAt: now, why: "server" })
        .where(
          and(
            eq(workspaceAppGoLives.id, id),
            eq(workspaceAppGoLives.runsUntil, runsUntil),
            isNull(workspaceAppGoLives.failedAt),
          ),
        );
    } catch (error) {
      failed(appId, error);
    }
  const due = await db
    .selectDistinct({ id: workspaceAppGoLives.appId, orgId: workspaceAppGoLives.orgId })
    .from(workspaceAppGoLives)
    .where(and(open, isDue(now)));
  for (const app of due) await tellOfGoLives(deps, app).catch((error) => failed(app.id, error));
}
