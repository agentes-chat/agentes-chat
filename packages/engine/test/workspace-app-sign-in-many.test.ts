/** A collection whose accounts each sign in at the service (ADR 0408 §1, §6): one for each of the app's records. */
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  appAccountOfKey,
  beginSeveral,
  connectAppAccount,
  disconnectAppAccount,
  listAccountKeys,
  listAppAccounts,
  sweepAppAccounts,
} from "../src/index";
import { executionsSandbox } from "./executions-app";
import { openStores, type StoresApp, type StoresService, storesService } from "./stores-app";

setDefaultTimeout(60_000);
const { workspaceAppAccountSignIns: signIns, workspaceAppSignInStates: states } = schema;
const sandbox = executionsSandbox();
afterAll(() => sandbox.close());
let service: StoresService;
let s: StoresApp;
beforeEach(async () => {
  service = storesService();
  s = await openStores(sandbox, service);
}, 60_000);
afterEach(async () => {
  await s.close();
  service.stop();
}, 60_000);

const orders = (key: string) => s.call("orders", { key });
const refused = (call: Promise<unknown>) =>
  call.then(
    () => null,
    ({ failure }) => ({ code: failure?.code, reason: failure?.reason }),
  );
const keys = async () => (await listAccountKeys(s.f.db, s.asking, "store")).keys;
const notices = async () => (await s.f.db.select().from(schema.notifications)).filter(({ doneAt }) => doneAt === null);
/** The token of one, or of all of them, ends `seconds` from now. */
async function endsIn(seconds: number, key?: string) {
  const at = { expiresAt: new Date(Date.now() + seconds * 1000), renewAt: null };
  const id = key && (await s.account(key, "store"))?.id;
  await s.f.db
    .update(signIns)
    .set(at)
    .where(id ? eq(signIns.accountId, id) : undefined);
}

test("each is signed in under its key, and its calls go out as that one", async () => {
  expect(await s.signIn("north")).toMatchObject({ account: "store", key: "north", ended: "connected" });
  expect(await s.signIn("south")).toMatchObject({ key: "south", ended: "connected" });
  expect(await keys()).toMatchObject([
    { key: "north", connectedAs: "The north store", mayConnect: true },
    { key: "south", connectedAs: "The south store" },
  ]);
  expect(await orders("south")).toEqual({ status: 200, text: "orders of south" });
  expect(await orders("north")).toEqual({ status: 200, text: "orders of north" });
  await s.settle();
  expect((await s.call("heard")).sort()).toEqual(["north connected", "south connected"]);
});

test("two sign-ins that go on at once each come back to their own, in any order", async () => {
  const [north, south] = [await s.leave("north"), await s.leave("south")];
  expect(await s.comeBack(south, "south")).toMatchObject({ key: "south", ended: "connected" });
  expect(await s.comeBack(north, "north")).toMatchObject({ key: "north", ended: "connected" });
  expect(await keys()).toMatchObject([
    { key: "north", connectedAs: "The north store" },
    { key: "south", connectedAs: "The south store" },
  ]);
});

test("one that is started again takes the place of the one before, for its key alone", async () => {
  const [north, south, again] = [await s.leave("north"), await s.leave("south"), await s.leave("north")];
  expect(await s.comeBack(north, "north")).toBeNull();
  expect(await s.comeBack(again, "north")).toMatchObject({ ended: "connected" });
  expect(await s.comeBack(south, "south")).toMatchObject({ ended: "connected" });
});

test("one that never ends leaves nothing: no key, no row, and after its ten minutes no sign-in", async () => {
  await s.leave("north");
  expect(await keys()).toEqual([]);
  expect(await listAppAccounts(s.f.db, s.asking)).toMatchObject([{ state: "not_connected", many: { total: 0 } }]);
  await s.f.db.update(states).set({ expiresAt: new Date(Date.now() - 1000) });
  await sweepAppAccounts(s.deps);
  expect(await s.f.db.$count(states)).toBe(0);
  await s.settle();
  expect(await s.call("heard")).toEqual([]);
  expect(await notices()).toEqual([]);
});

test("a key somebody else connected meanwhile stays theirs", async () => {
  const state = await s.leave("north");
  await s.signIn("north");
  // Their own sign-in is over with the second one; another person's isn't.
  expect(await s.comeBack(state, "south")).toBeNull();
  await expect(s.leave("north")).rejects.toMatchObject({ code: "workspace_app.account_key_taken" });
  expect(await orders("north")).toMatchObject({ text: "orders of north" });
});

test("what waits for the app's check is tried again under its own key, and under no other", async () => {
  const state = await s.leave("north");
  // Its code sends the token to a service that knows nobody by it.
  service.answers(({ grant }) =>
    grant === "authorization_code" ? Response.json({ access_token: "nobody", expires_in: 3600 }) : null,
  );
  const outcome = await s.comeBack(state, "north");
  expect(outcome).toMatchObject({ key: "north", ended: "check_failed", waits: true });
  const signedIn = outcome?.id as string;
  await expect(
    connectAppAccount(s.deps, s.asking, "store", { key: "south", over: null, signedIn, unchecked: true }),
  ).rejects.toMatchObject({ code: "workspace_app.sign_in_over" });
  await connectAppAccount(s.deps, s.asking, "store", { key: "north", over: null, signedIn, unchecked: true });
  expect(await keys()).toMatchObject([{ key: "north", connectedAs: null }]);
});

test("a sign-in needs a key, and nobody fills one in from a file", async () => {
  await expect(s.leave("")).rejects.toMatchObject({ code: "workspace_app.account_key_invalid" });
  expect((await s.view(undefined, "store")).many).toMatchObject({ columns: null });
  await expect(beginSeveral(s.deps, s.asking, "store")).rejects.toMatchObject({
    code: "workspace_app.account_key_invalid",
  });
});

describe("one of several", () => {
  beforeEach(async () => {
    for (const key of ["north", "south"]) await s.signIn(key);
    service.asked.length = 0;
  }, 60_000);

  test("is renewed alone", async () => {
    await endsIn(-5, "north");
    expect(await orders("south")).toMatchObject({ status: 200 });
    expect(service.asked).toEqual([]);
    expect(await orders("north")).toMatchObject({ status: 200, text: "orders of north" });
    expect(service.asked).toMatchObject([{ store: "north", grant: "refresh_token" }]);
  });

  test("breaks alone, is said by its name, and is signed in again under its key", async () => {
    await endsIn(-5);
    service.answers(({ store }) =>
      store === "north" ? Response.json({ error: "invalid_grant" }, { status: 400 }) : null,
    );
    expect(await refused(orders("north"))).toEqual({ code: "needs_reconnect", reason: "refused" });
    expect(await orders("south")).toMatchObject({ status: 200 });
    await s.settle();
    expect(await notices()).toMatchObject([
      { userId: s.f.owner.id, latest: { title: "store", accounts: 1, accountKey: "The north store" } },
    ]);
    expect(await s.call("list")).toEqual([
      { key: "north", state: "needs_reconnect" },
      { key: "south", state: "connected" },
    ]);
    service.answers(() => null);
    expect(await s.signIn("north")).toMatchObject({ ended: "connected" });
    expect(await orders("north")).toMatchObject({ status: 200 });
    await s.settle();
    expect(await notices()).toEqual([]);
    expect((await s.call("heard")).filter((one: string) => one.startsWith("north"))).toEqual([
      ...["north connected", "north needs_reconnect", "north replaced"],
    ]);
  });

  test("is disconnected alone, with all that was kept of it", async () => {
    await disconnectAppAccount(s.deps, s.asking, "store", "north");
    expect(await keys()).toMatchObject([{ key: "south" }]);
    expect(await s.f.db.$count(signIns)).toBe(1);
    expect(await refused(orders("north"))).toMatchObject({ code: "not_bound" });
    expect(await orders("south")).toMatchObject({ status: 200 });
    await expect(appAccountOfKey(s.f.db, s.asking, "store", "north")).rejects.toMatchObject({
      code: "workspace_app.no_account",
    });
  });
});
