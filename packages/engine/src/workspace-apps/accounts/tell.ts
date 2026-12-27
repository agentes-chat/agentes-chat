/**
 * Telling whoever connected an account that it needs reconnecting (ADR 0408 §7), once each time, and nobody once it is over.
 * One whose certificate is about to end is told of beside it (`ending.ts`).
 */
import { and, desc, eq, isNotNull, ne, schema } from "@agenteschat/db";
import { adminsOf } from "../../notification-producers";
import { type NotificationLatest, type NotificationSource, notify, rewriteNotification } from "../../notifications";
import { getMembership } from "../../organizations";
import type { AppRef } from "../database/records";
import { appLevelSql } from "../seen";
import type { AppStateDeps } from "../states";
import { lastTold, resolveOthers, tellSince, untold } from "../telling";
import { type AppVersion, versionOf } from "../versions";
import { isHeld } from "./approved";
import { tellOfEnding } from "./ending";
import { awaitingAnswers, awaitingYes } from "./own";

const { workspaceAppAccounts: accounts, workspaceApps, workspaceAppVersions } = schema;

/** As `latest.reason`, beside the words of `ACCOUNT_BREAKS`: it would go to a host its person hasn't agreed to. */
const NEW_HOST = "new_host";
/** Its code would read more of it than they agreed to. */
const NEW_FIELD = "new_field";
/** And: the app asks for another account of someone whose work goes on without them (ADR 0409 §8), or for what they see. */
const NEW_ACCOUNT = "new_account";
const NEW_VIEW = "new_view";

const KIND = "workspace_app_account";
/** Where it opens, beside the app: what the person lends in their settings, or a page of the app. */
type Where = Pick<NotificationSource, "own" | "appHandle" | "appRoute">;
interface Told {
  account: string;
  where: Where;
  reason: string;
  groupKey: string;
  people: string[];
}
/** What one person is told of a collection: which of its accounts, and when the last of them broke. */
interface Collection extends Told {
  userId: string;
  newest: Date;
  keys: string[];
}
/** One question for each person, however many accounts are theirs. */
function cached<T>(ask: (userId: string) => Promise<T>): (userId: string) => Promise<T> {
  const asked = new Map<string, Promise<T>>();
  return (userId) => {
    const found = asked.get(userId) ?? ask(userId);
    asked.set(userId, found);
    return found;
  };
}

const accountGroup = (appId: string, rest = "") => `app-account:${appId}:${rest}`;

export async function tellOfAccounts(deps: AppStateDeps, { id, orgId }: AppRef): Promise<void> {
  const { db } = deps;
  const [app] = await db.select().from(workspaceApps).where(eq(workspaceApps.id, id));
  // One that a person said the app may hold, and hasn't signed in to yet, never worked: the app's page asks.
  const isDead = and(isNotNull(accounts.broken), ne(accounts.broken, "unpaired"));
  const broken =
    app && !app.archivedAt
      ? await db
          .select()
          .from(accounts)
          .where(and(eq(accounts.appId, id), isDead))
          .orderBy(desc(accounts.brokenAt), accounts.id)
      : [];
  // Only what somebody lent while away waits on them where they are not (ADR 0408 §7): the page says it to anyone else.
  const [live] =
    app?.liveVersionId && !app.archivedAt
      ? await db.select().from(workspaceAppVersions).where(eq(workspaceAppVersions.id, app.liveVersionId))
      : [];
  const asking: Pick<AppVersion["declaration"], "accounts" | "lentView"> = live
    ? versionOf(live).declaration
    : { accounts: {} };
  const declared = asking.accounts;
  /** The page of the app where one that it holds itself is signed in to. */
  const pageOf = (name: string): Where | null => {
    const one = Object.hasOwn(declared, name) ? declared[name] : undefined;
    return one && isHeld(one) && app ? { appHandle: app.handle, appRoute: one.reconnectAt } : null;
  };
  const opensIt = cached(async (userId: string) => {
    const [found] = await db
      .select({ level: appLevelSql(userId) })
      .from(workspaceApps)
      .where(eq(workspaceApps.id, id));
    return !!found?.level;
  });
  const isMember = cached(async (userId: string) => (await getMembership(db, userId, orgId)) !== null);
  const managers = cached(() => adminsOf(deps, orgId, "manage_apps"));
  /** Whose own it is, and nobody else of what they lent. Of a shared one whoever connected it, else the app's owner, else whoever manages the workspace's apps. */
  const tellsWhom = async (one: (typeof broken)[number]): Promise<{ where: Where; people: string[] }> => {
    const { account, personUserId, connectedByUserId } = one;
    const page = pageOf(account);
    if (personUserId)
      return { where: page ?? { own: true }, people: (await isMember(personUserId)) ? [personUserId] : [] };
    for (const one of [connectedByUserId, app?.ownerUserId ?? null])
      if (one && (await isMember(one)) && (!page || (await opensIt(one)))) return { where: page ?? {}, people: [one] };
    return { where: {}, people: await managers("") };
  };
  const now: Told[] = [];
  /** Of a collection there is one notice for a person, whatever became of its accounts at once. */
  const collections = new Map<string, Collection>();
  for (const one of broken) {
    const { where, people } = await tellsWhom(one);
    const reason = one.broken as string;
    if (one.key === "")
      now.push({
        account: one.account,
        where,
        reason,
        groupKey: accountGroup(id, `${one.id}:${one.revision}`),
        people,
      });
    else
      for (const userId of people) {
        // Several may stand by one name, a person's own and the one the workspace shares: each is a notice of its own.
        const groupKey = accountGroup(id, `all:${one.personUserId ? "own:" : ""}${one.account}`);
        const its = collections.get(`${userId} ${groupKey}`);
        // The newest is first.
        if (its) its.keys.push(one.key);
        else
          collections.set(`${userId} ${groupKey}`, {
            ...{ account: one.account, where, reason, groupKey, userId, people: [userId] },
            ...{ newest: one.brokenAt ?? new Date(), keys: [one.connectedAs ?? one.key] },
          });
      }
  }
  for (const { account, person, since, hosts, fields } of await awaitingYes(db, id, declared)) {
    // Both are asked on one card. Without the fields nothing of it is used at all.
    const reason = fields.length > 0 ? NEW_FIELD : NEW_HOST;
    now.push({
      account,
      where: { own: true },
      reason,
      groupKey: accountGroup(
        id,
        `own:${account}:${since.getTime()}:${reason}:${[...fields, ...hosts].sort().join(" ")}`,
      ),
      people: [person],
    });
  }
  for (const { account, people } of await awaitingAnswers(db, id, asking))
    now.push({
      account: account ?? "",
      where: { appHandle: app?.handle },
      reason: account === null ? NEW_VIEW : NEW_ACCOUNT,
      groupKey: accountGroup(id, account === null ? NEW_VIEW : `${NEW_ACCOUNT}:${account}`),
      people,
    });
  await resolveOthers(deps, orgId, KIND, accountGroup(id), [...now, ...collections.values()]);
  await tellOfEnding(deps, { id, orgId }, app && !app.archivedAt ? app.name : null, tellsWhom);
  if (!app) return;
  for (const { account, where, reason, groupKey, people } of now)
    await notify(deps, {
      orgId,
      userIds: await untold(db, orgId, groupKey, people),
      kind: KIND,
      groupKey,
      waiting: true,
      source: { workspaceAppId: id, label: app.name, ...where },
      latest: { title: account, reason },
    });
  for (const one of collections.values()) await tellOfCollection(deps, app, one);
}

/** Has a person's notice of a collection say how many of it need reconnecting now, unread again where one more does. */
async function tellOfCollection(
  deps: AppStateDeps,
  { id, orgId, name }: typeof workspaceApps.$inferSelect,
  { account, where, reason, groupKey, userId, newest, keys }: Collection,
): Promise<void> {
  const source = { workspaceAppId: id, label: name, ...where };
  const latest: NotificationLatest = {
    ...{ title: account, reason, accounts: keys.length },
    ...(keys.length === 1 ? { accountKey: keys[0] } : {}),
  };
  const open = await lastTold(deps.db, orgId, KIND, groupKey, userId);
  if (!open || open.doneAt)
    return tellSince(deps, { orgId, userId, kind: KIND, groupKey, newest, waiting: true, source, latest });
  const unread = newest > open.updatedAt;
  const said = open.latest as NotificationLatest;
  if (unread || said.accounts !== keys.length || said.accountKey !== latest.accountKey)
    await rewriteNotification(deps, open.id, { count: 1, source, latest, unread });
}
