/**
 * A hundred accounts of one app that each sign in at the service (ADR 0408 §6): renewed without a rush, and told of once.
 * The tests go in order over the same hundred.
 */
import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { schema } from "@agenteschat/db";
import { createAppAccounts, removeSignInClient } from "../src/index";
import { ServiceAway } from "../src/workspace-apps/sign-in/wire";
import { executionsSandbox } from "./executions-app";
import { openStores, type StoresApp, type StoresService, storesService } from "./stores-app";

setDefaultTimeout(60_000);
const { workspaceAppAccountSignIns: signIns } = schema;
const sandbox = executionsSandbox();
const HUNDRED = Array.from({ length: 100 }, (_, i) => `store-${String(i).padStart(3, "0")}`);
let service: StoresService;
let s: StoresApp;
beforeAll(async () => {
  service = storesService();
  s = await openStores(sandbox, service);
  for (const key of HUNDRED) await s.signIn(key);
}, 60_000);
beforeEach(() => {
  service.asked.length = 0;
});
afterAll(async () => {
  await s.close();
  service.stop();
  await sandbox.close();
}, 60_000);

const notices = async () => (await s.f.db.select().from(schema.notifications)).filter(({ doneAt }) => doneAt === null);
const server = () => createAppAccounts({ db: s.f.db, keyWrappers: s.deps.keyWrappers, wire: s.wire });
/** All their tokens are over since a moment ago. */
const allEnd = () => s.f.db.update(signIns).set({ expiresAt: new Date(Date.now() - 5000), renewAt: null });

test("signed in together, they come due at moments of their own, all in good time", async () => {
  const rows = await s.f.db.select().from(signIns);
  const ahead = rows.map(({ expiresAt, renewAt }) => (expiresAt?.getTime() ?? 0) - (renewAt?.getTime() ?? 0));
  // Between one minute and eleven before the end, and not all in the same two.
  expect(Math.min(...ahead)).toBeGreaterThanOrEqual(60_000);
  expect(Math.max(...ahead)).toBeLessThanOrEqual(11 * 60_000);
  expect(new Set(ahead.map((ms) => Math.floor(ms / 60_000))).size).toBeGreaterThan(5);
});

test("that are due at once are asked for a few at a time, each once over two servers", async () => {
  await allEnd();
  service.answers(async () => {
    await Bun.sleep(10);
    return null;
  });
  const servers = [server(), server()];
  const rows = await s.f.db.select({ id: signIns.accountId }).from(signIns);
  await Promise.all(rows.flatMap(({ id }) => servers.map((one) => one.renew(s.app, id))));
  expect(service.asked.map(({ store }) => store).sort()).toEqual(HUNDRED);
  expect(service.most()).toBeLessThanOrEqual(10);
  expect(await s.call("orders", { key: "store-042" })).toEqual({ status: 200, text: "orders of store-042" });
});

test("whose service asks to be left alone are left alone together", async () => {
  await allEnd();
  service.answers(() => new Response("slow down", { status: 429, headers: { "retry-after": "30" } }));
  const rows = await s.f.db.select({ id: signIns.accountId }).from(signIns);
  const one = server();
  const all = await Promise.allSettled(rows.map(({ id }) => one.renew(s.app, id)));
  expect(all.every(({ status }) => status === "rejected")).toBe(true);
  // The few that were out already, each with the one try more that the server makes.
  expect(service.asked.length).toBeLessThanOrEqual(10);
  expect(await s.view(undefined, "store")).toMatchObject({ state: "connected", many: { broken: 0 } });
});

test("whose service answers nobody keep nobody waiting in a line behind the first few", async () => {
  await s.f.db.update(signIns).set({ expiresAt: new Date(Date.now() + 30_000), renewAt: null });
  const one = createAppAccounts({
    ...{ db: s.f.db, keyWrappers: s.deps.keyWrappers },
    wire: {
      ...s.wire,
      tokens: async () => {
        tried++;
        await Bun.sleep(50);
        throw new ServiceAway("timed_out");
      },
    },
  });
  let tried = 0;
  const rows = await s.f.db.select({ id: signIns.accountId }).from(signIns);
  // Their tokens are good for a little longer, so none of them is refused.
  await Promise.all(rows.map(({ id }) => one.renew(s.app, id)));
  expect(tried).toBe(5);
});

test("that break together make one notice, with their number", async () => {
  await removeSignInClient(
    s.deps,
    { orgId: s.app.orgId, userId: s.f.owner.id, id: s.client },
    { accounts: HUNDRED.length },
  );
  await s.settle();
  expect(await notices()).toMatchObject([{ latest: { title: "store", reason: "client_gone", accounts: 100 } }]);
  // Each is said to the app's code too, which may hold work back for it.
  expect((await s.call("heard")).filter((one: string) => one.endsWith("needs_reconnect"))).toHaveLength(100);
});
