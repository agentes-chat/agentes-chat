/**
 * Many accounts of each person's own (ADR 0408 §1, §7): one app, several people, each with a few stores of theirs, some by
 * the same key. What one lends and takes back is theirs alone, and theirs alone to know of.
 */
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { AppCaller } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  type AccountLends,
  appAccountOfKey,
  changeAppAccess,
  changeAppState,
  decideReachRequest,
  disconnectAppAccount,
  lendOwnAccount,
  listAccountKeys,
  listAppAccounts,
  listAppAudit,
  listAudit,
  listLentApps,
  makeVersionLive,
  openAppPage,
  removeMember,
  takeBackOwnAccount,
} from "../src/index";
import { callAppTool } from "../src/workspace-apps/call";
import { versionOf } from "../src/workspace-apps/versions";
import { executionsSandbox } from "./executions-app";
import { addMember } from "./fixtures";
import {
  API,
  openStores,
  STORES_TABLES,
  type StoresApp,
  type StoresService,
  storesApp,
  storesService,
} from "./stores-app";

setDefaultTimeout(60_000);
const { workspaceAppAccounts: accounts, workspaceAppLending: lending } = schema;
const sandbox = executionsSandbox();
afterAll(() => sandbox.close());
let service: StoresService;
let s: StoresApp;
let [ana, bia, caio] = ["", "", ""];
beforeEach(async () => {
  service = storesService();
  s = await openStores(sandbox, service, storesApp({ scope: "person" }));
  ana = s.f.owner.id;
  [bia, caio] = [
    (await addMember(s.f.db, s.f.org.id, "member", "Bia")).id,
    (await addMember(s.f.db, s.f.org.id, "member", "Caio")).id,
  ];
  await openTo([bia, caio], "use");
}, 60_000);
afterEach(async () => {
  await s.close();
  service.stop();
}, 60_000);

async function openTo(people: string[], level: "use" | null) {
  const changes = people.map((id) => ({ who: { type: "person" as const, id }, level }));
  const { request } = await changeAppAccess(s.deps, s.asking, { changes });
  if (level && request)
    await decideReachRequest(
      s.deps,
      { ...s.asking, request: request.id },
      request.pieces.map(({ id }) => ({ id })),
    );
  await s.settle();
}
const HOSTS = [new URL(API).hostname];
const lends = (away = false): AccountLends => ({ away, hosts: HOSTS, fields: [] });
const mine = async (userId: string) => {
  const [one] = await listAppAccounts(s.f.db, s.as(userId));
  if (!one) throw new Error("the app has no account");
  return one;
};
const keysOf = async (userId: string) =>
  (await listAccountKeys(s.f.db, s.as(userId), "store", { own: true })).keys.map(({ key }) => key);
const heard = async () => {
  await s.settle();
  return (await s.call("heard")) as string[];
};
const audit = async () => (await listAudit(s.f.db, ana, s.f.org.id)).rows;
const refused = (call: Promise<unknown>) =>
  call.then(
    () => null,
    ({ failure, code }) => failure?.code ?? code,
  );
const orders = (key: string, userId: string, person?: string) =>
  s.call("orders", { key, ...(person ? { person } : {}) }, userId);
/** A call that nobody is behind. */
async function unattended(tool: string, input: unknown): Promise<unknown> {
  const [row] = await s.f.db.select().from(schema.workspaceAppVersions);
  const version = versionOf(row as NonNullable<typeof row>);
  const found = version.declaration.tools.find(({ path }) => path.join(".") === tool);
  if (!found) throw new Error("no such tool");
  const caller: AppCaller = { via: "event" };
  const call = { kind: found.kind === "read" ? ("read" as const) : ("action" as const), input, caller };
  const answered = await callAppTool(s.deps, version, found, { state: "live" }, call);
  return answered.ok ? answered.value : answered.error.code;
}

test("a person lends several and takes back one without the rest", async () => {
  await s.signIn("north", ana, lends());
  await s.signIn("south", ana, lends());
  expect(await keysOf(ana)).toEqual(["north", "south"]);
  expect(await orders("north", ana)).toMatchObject({ text: "orders of north" });
  await takeBackOwnAccount(s.deps, s.as(ana), "store", "north");
  expect(await refused(orders("north", ana))).toBe("not_lent");
  expect(await orders("south", ana)).toMatchObject({ text: "orders of south" });
  expect(await mine(ana)).toMatchObject({ own: { lent: true, takenBackAt: null }, many: { total: 1 } });
  const told = await heard();
  expect(told.filter((one) => one.startsWith("north"))).toEqual([`north ${ana} connected`, `north ${ana} removed`]);
  expect(told.filter((one) => one.startsWith("south"))).toEqual([`south ${ana} connected`]);
  // The last of them takes the yes along.
  await takeBackOwnAccount(s.deps, s.as(ana), "store", "south");
  expect(await mine(ana)).toMatchObject({
    state: "not_connected",
    own: { lent: false, takenBackAt: expect.any(Date) },
    many: { total: 0 },
    mayDisconnect: false,
  });
  expect(await refused(takeBackOwnAccount(s.deps, s.as(ana), "store", "south"))).toBe("workspace_app.no_account");
});

describe("while its person is at the service", () => {
  beforeEach(() => s.signIn("north", ana, lends(true)), 60_000);

  test("a level they lowered elsewhere stays as they lowered it", async () => {
    const state = await s.leave("south", ana, lends(true));
    await lendOwnAccount(s.deps, s.as(ana), "store", { over: null, ...lends(false) });
    expect(await s.comeBack(state, "south", ana)).toMatchObject({ ended: "connected" });
    expect((await mine(ana)).own).toMatchObject({ lent: true, away: false });
    expect(await keysOf(ana)).toEqual(["north", "south"]);
  });

  test("another level they chose as they left is what they get, for all of them", async () => {
    expect(await s.comeBack(await s.leave("south", ana, lends(false)), "south", ana)).toMatchObject({
      ended: "connected",
    });
    expect((await mine(ana)).own).toMatchObject({ away: false });
  });

  test("an old page that shows another level changes nothing of how it is lent", async () => {
    await lendOwnAccount(s.deps, s.as(ana), "store", { over: null, ...lends(false) });
    const state = await s.leave("south", ana, { ...lends(true), was: true });
    expect(await s.comeBack(state, "south", ana)).toMatchObject({ ended: "connected" });
    expect((await mine(ana)).own).toMatchObject({ away: false });
  });

  test("what they took back meanwhile isn't lent again", async () => {
    const state = await s.leave("south", ana, lends(true));
    await takeBackOwnAccount(s.deps, s.as(ana), "store");
    expect(await s.comeBack(state, "south", ana)).toMatchObject({ ended: "changed" });
    expect((await mine(ana)).own).toMatchObject({ lent: false });
    expect(await keysOf(ana)).toEqual([]);
  });
});

test("what the app's code throws over one of theirs is told to its owner without the key", async () => {
  const throws = storesApp({ scope: "person" }).replace(
    "onChange: async (ctx: Any, { key, person, state }: Any) => {",
    'onChange: async (ctx: Any, { key, person, state }: Any) => { if (key === "clinic-42") throw new Error("no row for " + key + ".");',
  );
  expect(await s.submit({ "index.ts": throws, ...STORES_TABLES }, 1)).toMatchObject({ ok: true });
  await makeVersionLive(s.deps, s.asking, { version: 2, live: 1 });
  await s.signIn("clinic-42", bia, lends());
  await s.settle();
  const rows = await s.f.db.select().from(schema.workspaceAppAccountChanges);
  expect(rows).toHaveLength(1);
  const said = rows[0]?.error?.message;
  expect(said).toStartWith("Error: no row for •••.");
  expect(said).not.toContain("clinic-42");
});

test("two people's by the same key are two, and neither gets the other's", async () => {
  const [hers, his] = [await s.leave("shop", ana, lends()), await s.leave("shop", bia, lends())];
  expect(await s.comeBack(his, "bias", bia)).toMatchObject({ key: "shop", ended: "connected" });
  expect(await s.comeBack(hers, "anas", ana)).toMatchObject({ key: "shop", ended: "connected" });
  expect(await orders("shop", ana)).toMatchObject({ text: "orders of anas" });
  expect(await orders("shop", bia)).toMatchObject({ text: "orders of bias" });
  // Whoever is behind the call names nobody else, and has a list of their own.
  expect(await refused(orders("shop", bia, ana))).toBe("not_lent");
  expect(await refused(s.call("list", { person: ana }, bia))).toBe("not_lent");
  expect(await refused(s.call("list", {}, caio))).toBe("not_lent");
  await s.signIn("bakery", ana, lends());
  expect(await s.call("list", {}, bia)).toEqual([{ key: "shop", state: "connected" }]);
  expect(await s.call("list", {}, ana)).toEqual([
    { key: "bakery", state: "connected" },
    { key: "shop", state: "connected" },
  ]);
  // One that is over, or gone, is that person's.
  await s.call("dead", { key: "shop" }, bia);
  expect(await refused(orders("shop", bia))).toBe("needs_reconnect");
  await s.call("drop", { key: "shop" }, ana);
  expect(await s.call("list", {}, bia)).toEqual([{ key: "shop", state: "needs_reconnect" }]);
  expect(await keysOf(ana)).toEqual(["bakery"]);
  // Of each person in the order it came about: theirs wait for nobody else's.
  const told = await heard();
  expect(told.filter((one) => one.includes(bia))).toEqual([`shop ${bia} connected`, `shop ${bia} needs_reconnect`]);
  expect(told.filter((one) => one.startsWith(`shop ${ana}`))).toEqual([`shop ${ana} connected`, `shop ${ana} removed`]);
});

describe("also when I'm away", () => {
  test("is said once for all of them, and the code names whose it means", async () => {
    await s.signIn("north", bia, lends());
    expect(await unattended("orders", { key: "north", person: bia })).toBe("not_lent");
    expect(await unattended("list", { person: bia })).toBe("not_lent");
    // With one more of them the level is the one they chose last.
    await s.signIn("south", bia, lends(true));
    expect(await mine(bia)).toMatchObject({ own: { away: true }, many: { total: 2 } });
    expect(await unattended("orders", { key: "north", person: bia })).toMatchObject({ text: "orders of north" });
    expect(await unattended("list", { person: bia })).toHaveLength(2);
    expect(await unattended("list", {})).toBe("not_lent");
    await lendOwnAccount(s.deps, s.as(bia), "store", { over: null, ...lends() });
    expect(await unattended("orders", { key: "south", person: bia })).toBe("not_lent");
    expect(await orders("south", bia)).toMatchObject({ text: "orders of south" });
  });

  test("the app's code lets go of one of theirs, and the audit log says the app did", async () => {
    await s.signIn("north", bia, lends(true));
    await s.signIn("south", bia, lends(true));
    expect(await unattended("drop", { key: "north" })).toBe("not_lent");
    await unattended("drop", { key: "north", person: bia });
    expect(await keysOf(bia)).toEqual(["south"]);
    const [last] = await audit();
    expect(last).toMatchObject({
      action: "workspace_app.own_account_taken_back",
      actor: { type: "app" },
      details: { account: "store", person: bia, why: "app" },
    });
  });
});

test("nobody else knows of a person's list: not the app's owner, not who manages the workspace's apps", async () => {
  const manager = (await addMember(s.f.db, s.f.org.id, "admin", "Davi")).id;
  await s.signIn("a-secret-shop", bia, lends(true));
  await s.signIn("another-shop", bia, lends(true));
  await s.call("dead", { key: "another-shop" }, bia);
  await takeBackOwnAccount(s.deps, s.as(bia), "store", "another-shop");
  await s.settle();
  for (const reader of [ana, manager]) {
    const seen = JSON.stringify([
      await listAppAccounts(s.f.db, s.as(reader)),
      await listAccountKeys(s.f.db, s.as(reader), "store"),
      await listAccountKeys(s.f.db, s.as(reader), "store", { own: true }),
      await listLentApps(s.f.db, { orgId: s.f.org.id, userId: reader }),
      await listAudit(s.f.db, reader, s.f.org.id),
      await listAppAudit(s.f.db, s.as(reader)),
      await s.f.db.select().from(schema.notifications).where(eq(schema.notifications.userId, reader)),
    ]);
    expect(seen).not.toContain("shop");
    expect(await mine(reader)).toMatchObject({
      state: "not_connected",
      own: { lent: false },
      many: { total: 0, broken: 0 },
    });
    for (const own of [true, false])
      expect(await refused(appAccountOfKey(s.f.db, s.as(reader), "store", "a-secret-shop", own))).toBe(
        "workspace_app.no_account",
      );
    expect(await refused(disconnectAppAccount(s.deps, s.as(reader), "store", "a-secret-shop"))).toBe(
      "workspace_app.no_account",
    );
    expect(await refused(takeBackOwnAccount(s.deps, s.as(reader), "store", "a-secret-shop"))).toBe(
      "workspace_app.no_account",
    );
  }
  // They are told of their own, and find it in their settings.
  expect(await listLentApps(s.f.db, { orgId: s.f.org.id, userId: bia })).toMatchObject([
    { accounts: [{ account: "store", away: true, needsReconnect: false, many: 1 }] },
  ]);
});

const left = async () => (await s.f.db.select().from(accounts)).map(({ key }) => key).sort();
describe("all of them end", () => {
  beforeEach(async () => {
    await s.signIn("north", bia, lends(true));
    await s.signIn("south", bia, lends(true));
    await s.signIn("mine", ana, lends(true));
  });

  test("as their person leaves the workspace", async () => {
    await removeMember(s.f.db, ana, s.f.org.id, bia);
    expect(await left()).toEqual(["mine"]);
    expect((await heard()).slice(-2).sort()).toEqual([`north ${bia} removed`, `south ${bia} removed`]);
    const ended = (await audit()).filter(({ action }) => action === "workspace_app.own_account_taken_back");
    expect(ended).toMatchObject([{ details: { account: "store", person: bia, why: "left" } }]);
  });

  test("as the app closes to them, and it asks anew once it opens again", async () => {
    await openTo([bia], null);
    expect(await left()).toEqual(["mine"]);
    expect(await s.f.db.select().from(lending).where(eq(lending.userId, bia))).toEqual([]);
    await openTo([bia], "use");
    const page = await openAppPage(s.deps, s.as(bia));
    expect(page).toMatchObject({ lending: { shows: "card", why: "not_lent", account: "store" } });
  });

  test("as a person takes them all back at once, with one entry in the audit log", async () => {
    await takeBackOwnAccount(s.deps, s.as(bia), "store");
    expect(await left()).toEqual(["mine"]);
    expect((await mine(bia)).own).toMatchObject({ lent: false, takenBackAt: expect.any(Date) });
    const [last] = await audit();
    expect(last).toMatchObject({ actor: { id: bia }, details: { account: "store", level: "away" } });
    // How many they had is theirs to know, too.
    expect(last?.details).not.toHaveProperty("count");
  });

  test("but for a pause: under one they can only take back, and a call uses none", async () => {
    await changeAppState(s.deps, s.asking, "pause");
    await takeBackOwnAccount(s.deps, s.as(bia), "store", "north");
    expect(await left()).toEqual(["mine", "south"]);
  });
});
