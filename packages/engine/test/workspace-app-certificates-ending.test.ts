/** A certificate about to end (ADR 0408 §5): who is told, when, and how few times. No certificate is opened here, only its dates read. */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { createMemoryBlobStore, createMemoryRateLimiter, singleStoreResolver } from "@agenteschat/adapters";
import { createFakeAppSandbox } from "@agenteschat/adapters/app-sandbox-fake";
import { and, asc, eq, isNull, schema, sql } from "@agenteschat/db";
import {
  type AppPageDeps,
  type AppVersionDeps,
  appChanged,
  changeAppState,
  createAppWatchers,
  disconnectAppAccount,
  drainOutbox,
  listAccountKeys,
  listAppAccounts,
  markNotificationDone,
  removeMember,
  setAppsOn,
  sweepAppAccounts,
} from "../src/index";
import { APP_CHANGED_JOB } from "../src/workspace-apps/database/changes";
import { addMember, type Fixture, setup } from "./fixtures";

const { notifications, workspaceAppAccountFields: fields, workspaceAppAccounts: accounts, workspaceApps } = schema;

setDefaultTimeout(60_000);

let f: Fixture;
let deps: AppPageDeps & AppVersionDeps & { pubsub: Fixture["pubsub"] };
let ana: string;
let app: string;
beforeEach(async () => {
  setAppsOn(true);
  f = await setup();
  deps = {
    ...{ db: f.db, pubsub: f.pubsub, appSandbox: createFakeAppSandbox(), rateLimiter: createMemoryRateLimiter() },
    blobs: singleStoreResolver(createMemoryBlobStore()),
    watchers: createAppWatchers({ db: f.db, pubsub: f.pubsub, masterSecret: "a stand-in for the server's key" }),
  };
  ana = (await addMember(f.db, f.org.id, "member", "Ana")).id;
  const values = { orgId: f.org.id, handle: "taxes", name: "Taxes", ownerUserId: f.owner.id };
  const [row] = await f.db.insert(workspaceApps).values(values).returning();
  app = row?.id as string;
});
afterEach(async () => {
  setAppsOn(false);
  await f.close();
});

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const facts = (days: number) => ({
  ...{ subject: "Example Ltda", issuer: "AC Example", taxId: null, fingerprint: "00" },
  ...{ from: inDays(-300), to: inDays(days) },
});
/** One connected long ago, whose certificate ends in so many days. */
async function holds(days: number, { account = "tax", key = "", by = ana, own = null as string | null } = {}) {
  const [one] = await f.db
    .insert(accounts)
    .values({
      ...{ orgId: f.org.id, appId: app, account, key, personUserId: own },
      ...{ revision: crypto.randomUUID(), connectedByUserId: by },
    })
    .returning();
  const accountId = one?.id as string;
  await f.db
    .insert(fields)
    .values({ orgId: f.org.id, accountId, field: "file", standIn: accountId, certificate: facts(days) });
  return accountId;
}
/** As the days go by. */
const nowEndsIn = (days: number, id?: string) =>
  f.db
    .update(fields)
    .set({ certificate: sql`jsonb_set(${fields.certificate}, '{to}', ${JSON.stringify(inDays(days))}::jsonb)` })
    .where(id ? eq(fields.accountId, id) : undefined);
const minute = async () => {
  await sweepAppAccounts({ db: f.db });
  await drainOutbox(f.db, {
    [APP_CHANGED_JOB]: ({ payload, orgId }) =>
      appChanged(deps, { id: String(payload.appId), orgId: String(orgId) }, payload),
  });
};
const open = async (userId = ana) =>
  (
    await f.db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, userId), isNull(notifications.doneAt)))
      .orderBy(asc(notifications.createdAt))
  ).map(({ latest, readAt }) => {
    const { reason, accounts: count, title, accountKey, until } = latest as Record<string, string | number | undefined>;
    const ends = until ? Math.round((new Date(until).getTime() - Date.now()) / 86_400_000) : null;
    return { reason, count, title, accountKey, ends, unread: readAt === null };
  });
/** How many times it was told: a notice reaches a person's devices as its row is made, and never as the row changes. */
const rings = async () =>
  (await f.db.select().from(notifications).where(sql`${notifications.latest}->>'reason' = 'ending'`)).length;
const isRead = () => f.db.update(notifications).set({ readAt: new Date() }).where(isNull(notifications.doneAt));
const ending = (count: number, ends: number, more = {}) => ({
  ...{ reason: "ending", count, ends, title: "tax", accountKey: undefined, unread: true },
  ...more,
});

test("is told 30 days before and 7 days before, once each, and is over as it breaks", async () => {
  await holds(31);
  await minute();
  expect(await open()).toEqual([]);
  await nowEndsIn(29.9);
  await minute();
  await minute();
  expect(await open()).toEqual([ending(1, 30)]);
  expect(await open(f.owner.id)).toEqual([]);
  await isRead();
  await nowEndsIn(8);
  await minute();
  expect(await open()).toMatchObject([{ unread: false }]);
  expect(await rings()).toBe(1);
  await nowEndsIn(6.9);
  await minute();
  await minute();
  expect(await open()).toEqual([ending(1, 7)]);
  expect(await rings()).toBe(2);
  await nowEndsIn(-0.1);
  await minute();
  expect(await open()).toMatchObject([{ reason: "expired" }]);
});

test("a hundred that end in the same week are one notice, whichever comes first, and it rings twice", async () => {
  const ids: string[] = [];
  for (let i = 0; i < 100; i++) ids.push(await holds(36, { account: i % 2 ? "bank" : "tax", key: `client-${i}` }));
  // A day of the week at a time, through both steps.
  for (const step of [29.5, 6.5])
    for (let day = 0; day < 5; day++) {
      for (let i = day * 20; i < (day + 1) * 20; i++) await nowEndsIn(step, ids[i]);
      await minute();
      const [one, ...others] = await open();
      expect(others).toEqual([]);
      expect(one).toMatchObject({ count: step > 7 ? (day + 1) * 20 : 100, title: undefined });
      await isRead();
    }
  expect(await rings()).toBe(2);
});

test("one that is replaced or disconnected leaves the notice, and the last one takes it along", async () => {
  const [first] = [await holds(5), await holds(20, { account: "bank" })];
  await holds(25, { account: "second" });
  await minute();
  expect(await open()).toMatchObject([{ count: 3, ends: 5 }]);
  await isRead();
  // Replaced by one that ends in a year: what is told is then about the others, and no news.
  await f.db.delete(fields).where(eq(fields.accountId, first));
  await f.db.insert(fields).values({
    ...{ orgId: f.org.id, accountId: first, field: "file", standIn: first, certificate: facts(365) },
  });
  await changed();
  expect(await open()).toMatchObject([{ count: 2, ends: 20, unread: false }]);
  for (const account of ["bank", "second"])
    await disconnectAppAccount(deps, { orgId: f.org.id, userId: f.owner.id, app }, account);
  await minute();
  expect(await open()).toEqual([]);
  expect(await rings()).toBe(1);
});

test("the ones left with weeks to go ring once more at their own 7 days", async () => {
  const first = await holds(5);
  const second = await holds(20, { account: "bank" });
  await minute();
  await f.db.delete(accounts).where(eq(accounts.id, first));
  await changed();
  expect(await rings()).toBe(1);
  await nowEndsIn(6, second);
  await minute();
  expect(await open()).toMatchObject([{ count: 1, title: "bank", ends: 6, unread: true }]);
  expect(await rings()).toBe(2);
});

test("put away, it comes back only for another certificate", async () => {
  await holds(20);
  await minute();
  const [row] = await f.db.select().from(notifications);
  await markNotificationDone(deps, ana, f.org.id, row?.id as string, true);
  await changed();
  expect(await open()).toEqual([]);
  await holds(28, { account: "bank" });
  await minute();
  expect(await open()).toMatchObject([{ count: 2, ends: 20 }]);
});

test("is told to the app's owner once whoever connected it left, and of a person's own to them alone", async () => {
  await f.db.insert(schema.workspaceAppAudience).values({ orgId: f.org.id, appId: app, userId: ana, level: "use" });
  await holds(20);
  await holds(10, { account: "mine", own: ana });
  await minute();
  expect((await open()).map(({ title }) => title).sort()).toEqual(["mine", "tax"]);
  expect(await open(f.owner.id)).toEqual([]);
  await removeMember(f.db, f.owner.id, f.org.id, ana);
  await changed();
  expect(await open(f.owner.id)).toMatchObject([{ title: "tax", count: 1 }]);
});

test("one of a collection that breaks, is mended and breaks again is told each time", async () => {
  const id = await holds(-1, { key: "client-1" });
  await minute();
  expect(await open()).toMatchObject([{ reason: "expired", accountKey: "client-1" }]);
  await nowEndsIn(200, id);
  await f.db.update(accounts).set({ broken: null, brokenAt: null });
  await changed();
  expect(await open()).toEqual([]);
  await nowEndsIn(-1, id);
  await minute();
  expect(await open()).toMatchObject([{ reason: "expired" }]);
});

test("the accounts say the last day of theirs from 30 days before, and a collection's come first", async () => {
  await holds(31, { account: "far" });
  await holds(29, { account: "near" });
  for (const [key, days] of [
    ["a", 300],
    ["b", 12],
    ["c", 4],
  ] as const)
    await holds(days, { account: "many", key });
  const day = (at: string | null | undefined) =>
    at ? Math.round((new Date(at).getTime() - Date.now()) / 86_400_000) : null;
  const asking = { orgId: f.org.id, userId: f.owner.id, app: "taxes" };
  const views = await listAppAccounts(f.db, asking);
  const said = Object.fromEntries(views.map(({ account, ends }) => [account, ends && [day(ends.at), ends.count]]));
  expect(said).toEqual({ far: null, near: [29, 1], many: [4, 2] });
  const { keys } = await listAccountKeys(f.db, asking, "many");
  expect(keys.map(({ key, endsAt }) => [key, day(endsAt)])).toEqual([
    ["b", 12],
    ["c", 4],
    ["a", null],
  ]);
});

test("nothing is said of an app that was archived", async () => {
  await holds(20);
  await minute();
  const asking = { orgId: f.org.id, userId: f.owner.id, app: "taxes" };
  await changeAppState(deps, asking, "archive");
  await minute();
  expect(await open()).toEqual([]);
});

async function changed() {
  await appChanged(deps, { id: app, orgId: f.org.id }, { state: true });
}

test("two servers that look at once tell it once", async () => {
  await holds(20);
  await holds(300, { account: "bank", key: "a" });
  await f.db.update(accounts).set({ broken: "refused", brokenAt: new Date() }).where(eq(accounts.key, "a"));
  await sweepAppAccounts({ db: f.db });
  const ref = { id: app, orgId: f.org.id };
  await Promise.all([1, 2, 3].map(() => appChanged(deps, ref, {})));
  const rows = await f.db.select().from(notifications).where(eq(notifications.userId, ana));
  expect(rows.map(({ count, latest }) => [count, (latest as { reason: string }).reason]).sort()).toEqual([
    [1, "ending"],
    [1, "refused"],
  ]);
});
