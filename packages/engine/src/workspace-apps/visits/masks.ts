/**
 * What a Visit hides from its first page on (ADR 0411 §8): a page may show today the password that was typed there last month.
 * The secrets, as they are by now, of the account it opens with, of each account its browser profile was opened with before
 * and of those its execution opened, which go to the computer sealed. An older value is kept nowhere to be hidden.
 */
import { APP_VISIT_MASKED_ACCOUNTS, APP_VISIT_MASKS_BYTES, APP_VISIT_SECRET_LEAST } from "@agenteschat/adapters";
import { and, type Database, desc, type Executor, eq, isNotNull, ne, schema } from "@agenteschat/db";
import { isOwn } from "../accounts/approved";
import { whoseOwn } from "../accounts/own";
import { type AppAccounts, holdsSecret, type WhichAccount } from "../accounts/service";
import { NotTaken } from "../app-files/path";
import type { AppRef } from "../database";
import { refusal } from "../database/answers";
import type { VisitAsking } from "./service";
import { visits } from "./state";

const { workspaceAppProfileAccounts: profileAccounts } = schema;

const isSame = (a: WhichAccount) => (b: WhichAccount) =>
  a.account === b.account && a.key === b.key && a.person === b.person;
const without = (some: readonly WhichAccount[], others: readonly WhichAccount[]) =>
  some.filter((one, i) => !others.some(isSame(one)) && some.findIndex(isSame(one)) === i);

/** The accounts whose secrets the platform may have typed on this profile. */
const typedOn = (db: Executor, app: AppRef, profile: string): Promise<WhichAccount[]> =>
  db
    .select({
      account: profileAccounts.account,
      key: profileAccounts.accountKey,
      person: profileAccounts.personUserId,
    })
    .from(profileAccounts)
    .where(and(eq(profileAccounts.appId, app.id), eq(profileAccounts.profile, profile)));

/** Written down as its browser opened with one, for whichever comes there next. */
export async function noteTyped(tx: Executor, app: AppRef, profile: string, { account, key, person }: WhichAccount) {
  await tx
    .insert(profileAccounts)
    .values({ orgId: app.orgId, appId: app.id, profile, account, accountKey: key, personUserId: person })
    .onConflictDoNothing();
}

/** The ones that other Visits of its execution were opened with, the last first. */
async function openedBeside(db: Database, { step, accounts, caller }: VisitAsking, visit: string) {
  const rows = await db
    .select({ account: visits.account, key: visits.accountKey, person: visits.accountPerson })
    .from(visits)
    .where(
      and(
        ...[eq(visits.executionId, step.execution), ne(visits.id, visit)],
        ...[isNotNull(visits.account), isNotNull(visits.openedAt)],
      ),
    )
    .orderBy(desc(visits.openedAt));
  return rows.flatMap(({ account, key, person }): WhichAccount[] => {
    const declared = account === null ? undefined : accounts[account];
    if (account === null || (declared && !holdsSecret(declared))) return [];
    const isPersons = declared ? isOwn(declared) : person !== null;
    return [{ account, key: key ?? "", person: isPersons ? whoseOwn(caller, person ?? undefined) : null }];
  });
}

const tooMuch = (most: string) =>
  `a browser profile takes the secrets of ${most}, for a page there may show any of them: name one for each account, and let go of this one with deleteProfile`;

/**
 * The texts it hides. Refused where one of the accounts of its own browser can't be opened any more: a page there may be
 * signed in with it still, and say it, with nothing left here to know it by. Its profile deleted, or the account connected
 * again, it opens. One of another browser's was never in this one, and is left out.
 */
export async function hiddenIn(
  { db, accounts, log }: { db: Database; accounts?: Pick<AppAccounts, "toHide"> | null; log?: Log },
  app: AppRef,
  asking: VisitAsking,
  { visit, typed, profile }: { visit: string; typed: WhichAccount | null; profile?: string },
): Promise<string[]> {
  const before = profile ? await typedOn(db, app, profile) : [];
  const own = without([...(typed ? [typed] : []), ...before], []);
  if (own.length > APP_VISIT_MASKED_ACCOUNTS)
    throw new NotTaken(tooMuch(`at most ${APP_VISIT_MASKED_ACCOUNTS} accounts`));
  const beside = without(await openedBeside(db, asking, visit), own).slice(0, APP_VISIT_MASKED_ACCOUNTS - own.length);
  const all = [...own, ...beside];
  if (all.length === 0) return [];
  if (!accounts) throw refusal("unreachable", { reason: "server", retryable: true });
  const hides = new Set<string>();
  let bytes = 2;
  for (const [i, secrets] of (await accounts.toHide(app, asking, all)).entries()) {
    const { account } = all[i] as WhichAccount;
    const isOfThis = i < own.length;
    if (!secrets && isOfThis) throw refusal("needs_reconnect", { what: account, reason: "profile" });
    const its = (secrets ?? []).filter((one) => !hides.has(one) && [...one].length >= APP_VISIT_SECRET_LEAST);
    const more = its.reduce((sum, one) => sum + Buffer.byteLength(JSON.stringify(one)) + 1, 0);
    const isTooLong = bytes + more > APP_VISIT_MASKS_BYTES;
    if (isTooLong && isOfThis)
      throw new NotTaken(tooMuch(`accounts that come to ${APP_VISIT_MASKS_BYTES / 1024} KB together at most`));
    if (!secrets || isTooLong) {
      log?.warn("a Visit doesn't hide the secrets of an account that its execution opened elsewhere", {
        ...{ app: app.id, visit, account, why: secrets ? "too_long" : "gone" },
      });
      continue;
    }
    for (const one of its) hides.add(one);
    bytes += more;
  }
  return [...hides];
}
interface Log {
  warn(message: string, fields?: Record<string, unknown>): void;
}
