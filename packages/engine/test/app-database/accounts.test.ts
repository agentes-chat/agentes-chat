/**
 * Collections of App accounts on a real PostgreSQL (ADR 0408 §1, §6, §7), where only a lock decides who was first: two who
 * connect the same key at once, a file gone through while another person adds by hand, sign-ins that come back to one key
 * and are renewed by two servers, and a person who lends and takes back at once. Run by `scripts/app-database-test.sh`;
 * skipped without its server.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createMemoryPubSub, createMemoryRateLimiter } from "@agenteschat/adapters";
import { and, createDatabase, type DatabaseHandle, eq, schema, sql } from "@agenteschat/db";
import { source } from "../../../adapters/test/app-build-contract";
import {
  type AppAccountDeps,
  type AppVersionDeps,
  appAccess,
  arriveAppSignIn,
  beginSeveral,
  connectAppAccount,
  createAppAccounts,
  createAppOutbound,
  createLocalKeyWrapper,
  createSignInWire,
  decideReachRequest,
  disconnectAppAccount,
  finishAppSignIn,
  listAccountKeys,
  listAppAccounts,
  type SeveralLine,
  saveSignInClient,
  setAppsOn,
  standingSandbox,
  startAppSignIn,
  submitAppVersion,
  takeBackOwnAccount,
} from "../../src/index";
import { PUBLIC_URL, STORES_TABLES, storesApp, storesService } from "../stores-app";
import { carry, SECRET } from "./lasting";

const SERVER = process.env.APP_DATABASE_TEST_URL;
const NAME = "filled_apps";
const ROWS = 200;
const {
  workspaceAppAccounts: accounts,
  workspaceAppAccountChanges: changes,
  workspaceAppAccountSignIns: signIns,
  workspaceApps,
} = schema;

const PORTALS = {
  "index.ts": `import { account, defineApp, plain, secret, secrets } from "@agenteschat/app";
export default defineApp({ name: "Portals", description: "Clients", language: "en", tools: {}, accounts: {
  portal: account({ scope: "app", many: true, hosts: ["portal.example.com"],
    auth: secrets({ user: plain({ label: "User" }), password: secret({ label: "Password" }) }),
    check: async (ctx, key) => ({ as: "Client " + (await ctx.accounts.portal.get(key)).user }),
    onChange: () => {} }),
} });
`,
};

/** What each person has several of. */
const SHOPS = {
  "index.ts": `import { account, defineApp, secret, secrets } from "@agenteschat/app";
export default defineApp({ name: "Shops", description: "Each person's", language: "en", tools: {}, accounts: {
  shop: account({ scope: "person", many: true, hosts: ["shop.example.com"],
    auth: secrets({ password: secret({ label: "Password" }) }), onChange: () => {} }),
} });
`,
};

type Asking = { orgId: string; userId: string; app: string };
type Deps = AppAccountDeps & AppVersionDeps;
let admin: DatabaseHandle;
let handle: DatabaseHandle;
let other: DatabaseHandle;
let server: Awaited<ReturnType<typeof carry>>;
let deps: Deps;
let asking: Asking;
let shops: Asking;
let stores: Asking;
const service = storesService();
const wire = createSignInWire(service.outside);
const keyWrapper = createLocalKeyWrapper(SECRET);

/** An app of the workspace's, live, with all it asks for approved. */
async function live(who: Omit<Asking, "app">, handleOf: string, files: Record<string, string>): Promise<Asking> {
  const { db } = handle;
  const [made] = await db
    .insert(workspaceApps)
    .values({ orgId: who.orgId, handle: handleOf, name: handleOf, ownerUserId: who.userId })
    .returning();
  const app = made?.id as string;
  const by = { userId: who.userId };
  const kept = await submitAppVersion(deps, {
    ...{ orgId: who.orgId, appId: app, base: null, files: source(files), message: "First", by },
  });
  if (!kept.ok) throw new Error(JSON.stringify(kept));
  const its = { ...who, app };
  const { request } = await appAccess(db, its);
  if (!request) throw new Error("nothing is asked");
  await decideReachRequest(deps, { ...its, request: request.id }, request.pieces);
  return its;
}

beforeAll(async () => {
  if (!SERVER) return;
  setAppsOn(true);
  admin = createDatabase({ url: SERVER, poolMax: 1 });
  await admin.db.execute(sql.raw(`create database ${NAME}`));
  const at = new URL(SERVER);
  at.pathname = `/${NAME}`;
  handle = createDatabase({ url: at.href, poolMax: 12 });
  await handle.migrate();
  other = createDatabase({ url: at.href, poolMax: 12 });
  const { db } = handle;
  const [org] = await db.insert(schema.organizations).values({ name: "Acme" }).returning();
  const orgId = org?.id as string;
  const userId = crypto.randomUUID();
  await db.insert(schema.users).values({ id: userId, name: "Ana", email: "ana@example.com" });
  await db.insert(schema.organizationMembers).values({ orgId, userId, role: "owner" });
  server = await carry(handle, at.href);
  const { blobs, databases: appDatabases } = server;
  const appSandbox = standingSandbox(db, server.sandbox);
  const accounts = createAppAccounts({ db, keyWrappers: [keyWrapper], wire });
  const rateLimiter = createMemoryRateLimiter();
  deps = {
    ...{ db, blobs, appDatabases, appSandbox, keyWrapper, keyWrappers: [keyWrapper], pubsub: createMemoryPubSub() },
    ...{ accounts, rateLimiter },
    outbound: createAppOutbound({ db, rateLimiter, accounts, meter: appSandbox.meter, ...service.outside }),
  };
  asking = await live({ orgId, userId }, "portals", PORTALS);
  shops = await live({ orgId, userId }, "shops", SHOPS);
  stores = await live({ orgId, userId }, "stores", { "index.ts": storesApp(), ...STORES_TABLES });
}, 300_000);
afterAll(async () => {
  setAppsOn(false);
  service.stop();
  await server?.close();
  await other?.close();
  await handle?.close();
  await admin?.close();
});

const byHand = (key: string) =>
  connectAppAccount(deps, asking, "portal", {
    ...{ key, over: null },
    fields: { user: { value: key }, password: { value: `pass of ${key}` } },
  });

describe.skipIf(!SERVER)("a collection that people fill", () => {
  test("keeps the first of two who connect one key at once, and tells the other", async () => {
    const tries = await Promise.allSettled(Array.from({ length: 6 }, () => byHand("north")));
    expect(tries.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    for (const one of tries)
      if (one.status === "rejected") expect(one.reason).toMatchObject({ code: "workspace_app.account_key_taken" });
  });

  test("takes a file while somebody adds by hand: each key once, each told once", async () => {
    const lines = Array.from({ length: ROWS }, (_, i) => `client-${i},user${i},pass ${i}`);
    const csv = new TextEncoder().encode(["key,User,Password", ...lines].join("\n"));
    const adding = await beginSeveral(deps, asking, "portal");
    const said: SeveralLine[] = [];
    const hands = Promise.allSettled(Array.from({ length: 20 }, (_, i) => byHand(`client-${i * 9}`)));
    for await (const line of adding.connect({ csv, certificates: [] })) said.push(line);
    adding.end();
    const made = (await hands).filter(({ status }) => status === "fulfilled").length;
    const of = (kind: SeveralLine["kind"]) => said.filter((line) => line.kind === kind).length;
    expect({ had: of("had"), all: of("had") + of("connected"), end: said.at(-1) }).toEqual({
      ...{ had: made, all: ROWS, end: { kind: "over", stopped: null } },
    });
    const { db } = handle;
    const its = and(eq(accounts.appId, asking.app), eq(accounts.account, "portal"));
    expect(await db.$count(accounts, its)).toBe(ROWS + 1);
    expect(await db.$count(changes, and(eq(changes.appId, asking.app), eq(changes.state, "connected")))).toBe(ROWS + 1);

    expect((await listAppAccounts(db, asking)).at(0)?.many).toMatchObject({ total: ROWS + 1, broken: 0 });
    expect((await listAccountKeys(db, asking, "portal", { search: "client-199" })).keys).toHaveLength(1);
  }, 300_000);
});

describe.skipIf(!SERVER)("a collection that signs in at its service", () => {
  const signingIn = () => ({ ...deps, publicUrl: PUBLIC_URL, wire });
  let client = "";

  test("keeps the first of those who come back to one key at once, and the one of another key", async () => {
    const { db } = handle;
    const { orgId } = stores;
    client = (await listAppAccounts(db, stores, PUBLIC_URL)).at(0)?.signIn?.paste?.workspace.id as string;
    const of = { app: stores.app, account: "store" };
    const pasted = { clientId: "client-1", secret: "a stand-in for the client's", of };
    await saveSignInClient(signingIn(), { ...stores, id: client }, pasted);
    const people = [stores.userId];
    for (const name of ["Bia", "Caio"]) {
      const id = crypto.randomUUID();
      await db.insert(schema.users).values({ id, name, email: `${name.toLowerCase()}@example.com` });
      await db.insert(schema.organizationMembers).values({ orgId, userId: id, role: "owner" });
      people.push(id);
    }
    // Three of them for one store, each signed in there as another, and one for the next.
    const going = [...people.map((userId) => ({ userId, key: "north" })), { userId: stores.userId, key: "south" }];
    const went = await Promise.all(
      going.map(async ({ userId, key }) => {
        const input = { key, over: null, returnTo: "/here" };
        const { url } = await startAppSignIn(signingIn(), { ...stores, userId }, "store", input);
        return new URL(url).searchParams.get("state") as string;
      }),
    );
    const back = await Promise.all(
      going.map(async ({ userId, key }, i) => {
        const brought = { state: went[i] as string, code: `${key}${i}` };
        await arriveAppSignIn(signingIn(), client, brought);
        const outcome = await finishAppSignIn(signingIn(), { userId }, brought);
        return `${outcome?.key} ${outcome?.ended}`;
      }),
    );
    expect(back.slice(0, 3).sort()).toEqual(["north changed", "north changed", "north connected"]);
    expect(back[3]).toBe("south connected");
    const { keys } = await listAccountKeys(db, stores, "store", {});
    expect(keys.map(({ key, connectedAs }) => [key, connectedAs])).toEqual([
      ["north", `The north${back.indexOf("north connected")} store`],
      ["south", "The south3 store"],
    ]);
  });

  test("each is renewed once by two servers, also as somebody disconnects another", async () => {
    const { db } = handle;
    const ended = { expiresAt: new Date(Date.now() - 5000), renewAt: null };
    await db.update(signIns).set(ended);
    const its = await db.select().from(accounts).where(eq(accounts.appId, stores.app));
    const [north, south] = ["north", "south"].map((name) => its.find(({ key }) => key === name)?.id as string);
    service.asked.length = 0;
    // The service holds its answers until both servers have asked for both, and south is gone.
    let answer = () => {};
    const held = new Promise<void>((go) => {
      answer = go;
    });
    service.answers(() => held.then(() => null));
    const two = [handle, other].map(({ db: on }) => createAppAccounts({ db: on, keyWrappers: [keyWrapper], wire }));
    const app = { id: stores.app, orgId: stores.orgId };
    const renewed = two.flatMap((one) => [north, south].map((id) => one.renew(app, id as string)));
    for (let i = 0; i < 500 && service.asked.length < 2; i++) await Bun.sleep(10);
    await disconnectAppAccount(deps, stores, "store", "south");
    answer();
    await Promise.all(renewed);
    expect(service.asked.map(({ store }) => store.slice(0, 5)).sort()).toEqual(["north", "south"]);
    const left = await db.select().from(signIns);
    expect(left.map(({ accountId }) => accountId)).toEqual([north as string]);
    expect(left[0]?.expiresAt?.getTime()).toBeGreaterThan(Date.now());
    expect((await listAccountKeys(db, stores, "store", {})).keys).toMatchObject([{ key: "north", why: null }]);
  });
});

describe.skipIf(!SERVER)("a collection of each person's own", () => {
  const lends = { away: false, hosts: ["shop.example.com"], fields: [] };
  const lend = (key: string) =>
    connectAppAccount(deps, shops, "shop", {
      key,
      over: null,
      fields: { password: { value: `pass of ${key}` } },
      lends,
    });
  const mine = async () => {
    const [one] = await listAppAccounts(handle.db, shops);
    return { lent: one?.own?.lent, total: one?.many?.total };
  };
  const toldOf = (state: "connected" | "removed") =>
    handle.db.$count(changes, and(eq(changes.appId, shops.app), eq(changes.state, state)));

  test("lent at once they all are, and taken back at once the last takes the yes along", async () => {
    const keys = Array.from({ length: 12 }, (_, i) => `shop ${i}`);
    await Promise.all(keys.map(lend));
    expect(await mine()).toEqual({ lent: true, total: 12 });
    // Each twice: the second finds nothing.
    const ends = await Promise.allSettled(
      [...keys, ...keys].map((key) => takeBackOwnAccount(deps, shops, "shop", key)),
    );
    expect(ends.filter(({ status }) => status === "fulfilled")).toHaveLength(12);
    expect(await mine()).toEqual({ lent: false, total: 0 });
    expect([await toldOf("connected"), await toldOf("removed")]).toEqual([12, 12]);
  });

  test("one lent as all are taken back is there with a yes, or gone with it", async () => {
    for (let round = 0; round < 15; round++) {
      await lend(`first ${round}`);
      await Promise.all([lend(`second ${round}`), takeBackOwnAccount(deps, shops, "shop")]);
      const { lent, total } = await mine();
      expect({ round, lent }).toEqual({ round, lent: (total ?? 0) > 0 });
      if (lent) await takeBackOwnAccount(deps, shops, "shop");
    }
  });
});
