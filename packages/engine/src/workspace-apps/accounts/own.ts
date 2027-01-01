/**
 * A person's own App account (ADR 0408 §7, ADR 0409 §8): whose a call may use, asked anew at each use, what an app asks of
 * a person and they answered, and what ends it. How one is lent and taken back is `connect.ts`. "While I use it": in a call
 * that person is behind. "Also when I'm away": also in what nobody is behind, where the app's code names them. One
 * person's is never used in another's call, whatever its level.
 */
import { type AppCaller, type AppFailure, hostTakesIn } from "@agenteschat/adapters";
import {
  and,
  asc,
  type Database,
  type Executor,
  eq,
  inArray,
  isNotNull,
  isNull,
  type SQL,
  schema,
  sql,
  type Transaction,
} from "@agenteschat/db";
import { recordAudit } from "../../audit";
import { holdAppsOf, noteChange } from "../account-changes/state";
import { enqueueAppChanged } from "../database/changes";
import type { AppRef } from "../database/records";
import { appLevelSql, isThereSql, lendsNowSql } from "../seen";
import type { AppPauseReason } from "../standing";
import type { AppVersion } from "../versions";
import { declaredView, isViewApproved } from "../views/approved";
import {
  accountsToApprove,
  approvedAccounts,
  approvedOf,
  type DeclaredAccount,
  declaredAccounts,
  isHeld,
  isOwn,
  isServed,
  readsOf,
} from "./approved";

const {
  workspaceAppAccountReach: reach,
  workspaceAppAccounts: accounts,
  workspaceAppLending: lending,
  workspaceApps,
  workspaceAppViews: views,
  workspaceAppViewReads: viewReads,
} = schema;
type Declared = AppVersion["declaration"]["accounts"];

/** The names of the accounts each person connects for themselves. */
export const ownNames = (declared: Declared) =>
  Object.entries(declared).flatMap(([name, one]) => (isOwn(one) ? [name] : []));

/* Whose a call may use. */

/** The person behind a call, as it runs: one who looks at a page, or whom an agent works for. Null: nobody is there. */
export const presentIn = ({ via, person }: AppCaller): string | null =>
  via === "page" || via === "agent" ? (person?.id ?? null) : null;
/**
 * Whose own account `get` means. With a person behind the call it is theirs and no other's. With nobody it is the person
 * the code names, or the one what runs was started by. Null: nobody's.
 */
export function whoseOwn(caller: AppCaller, named: string | undefined): string | null {
  const present = presentIn(caller);
  if (present) return named === undefined || named === present ? present : null;
  return named ?? caller.person?.id ?? null;
}

/**
 * Over a row of `workspace_app_accounts`: whether the app may be lent it now by whoever's own it is. A member whose account
 * is in use (ADR 0414 §5), and whom the app is open to. What isn't so now may be so again, and nothing is removed for it here.
 */
export const isLentNowSql = (): SQL<boolean> =>
  lendsNowSql({
    orgId: sql`workspace_app_accounts.org_id`,
    person: sql`workspace_app_accounts.person_user_id`,
    appId: sql`workspace_app_accounts.app_id`,
  });

/** What a person agreed to of an account of theirs, once for all they have by its name (ADR 0408 §7). */
export interface AccountYes {
  /** They lend it also while they are away. */
  away: boolean;
  /** It goes to these alone, and its code reads these fields. */
  agreedHosts: string[];
  agreedFields: string[];
}
/** The yes as an answer of theirs has it. Null: they don't lend it. */
export const yesOf = (row: Pick<typeof lending.$inferSelect, "away" | "agreedHosts" | "agreedFields"> | null) =>
  row && row.away !== null
    ? ({ away: row.away, agreedHosts: row.agreedHosts, agreedFields: row.agreedFields } satisfies AccountYes)
    : null;
/** Joins an account to the answer of whoever's own it is. */
export const itsAnswer = and(
  eq(lending.appId, accounts.appId),
  eq(lending.userId, accounts.personUserId),
  eq(lending.what, sql`'account:' || ${accounts.account}`),
);
const lendsAnswerSql = lendsNowSql({
  orgId: sql`workspace_app_lending.org_id`,
  person: sql`workspace_app_lending.user_id`,
  appId: sql`workspace_app_lending.app_id`,
});
/** Over the answers: the yes stands, for a call like this one, and the app may be lent it now. */
const standsFor = (caller: AppCaller) =>
  and(presentIn(caller) ? isNotNull(lending.away) : eq(lending.away, true), lendsAnswerSql);
/** Over the accounts: whoever's own it is lends it for a call like this one. */
export const isLentFor = (caller: AppCaller): SQL =>
  sql`exists (select 1 from ${lending} where ${and(itsAnswer, standsFor(caller))})`;
/** Whether this person lends an account of theirs for a call like this one. `lock`: it stands until the transaction ends. */
export async function isLentBy(
  db: Executor,
  { id }: Pick<AppRef, "id">,
  caller: AppCaller,
  { account, person }: { account: string; person: string },
  { lock = false }: { lock?: boolean } = {},
): Promise<AccountYes | null> {
  const its = db
    .select()
    .from(lending)
    .where(
      and(
        ...[eq(lending.appId, id), eq(lending.userId, person), eq(lending.what, ownAccount(account))],
        standsFor(caller),
      ),
    );
  const [row] = await (lock ? its.for("share") : its);
  return yesOf(row ?? null);
}

const lendsViewSql = lendsNowSql({
  orgId: sql`workspace_app_views.org_id`,
  person: sql`workspace_app_views.user_id`,
  appId: sql`workspace_app_views.app_id`,
});

/** Whether whoever's own it is agreed that it goes to this host. */
export const agreesTo = (agreed: readonly string[], host: string) => agreed.some((mine) => hostTakesIn(mine, host));
/** The hosts it would go to that its person has yet to agree to: until then it goes to the others alone. */
export const newHosts = ({ hosts }: Pick<DeclaredAccount, "hosts">, { agreedHosts }: Pick<AccountYes, "agreedHosts">) =>
  hosts.filter((host) => !agreesTo(agreedHosts, host));

/** The fields its code would read that its person has yet to agree to: until then the app uses none of it. */
export const newFields = (one: Pick<DeclaredAccount, "fields">, { agreedFields }: Pick<AccountYes, "agreedFields">) =>
  readsOf(one).filter((field) => !agreedFields.includes(field));

/** The person this call would need it of hasn't lent it, not for this, or not any more. */
export const notLent = (account: string): AppFailure => ({
  code: "not_lent",
  what: account,
  reason: "account",
  retryable: false,
});

/* What was asked of a person, and what they answered. */

/** What a person lends, as a piece of the app's request names it: an account of theirs, or what they see (ADR 0409 §7). */
export const ownAccount = (account: string) => `account:${account}`;
export const accountOf = (what: string) => what.slice(ownAccount("").length);
export const VIEW = "view";

/** They were asked for these and answered, whatever they said. */
export async function noteAnswered(tx: Executor, { id, orgId }: AppRef, userId: string, asked: readonly string[]) {
  if (asked.length === 0) return;
  const rows = asked.map((what) => ({ orgId, appId: id, userId, what }));
  await tx
    .insert(lending)
    .values(rows)
    .onConflictDoNothing({ target: [lending.appId, lending.userId, lending.what] });
}
/** They lent one, or took it back: an answer as well. `takenBackAt` null: they lend it. `yes`: of an account, for what. */
export async function noteLent(
  tx: Executor,
  { id, orgId }: AppRef,
  userId: string,
  what: string,
  takenBackAt: Date | null,
  yes?: AccountYes,
): Promise<void> {
  const set = { takenBackAt, ...yes };
  // Lent anew, it is another answer: what is asked of them from then on is asked once more.
  const answeredAt = yes && {
    answeredAt: sql`case when ${lending.away} is null then now() else ${lending.answeredAt} end`,
  };
  await tx
    .insert(lending)
    .values({ orgId, appId: id, userId, what, ...set })
    .onConflictDoUpdate({ target: [lending.appId, lending.userId, lending.what], set: { ...set, ...answeredAt } });
}

/** What a person answered of one thing an app asked of them. */
export interface LendingAnswer {
  takenBackAt: Date | null;
  /** Of an account they lend: for what. */
  yes: AccountYes | null;
}
/** What they answered of an app, by what it asked of them. */
export async function answeredOf(db: Executor, appId: string, userId: string): Promise<Map<string, LendingAnswer>> {
  const rows = await db
    .select()
    .from(lending)
    .where(and(eq(lending.appId, appId), eq(lending.userId, userId)));
  return new Map(rows.map((row) => [row.what, { takenBackAt: row.takenBackAt, yes: yesOf(row) }]));
}

/** Why an app asks something of a person, the first that holds before the rest. */
export const APP_LENDING_WHY = ["needs_reconnect", "new_field", "new_host", "not_lent"] as const;
/** What an app asks of the person who opens it. */
export interface AppLendingAsk {
  /** `card`: before its page, for they were never asked for some of it. `strip`: over its page, on every visit. */
  shows: "card" | "strip";
  why: (typeof APP_LENDING_WHY)[number];
  /** Null: what they see of the workspace. */
  account: string | null;
}
type Asking = Pick<AppVersion["declaration"], "accounts" | "lentView">;
/** While one of these holds nobody can connect an account (ADR 0414 §2). */
const CLOSED: ReadonlySet<string> = new Set(["app_hold", "deleting", "workspace_hold"] satisfies AppPauseReason[]);

/** The own accounts a Version asks people for now: this server connects them, and a person approved them as they are. */
async function askedOf(db: Executor, appId: string, declared: Declared): Promise<string[]> {
  const names = ownNames(declared).filter((name) => isServed(declared[name] as DeclaredAccount));
  if (names.length === 0) return [];
  const waits = accountsToApprove(declaredAccounts({ accounts: declared }), await approvedAccounts(db, appId));
  return names.filter((name) => !waits.some(({ account }) => account === name));
}

/** Whether a Version asks people for what they see, and may. */
const asksForViews = async (db: Executor, appId: string, asking: Asking) =>
  declaredView(asking) !== null && (await isViewApproved(db, appId));

/** Over the accounts: it is one of a collection. */
const isOfMany = sql<boolean>`(${accounts.key} <> '')`;

/** Null: it asks nothing of theirs, or they gave it all. */
export async function lendingAsked(
  db: Executor,
  { id }: AppRef,
  asking: Asking,
  userId: string,
  { state, reason }: { state: string; reason?: string },
): Promise<AppLendingAsk | null> {
  if (state === "archived" || (reason && CLOSED.has(reason))) return null;
  const declared = asking.accounts;
  const [names, asksView] = await Promise.all([askedOf(db, id, declared), asksForViews(db, id, asking)]);
  if (names.length === 0 && !asksView) return null;
  const [rows, view, answered] = await Promise.all([
    db
      .select({
        ...{ account: accounts.account, isMany: isOfMany },
        // They said the app may hold it: its page is where they sign in, and says so itself.
        isUnpaired: sql<boolean>`bool_or(${accounts.broken} is not distinct from 'unpaired')`,
        isBroken: sql<boolean>`bool_or(${accounts.broken} is not null)`,
      })
      .from(accounts)
      .where(and(eq(accounts.appId, id), eq(accounts.personUserId, userId)))
      .groupBy(accounts.account, isOfMany),
    asksView ? db.$count(views, and(eq(views.appId, id), eq(views.userId, userId))) : 1,
    answeredOf(db, id, userId),
  ]);
  const asked = names.flatMap((account): (Omit<AppLendingAsk, "shows"> & { isNew: boolean })[] => {
    const one = declared[account] as DeclaredAccount;
    const row = rows.find((row) => row.account === account && row.isMany === one.many);
    const answer = answered.get(ownAccount(account));
    // Of a collection that its code signs in to, there may be none yet: the app's page is where they add one.
    if (!answer?.yes || !(row || (one.many && isHeld(one)))) return [{ account, why: "not_lent", isNew: !answer }];
    if (row?.isUnpaired) return [];
    if (row?.isBroken) return [{ account, why: "needs_reconnect", isNew: false }];
    if (newFields(one, answer.yes).length > 0) return [{ account, why: "new_field", isNew: false }];
    return newHosts(one, answer.yes).length > 0 ? [{ account, why: "new_host", isNew: false }] : [];
  });
  if (view === 0) asked.push({ account: null, why: "not_lent", isNew: !answered.has(VIEW) });
  const first = APP_LENDING_WHY.flatMap((why) => asked.filter((one) => one.why === why))[0];
  if (!first) return null;
  return { shows: asked.some(({ isNew }) => isNew) ? "card" : "strip", why: first.why, account: first.account };
}

/** Over the ids of apps: whether one holds something of this person's, or read something in their name. */
export const holdsSql = (appId: SQL, userId: string) => sql<boolean>`(
  exists (select 1 from ${lending} where ${lending.appId} = ${appId} and ${lending.userId} = ${userId}
    and ${lending.away} is not null)
  or exists (select 1 from ${views} where ${views.appId} = ${appId} and ${views.userId} = ${userId})
  or exists (select 1 from ${viewReads} where ${viewReads.appId} = ${appId} and ${viewReads.userId} = ${userId}))`;
/** Whether an app asks people for something of theirs, or holds something of this person's all the same. */
export async function holdsOf(db: Executor, { id }: AppRef, asking: Asking | null, userId: string): Promise<boolean> {
  if (asking && (ownNames(asking.accounts).length > 0 || declaredView(asking))) return true;
  const [one] = await db
    .select({ id: workspaceApps.id })
    .from(workspaceApps)
    .where(and(eq(workspaceApps.id, id), holdsSql(sql`${workspaceApps.id}`, userId)));
  return one !== undefined;
}

/*
 * The audit log (ADR 0414 §12): the app, the account and the level, never what it holds, nor which of many it is: a key may
 * name something of its person's, and others read the log.
 */

export const levelWord = (away: boolean) => (away ? "away" : "in_use");

type NamedApp = Pick<typeof workspaceApps.$inferSelect, "id" | "orgId" | "name" | "handle">;
export const auditOwn = (
  tx: Executor,
  app: NamedApp,
  /** Its person, or whoever removed them; the server, as the app closed to them; or the app's own code. */
  by: { person: string } | "server" | "app",
  what: "lent" | "signed_in" | "renewed" | "level_changed" | "host_agreed" | "field_agreed" | "taken_back",
  account: string,
  details: Record<string, unknown> = {},
) =>
  recordAudit(tx, {
    orgId: app.orgId,
    actor:
      by === "server"
        ? { type: "system", id: null }
        : by === "app"
          ? { type: "app", id: app.id }
          : { type: "person", id: by.person },
    action: `workspace_app.own_account_${what}`,
    target: { type: "workspace_app", id: app.id },
    details: { app: app.name, handle: app.handle, account, ...details },
  });

/* Ending. */

/** Which own accounts go. What is left out takes them all: of every app, every person, every name or every key. */
export interface OwnOnes {
  orgId: string;
  appId?: string;
  person?: string;
  account?: string;
  /** One of a collection, without the rest. */
  key?: string;
  /** Over whom: only those of whom it is true. */
  whose?: (person: SQL) => SQL;
}

/**
 * Removes the own accounts of `which` with what they held, and with the last of them, or with all, the yes they were lent
 * by. One that the app's code signs in to by itself keeps it as a person takes back a key: they said the app may hold such
 * accounts, not that one. `why`: beside the person's own word, that they left, that the app closed to them, that nobody
 * approves the account any more, or that the app's code let go of it. Whether any was there, and whether a yes ended.
 */
export async function dropOwn(
  tx: Transaction | Executor,
  { orgId, appId, person, account, key, whose }: OwnOnes,
  by: string | null,
  why?: "left" | "closed" | "reach" | "app",
): Promise<{ any: boolean; over: boolean }> {
  const theirs = and(
    ...[eq(accounts.orgId, orgId), isNotNull(accounts.personUserId)],
    appId === undefined ? undefined : eq(accounts.appId, appId),
    person === undefined ? undefined : eq(accounts.personUserId, person),
    account === undefined ? undefined : eq(accounts.account, account),
    key === undefined ? undefined : eq(accounts.key, key),
    whose?.(sql`workspace_app_accounts.person_user_id`),
  );
  const lent = and(
    ...[eq(lending.orgId, orgId), isNotNull(lending.away)],
    appId === undefined ? undefined : eq(lending.appId, appId),
    person === undefined ? undefined : eq(lending.userId, person),
    account === undefined ? undefined : eq(lending.what, ownAccount(account)),
    whose?.(sql`workspace_app_lending.user_id`),
  );
  const from = await Promise.all([
    tx.selectDistinct({ appId: accounts.appId }).from(accounts).where(theirs),
    tx.selectDistinct({ appId: lending.appId }).from(lending).where(lent),
  ]);
  const ids = [...new Set(from.flat().map(({ appId }) => appId))];
  if (ids.length === 0) return { any: false, over: false };
  await holdAppsOf(tx, ids);
  const byKey = [asc(lending.appId), asc(lending.userId), asc(lending.what)];
  const yeses = await tx
    .select()
    .from(lending)
    .where(lent)
    .orderBy(...byKey)
    .for("update");
  const gone = await tx.delete(accounts).where(theirs).returning();
  const isHeldToo = sql`exists (select 1 from ${reach} where ${reach.appId} = ${lending.appId} and ${reach.own}
    and ${reach.held} and ${lending.what} = 'account:' || ${reach.account})`;
  const isLeft = sql`exists (select 1 from ${accounts} where ${itsAnswer})`;
  const ended = await tx
    .update(lending)
    .set({ away: null, agreedHosts: [], agreedFields: [] })
    .where(and(lent, key === undefined ? undefined : sql`not (${isLeft} or ${isHeldToo})`))
    .returning();
  const apps = await tx.select().from(workspaceApps).where(inArray(workspaceApps.id, ids));
  const hadAny = (one: { appId: string; userId: string; what: string }) =>
    gone.some(
      (row) => row.appId === one.appId && row.personUserId === one.userId && ownAccount(row.account) === one.what,
    );
  const actor = by ? { person: by } : why === "app" ? "app" : "server";
  // One entry for each account by its name, and not how many of it there were: that is theirs to know, as the keys are.
  // What was signed in to in a test was never the app's: nobody lent it, and nobody lost it.
  for (const yes of yeses) {
    const app = apps.find(({ id }) => id === yes.appId);
    if (!app || (!hadAny(yes) && !ended.some((one) => one.appId === yes.appId && isSame(one, yes)))) continue;
    await auditOwn(tx, app, actor, "taken_back", accountOf(yes.what), {
      level: levelWord(yes.away === true),
      ...(yes.userId === by ? {} : { person: yes.userId }),
      ...(why ? { why } : {}),
    });
  }
  for (const row of gone) {
    const app = apps.find(({ id }) => id === row.appId);
    // One of a collection goes for good: there is no place left to connect it anew.
    const isGone = row.key !== "" || why === "left" || why === "closed";
    if (app) await noteChange(tx, app, row, isGone ? "removed" : "disconnected");
  }
  for (const app of apps) await enqueueAppChanged(tx, app, { state: true });
  return { any: gone.length + ended.length > 0, over: ended.length > 0 };
}
const isSame = (a: { userId: string; what: string }, b: { userId: string; what: string }) =>
  a.userId === b.userId && a.what === b.what;

/** A person leaves the workspace: what they lent its apps goes with them (ADR 0401 §9). Before their membership does. */
export const dropOwnOfMember = (tx: Executor, orgId: string, userId: string, by: string | null) =>
  dropOwn(tx, { orgId, person: userId }, by, "left");

/** Whom an app isn't open to any more: what they lent it goes, and it asks them anew if it opens to them again. */
export async function settleOwn(db: Database, { id, orgId }: AppRef): Promise<void> {
  // One that was deleted logs out of them first, and then they go with it.
  const [there] = await db
    .select({ id: workspaceApps.id })
    .from(workspaceApps)
    .where(and(eq(workspaceApps.id, id), isThereSql));
  if (!there) return;
  const closedTo = (person: SQL) =>
    sql`(select ${appLevelSql(person)} from workspace_apps where workspace_apps.id = ${id}) is null`;
  await db.transaction(async (tx) => {
    await dropOwn(tx, { orgId, appId: id, whose: closedTo }, null, "closed");
    await tx.delete(lending).where(and(eq(lending.appId, id), closedTo(sql`workspace_app_lending.user_id`)));
  });
}

/** Of what people lend while away, the accounts of which a Version wants more than their person agreed to. */
export async function awaitingYes(db: Executor, appId: string, declared: Declared) {
  const names = ownNames(declared);
  if (names.length === 0) return [];
  const approved = await approvedAccounts(db, appId);
  // Once for all of a collection, and of one that works: of the rest they are asked to connect it anew.
  const rows = await db
    .selectDistinctOn([accounts.account, accounts.personUserId], { account: accounts.account, yes: lending })
    .from(accounts)
    .innerJoin(lending, itsAnswer)
    .where(
      and(
        eq(accounts.appId, appId),
        inArray(accounts.account, names),
        eq(lending.away, true),
        isNull(accounts.broken),
        isLentNowSql(),
      ),
    )
    .orderBy(accounts.account, accounts.personUserId);
  return rows.flatMap(({ account, yes }) => {
    const one = declared[account] as DeclaredAccount;
    const reach = approvedOf(approved, { account, own: true });
    const hosts = newHosts(one, yes).filter((host) => agreesTo(reach?.hosts ?? [], host));
    const fields = newFields(one, yes).filter((field) => reach?.readable.includes(field));
    return hosts.length + fields.length > 0
      ? [{ account, person: yes.userId, since: yes.answeredAt, hosts, fields }]
      : [];
  });
}

/**
 * Whoever lends the app something of theirs while they are away, and was never asked for another thing it wants: by that
 * account, or by null for what they see.
 */
export async function awaitingAnswers(
  db: Executor,
  appId: string,
  asking: Asking,
): Promise<{ account: string | null; people: string[] }[]> {
  const [names, asksView] = await Promise.all([askedOf(db, appId, asking.accounts), asksForViews(db, appId, asking)]);
  const wanted = [...names, ...(asksView ? [null] : [])];
  if (wanted.length === 0) return [];
  const [answers, viewers] = await Promise.all([
    db
      .select({
        ...{ what: lending.what, person: lending.userId },
        isAway: sql<boolean>`(${lending.away} is true and ${lendsAnswerSql})`,
      })
      .from(lending)
      .where(eq(lending.appId, appId)),
    db
      .select({ person: views.userId, isAway: sql<boolean>`${views.away} and ${lendsViewSql}` })
      .from(views)
      .where(eq(views.appId, appId)),
  ]);
  const away = [...new Set([...answers, ...viewers].flatMap(({ person, isAway }) => (isAway ? [person] : [])))];
  return wanted.flatMap((account) => {
    const what = account === null ? VIEW : ownAccount(account);
    const knows = (person: string) =>
      (account === null && viewers.some((one) => one.person === person)) ||
      answers.some((one) => one.person === person && one.what === what);
    const people = away.filter((person) => !knows(person));
    return people.length > 0 ? [{ account, people }] : [];
  });
}
