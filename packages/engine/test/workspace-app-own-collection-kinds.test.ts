/**
 * Many accounts of each person's own, of every kind there is one of: filled in, with a certificate and a Vault item among
 * what they hold, and signed in to by the app's own code.
 */
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { APP_ACCOUNTS_IN_ONE } from "@agenteschat/adapters";
import { and, eq, isNull, schema, sql } from "@agenteschat/db";
import {
  type AccountFieldGiven,
  type AccountLends,
  appAccess,
  appAccountOfKey,
  changeAppAccess,
  connectAppAccount,
  createVaultItem,
  decideReachRequest,
  getVaultItem,
  lendOwnAccount,
  listAccountKeys,
  listAppAccounts,
  listLentApps,
  makeVersionLive,
  openAppPage,
  removeVaultItemApp,
  takeBackOwnAccount,
} from "../src/index";
import { hasOpenssl, makeCertificate, packCertificate } from "./certificate-files";
import { executionsSandbox } from "./executions-app";
import { addMember } from "./fixtures";
import { type HeldApp, heldApp } from "./held-app";
import { PORTAL_TABLES, type PortalService, portalApp, portalService } from "./portals-app";

setDefaultTimeout(60_000);
const sandbox = executionsSandbox();
afterAll(() => sandbox.close());
let portal: PortalService;
let h: HeldApp;
let bia = "";
beforeEach(() => {
  portal = portalService();
  for (const user of ["ada", "bob"]) portal.doors.set(user, `${user}'s password`);
});
afterEach(async () => {
  await h.close();
  portal.stop();
}, 60_000);

async function opens(index: string, tables: Record<string, string> = PORTAL_TABLES) {
  h = await heldApp(sandbox, { index, ...tables }, portal);
  bia = (await addMember(h.f.db, h.f.org.id, "member", "Bia")).id;
  const changes = [{ who: { type: "person" as const, id: bia }, level: "use" as const }];
  const { request } = await changeAppAccess(h.deps, h.asking, { changes });
  if (request) await approve(request);
  await h.settle();
}
/** Another Version takes the place of the first. */
async function becomes(index: string, tables: Record<string, string> = PORTAL_TABLES) {
  expect(await h.submit({ "index.ts": index, ...tables }, 1)).toMatchObject({ ok: true });
  const { request } = await appAccess(h.f.db, h.asking);
  // Approving what it asks for makes it live.
  if (request) await approve(request);
  else await makeVersionLive(h.deps, h.asking, { version: 2, live: 1 });
  await h.settle();
}
const asked = async () => (await openAppPage(h.deps, as(bia))).lending;
const approve = ({ id, pieces }: { id: string; pieces: { id: string }[] }) =>
  decideReachRequest(
    h.deps,
    { ...h.asking, request: id },
    pieces.map(({ id }) => ({ id })),
  );
const as = (userId: string) => ({ ...h.asking, userId });
const HOSTS = ["portal.example.com"];
const lends = (away = false, fields = ["user"]): AccountLends => ({ away, hosts: HOSTS, fields });
const connect = (key: string, fields: Record<string, AccountFieldGiven>, userId = bia, its = lends()) =>
  connectAppAccount(h.deps, as(userId), "portal", { key, over: null, lends: its, fields });
const typed = (user: string): Record<string, AccountFieldGiven> => ({
  user: { value: user },
  password: { value: `${user}'s password` },
});
const code = (call: Promise<unknown>) =>
  call.then(
    () => null,
    ({ failure, code }) => failure?.code ?? code,
  );
const its = async (userId = bia, name = "portal") => {
  const found = (await listAppAccounts(h.f.db, as(userId))).find(({ account }) => account === name);
  if (!found) throw new Error("the app has no such account");
  return found;
};
const notices = async () => {
  const { notifications } = schema;
  const open = and(eq(notifications.kind, "workspace_app_account"), isNull(notifications.doneAt));
  return (await h.f.db.select().from(notifications).where(open)).map(({ userId, source, latest }) => ({
    ...{ userId, source, latest },
  }));
};

describe("filled in", () => {
  test.if(hasOpenssl)("with a certificate and a Vault item, each by itself", async () => {
    await opens(portalApp({ certificate: true, scope: "person" }));
    const vault = { ...h.deps, sources: {} };
    const { id } = await createVaultItem(vault, h.f.owner.id, h.f.org.id, {
      ...{ kind: "login" as const, scope: "team" as const, title: "Portal", website: "https://portal.example.com" },
      ...{ username: "ada", secret: "ada's password" },
      access: { everyone: true, roleIds: [], userIds: [], allAgents: false, agentIds: [] },
    });
    const file = packCertificate(makeCertificate({ name: "/CN=Bia Example" }), { password: "of the file" });
    const company = { file, password: "of the file" };
    for (const key of ["north", "south"])
      expect(await connect(key, { user: { value: "ada" }, password: { item: id }, company })).toBeNull();
    expect(await connect("west", { ...typed("bob"), company })).toBeNull();
    expect(await h.call("visit", { key: "north" }, bia)).toEqual({ status: 200, text: "Client of ada" });
    expect(await h.call("visit", { key: "west" }, bia)).toEqual({ status: 200, text: "Client of bob" });
    expect((await h.call("holds", { key: "west" }, bia)).password).toMatch(/^standin_/);
    // Whoever manages the item reads that the app uses it, and not which ones of Bia's do.
    const { apps } = await getVaultItem(vault, h.f.owner.id, h.f.org.id, id);
    expect(apps.map(({ fields }) => fields)).toEqual([
      [{ account: "portal", field: "password", pointedByUserId: bia }],
    ]);
    await removeVaultItemApp(vault, h.f.owner.id, h.f.org.id, id, h.app.id);
    expect(await code(h.call("visit", { key: "north" }, bia))).toBe("needs_reconnect");
    expect(await h.call("visit", { key: "west" }, bia)).toMatchObject({ status: 200 });
    expect((await listAccountKeys(h.f.db, as(bia), "portal", { own: true })).keys).toMatchObject([
      { key: "north", why: "vault_removed" },
      { key: "south", why: "vault_removed" },
      { key: "west", why: null, mayConnect: true, mayDisconnect: true },
    ]);
    // One notice, with how many, and for her alone.
    await h.settle();
    expect(await notices()).toMatchObject([
      { userId: bia, source: { own: true }, latest: { title: "portal", accounts: 2 } },
    ]);
  });

  test("what a later Version wants more of is asked once, for all of them", async () => {
    await opens(portalApp({ scope: "person" }));
    await connect("ada", typed("ada"), bia, lends(true));
    await connect("bob", typed("bob"), bia, lends(true));
    // The code reads the password from now on.
    const reads = { "index.ts": portalApp({ scope: "person", readable: true }), ...PORTAL_TABLES };
    expect(await h.submit(reads, 1)).toMatchObject({ ok: true, live: false });
    const { request } = await appAccess(h.f.db, h.asking);
    await approve(request as NonNullable<typeof request>);
    await h.settle();
    expect(await code(h.call("visit", { key: "ada" }, bia))).toBe("not_lent");
    expect((await its()).own).toMatchObject({ newFields: ["password"] });
    expect((await openAppPage(h.deps, as(bia))).lending).toEqual({
      shows: "strip",
      why: "new_field",
      account: "portal",
    });
    expect(await notices()).toMatchObject([{ userId: bia, latest: { title: "portal", reason: "new_field" } }]);
    await lendOwnAccount(h.deps, as(bia), "portal", { over: null, ...lends(true, ["user", "password"]) });
    await h.settle();
    expect(await notices()).toEqual([]);
    for (const key of ["ada", "bob"]) expect(await h.call("visit", { key }, bia)).toMatchObject({ status: 200 });
    expect((await h.call("holds", { key: "ada" }, bia)).password).toBe("ada's password");
  });

  test("lent anew, what they put away before is asked once more", async () => {
    await opens(portalApp({ scope: "person" }));
    await connect("ada", typed("ada"), bia, lends(true));
    await becomes(portalApp({ scope: "person", readable: true }));
    expect(await notices()).toMatchObject([{ userId: bia, latest: { reason: "new_field" } }]);
    await h.f.db.update(schema.notifications).set({ doneAt: new Date(), doneByUser: true });
    await h.settle();
    expect(await notices()).toEqual([]);
    await takeBackOwnAccount(h.deps, as(bia), "portal");
    // From a page that was open since before the Version that reads more.
    await connect("ada", typed("ada"), bia, lends(true));
    await h.settle();
    expect(await notices()).toMatchObject([{ userId: bia, latest: { reason: "new_field" } }]);
  });

  test("one account that is many by now is asked for as such, and what was there can be taken back", async () => {
    await opens(
      portalApp({ scope: "person" }).replace("many: true, ", "").replace("portal.get(key);", "portal.get();"),
    );
    const one = { over: null, lends: lends(true), fields: typed("ada") };
    expect(await connectAppAccount(h.deps, as(bia), "portal", one)).toBeNull();
    await becomes(portalApp({ scope: "person" }));
    expect(await asked()).toMatchObject({ why: "not_lent", account: "portal" });
    const both = async () =>
      (await listAppAccounts(h.f.db, as(bia))).map(({ many, own }) => ({ many: many !== null, lent: own?.lent }));
    // What the app asks for now has none of theirs yet, and what it held stands beside it.
    expect(await both()).toEqual([
      { many: true, lent: false },
      { many: false, lent: true },
    ]);
    expect(await connect("ada", typed("ada"), bia, { ...lends(true), was: true })).toBeNull();
    expect(await asked()).toBeNull();
    await takeBackOwnAccount(h.deps, as(bia), "portal", "ada");
    expect(await both()).toEqual([
      { many: true, lent: false },
      { many: false, lent: true },
    ]);
    await takeBackOwnAccount(h.deps, as(bia), "portal");
    expect(await both()).toEqual([{ many: true, lent: false }]);
  });

  test("one is filled in anew by its key, and each person has room for as many as a collection has", async () => {
    await opens(portalApp({ scope: "person" }));
    await connect("ada", typed("ada"));
    expect(await code(connect("ada", typed("ada")))).toBe("workspace_app.account_key_taken");
    const { form, connectedAs } = await appAccountOfKey(h.f.db, as(bia), "portal", "ada", true);
    expect(connectedAs).toBe("Client of ada");
    const given = { key: "ada", over: form?.over ?? null, lends: lends(), fields: typed("bob") };
    expect(await connectAppAccount(h.deps, as(bia), "portal", given)).toBeNull();
    expect(await h.call("visit", { key: "ada" }, bia)).toMatchObject({ text: "Client of bob" });
    const { id, orgId } = h.app;
    await h.f.db.execute(sql`insert into workspace_app_accounts (id, org_id, app_id, account, key, person_user_id, revision)
      select gen_random_uuid(), ${orgId}, ${id}, 'portal', 'other-' || n, ${bia}, gen_random_uuid()
      from generate_series(2, ${APP_ACCOUNTS_IN_ONE}) n`);
    expect(await code(connect("bob", typed("bob")))).toBe("workspace_app.accounts_full");
    expect(await connect("bob", typed("bob"), h.f.owner.id)).toBeNull();
  });
});

/** An app whose code signs in to as many as a person has, by keys of its own. */
const LINES = `import { account, defineApp, held, mutation, query, z } from "@agenteschat/app";
type Any = any;
const Which = z.object({ key: z.string(), person: z.string().optional() });
const whose = (person?: string) => person === undefined ? undefined : { person };
export default defineApp({ name: "Lines", description: "Each person's lines", language: "en",
  accounts: { line: account({ scope: "person", many: true, hosts: ["portal.example.com"], auth: held(), reconnectAt: "/lines" }) },
  tools: {
    lines: query({ description: "Theirs", input: z.object({}) }, (ctx: Any) => ctx.accounts.line.list()),
    pair: mutation({ description: "Pairs one", input: Which }, (ctx: Any, { key, person }) =>
      ctx.accounts.line.connected(key, { as: "Line " + key }, whose(person))),
    uses: query({ description: "Asks for one", input: Which }, async (ctx: Any, { key, person }) => {
      await ctx.accounts.line.get(key, whose(person));
      return "it is there";
    }),
    dead: mutation({ description: "Says one is over", input: Which }, (ctx: Any, { key }) => ctx.accounts.line.needsReconnect(key, "Unpaired")),
    drop: mutation({ description: "Drops one", input: Which }, (ctx: Any, { key }) => ctx.accounts.line.remove(key)),
  },
});
`;

describe("signed in to by the app's code", () => {
  beforeEach(() => opens(LINES, {}), 60_000);
  const letHold = (userId = bia) =>
    connectAppAccount(h.deps, as(userId), "line", { over: null, lends: { away: false, hosts: HOSTS, fields: [] } });

  test("once they said it may, as many as they add on its page", async () => {
    expect(await code(h.call("pair", { key: "home" }, bia))).toBe("not_lent");
    expect(await code(h.call("lines", {}, bia))).toBe("not_lent");
    expect((await openAppPage(h.deps, as(bia))).lending).toMatchObject({ shows: "card", why: "not_lent" });
    await letHold();
    expect(await h.call("lines", {}, bia)).toEqual([]);
    expect((await openAppPage(h.deps, as(bia))).lending).toBeNull();
    expect(await its(bia, "line")).toMatchObject({ state: "not_connected", own: { lent: true }, mayDisconnect: true });
    expect(await listLentApps(h.f.db, { orgId: h.app.orgId, userId: bia })).toMatchObject([
      { accounts: [{ account: "line", many: 0, needsReconnect: false }] },
    ]);
    await h.call("pair", { key: "home" }, bia);
    await h.call("pair", { key: "work" }, bia);
    expect(await h.call("uses", { key: "work" }, bia)).toBe("it is there");
    expect(await code(h.call("uses", { key: "home" }, h.f.owner.id))).toBe("not_lent");
    await h.call("dead", { key: "home" }, bia);
    expect(await h.call("lines", {}, bia)).toEqual([
      { key: "home", state: "needs_reconnect" },
      { key: "work", state: "connected" },
    ]);
    expect((await openAppPage(h.deps, as(bia))).lending).toMatchObject({ why: "needs_reconnect", account: "line" });
  });

  test("the ones they let it hold are one by now, which they can let it hold as well", async () => {
    await letHold();
    await becomes(LINES.replace("many: true, ", ""), {});
    expect(await asked()).toMatchObject({ why: "not_lent", account: "line" });
    await letHold();
    expect(await asked()).toBeNull();
    expect(await its(bia, "line")).toMatchObject({ many: null, why: "unpaired", own: { lent: true, away: false } });
  });

  test("taking one back leaves the yes, and taking all back ends it", async () => {
    await letHold();
    await h.call("pair", { key: "home" }, bia);
    await takeBackOwnAccount(h.deps, as(bia), "line", "home");
    expect(await h.call("lines", {}, bia)).toEqual([]);
    await h.call("pair", { key: "home" }, bia);
    await h.call("drop", { key: "home" }, bia);
    expect((await its(bia, "line")).own).toMatchObject({ lent: true });
    await takeBackOwnAccount(h.deps, as(bia), "line");
    expect(await code(h.call("pair", { key: "home" }, bia))).toBe("not_lent");
    expect(await code(takeBackOwnAccount(h.deps, as(bia), "line"))).toBe("workspace_app.no_account");
  });
});
