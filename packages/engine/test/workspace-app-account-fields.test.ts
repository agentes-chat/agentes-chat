/** A field of an App account that says where its value is found, and one that may stay empty (ADR 0408 §1, §7). */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { request as httpRequest } from "node:http";
import {
  type AccountGiven,
  checkAppAccounts,
  connectAppAccount,
  createLocalKeyWrapper,
  createVaultItem,
  listAppAccounts,
  sweepAppAccounts,
  updateVaultItem,
} from "../src/index";
import { type ExecutionsApp, executionsApp, executionsSandbox, type Outside } from "./executions-app";

setDefaultTimeout(60_000);

let seen: { key: string | null; second: string | null }[] = [];
let service: Bun.Server<undefined>;
/** What happens while the service has a request of the app's and hasn't answered. */
let meanwhile: (() => Promise<void>) | null = null;
beforeAll(() => {
  service = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch({ headers }) {
      seen.push({ key: headers.get("x-key"), second: headers.get("x-second") });
      await meanwhile?.();
      return new Response("ok");
    },
  });
});
const outside: Outside = {
  request: ((options: Record<string, unknown>, onAnswer: (res: unknown) => void) => {
    const { method, path, headers, hostname } = options;
    const to = { hostname: "127.0.0.1", port: service.port, method, path, agent: false };
    return httpRequest({ ...to, headers: { host: hostname, ...(headers as object) } } as never, onAnswer);
  }) as unknown as Outside["request"],
  resolve: async () => [{ address: "93.184.216.34", family: 4 }],
};

const ASKS = `check: async (ctx: Any) => {
    const { token } = await ctx.accounts.shop.get();
    await fetch("https://api.example.com/", { headers: { "x-key": token } });
    return { as: "The shop" };
  }`;
/** `needs`: the fields of the three that have to be filled in. `check`: it asks the service before one is connected. */
const indexOf = (needs: string[] = [], check = false) => {
  const optional = (field: string) => (needs.includes(field) ? "" : ", optional: true");
  return `import { AppError, account, defineApp, plain, query, secret, secrets, z } from "@agenteschat/app";
// biome-ignore lint/suspicious/noExplicitAny: read as the platform gives it.
type Any = any;
export default defineApp({ name: "Shop", description: "Orders of a shop", language: "en",
  accounts: { shop: account({ scope: "app", hosts: ["api.example.com"], auth: secrets({
    token: secret({ label: "Token", help: "In the shop, under Settings, then API" }),
    pin: secret({ label: "PIN", readable: true${optional("pin")} }),
    second: secret({ label: "Second token"${optional("second")} }),
    place: plain({ label: "Shop number"${optional("place")} }),
  })${check ? `, ${ASKS}` : ""} }) },
  tools: {
    holds: query({ description: "What it holds", input: z.object({}) }, async (ctx: Any) => {
      const { token, pin, second, place } = await ctx.accounts.shop.get();
      return { token: typeof token, pin: pin ?? null, second: second ?? null, place: place ?? null };
    }),
    sends: query({ description: "Calls the shop", input: z.object({ second: z.string().optional() }) }, async (ctx: Any, { second }) => {
      const { token } = await ctx.accounts.shop.get();
      await fetch("https://api.example.com/", { headers: { "x-key": token, ...(second ? { "x-second": second } : {}) } });
    }),
    says: query({ description: "Fails", input: z.object({}) }, () => { throw new AppError("odd", "It is all legible"); }),
  },
});
`;
};

const sandbox = executionsSandbox();
afterAll(() => {
  service.stop(true);
  return sandbox.close();
});
let a: ExecutionsApp;
beforeEach(async () => {
  seen = [];
  meanwhile = null;
  a = await executionsApp(sandbox, { "index.ts": indexOf() }, outside);
});
afterEach(() => a.close());

const shop = async () => {
  const [one] = await listAppAccounts(a.f.db, a.asking);
  if (!one) throw new Error("the app has no account");
  return one;
};
const connect = async (fields: AccountGiven["fields"]) =>
  connectAppAccount(a.deps, a.asking, "shop", { over: (await shop()).form?.over ?? null, fields });
const TOKEN = { value: "a-token-long-enough" };
const keep = { keep: true } as const;
const failure = (call: Promise<unknown>) =>
  call.then(
    () => null,
    ({ failure }) => failure,
  );
const code = (call: Promise<unknown>) =>
  call.then(
    () => null,
    ({ code, params }) => ({ code, field: params?.field }),
  );

test("whoever fills it in reads where a value is found and which may stay empty", async () => {
  expect((await shop()).form?.fields).toMatchObject([
    { name: "token", help: "In the shop, under Settings, then API", optional: false },
    { name: "pin", help: null, optional: true },
    { name: "second", optional: true },
    { name: "place", optional: true },
  ]);
  expect(await code(connect({ pin: { value: "123456" } }))).toEqual({
    ...{ code: "workspace_app.account_field_missing", field: "token" },
  });
});

describe("left empty", () => {
  beforeEach(async () => {
    expect(await connect({ token: TOKEN, pin: { value: "" }, second: { value: "  " } })).toBeNull();
  });

  test("it is missing in the code, and hides nothing of what the app says", async () => {
    expect(await shop()).toMatchObject({ state: "connected", why: null });
    expect(await a.call("holds")).toEqual({ token: "string", pin: null, second: null, place: null });
    await a.call("sends");
    expect(seen).toEqual([{ key: TOKEN.value, second: null }]);
    expect(await failure(a.call("says"))).toMatchObject({ message: "It is all legible" });
  });

  test("one is filled in later, and emptied again, while the others stay", async () => {
    const kept = async () => (await shop()).form?.fields.filter(({ kept }) => kept).map(({ name }) => name);
    expect(await kept()).toEqual(["token"]);
    await connect({ token: keep, pin: { value: "123456" }, second: { value: "" }, place: { value: "7" } });
    expect(await kept()).toEqual(["token", "pin", "place"]);
    // Whoever leaves one out of what they send loses nothing of it.
    await connect({ token: keep, second: { value: "another-token" } });
    expect(await a.call("holds")).toMatchObject({
      pin: "123456",
      place: "7",
      second: expect.stringMatching(/^standin_/),
    });
    await connect({ token: keep, pin: { value: "" }, second: keep, place: keep });
    expect(await a.call("holds")).toMatchObject({ pin: null, place: "7" });
    expect(await kept()).toEqual(["token", "second", "place"]);
  });

  test("a Stand-in the code kept from before is no text the service gets: the call says which field is empty", async () => {
    await connect({ token: keep, second: { value: "another-token" } });
    const { second } = await a.call("holds");
    await a.call("sends", { second });
    expect(seen.at(-1)?.second).toBe("another-token");
    await connect({ token: keep, second: { value: "" } });
    expect(await failure(a.call("sends", { second }))).toMatchObject({
      ...{ code: "not_bound", what: "shop.second", reason: "empty", retryable: false },
    });
    expect(seen).toHaveLength(1);
  });

  test("a Version that needs it asks for it, and one that doesn't any more asks nobody", async () => {
    expect(await a.submit({ "index.ts": indexOf(["pin"]) }, 1)).toMatchObject({ live: true });
    expect(await shop()).toMatchObject({ state: "needs_reconnect", why: "fields" });
    expect(await failure(a.call("holds"))).toMatchObject({ code: "needs_reconnect", reason: "fields" });
    expect(await code(connect({ token: keep, pin: { value: "" } }))).toMatchObject({ field: "pin" });
    await a.submit({ "index.ts": indexOf() }, 2);
    expect(await shop()).toMatchObject({ state: "connected", why: null });
    await a.submit({ "index.ts": indexOf(["pin"]) }, 3);
    await connect({ token: keep, pin: { value: "123456" } });
    expect(await a.call("holds")).toMatchObject({ pin: "123456" });
  });

  test("a Version that needs it and goes live while the account is checked: it isn't kept without it", async () => {
    expect(await a.submit({ "index.ts": indexOf([], true) }, 1)).toMatchObject({ live: true });
    meanwhile = async () => {
      meanwhile = null;
      expect(await a.submit({ "index.ts": indexOf(["pin"], true) }, 2)).toMatchObject({ live: true });
    };
    expect(await code(connect({ token: TOKEN }))).toMatchObject({ code: "workspace_app.account_changed" });
    expect(await shop()).toMatchObject({ state: "needs_reconnect", why: "fields" });
    expect(await connect({ token: TOKEN, pin: { value: "123456" } })).toBeNull();
    expect(await shop()).toMatchObject({ state: "connected" });
  });

  test("the server that starts again finds nothing wrong with it", async () => {
    const same = createLocalKeyWrapper("the secret of a test's server, thirty-two or more");
    await checkAppAccounts({ db: a.f.db, keyWrappers: [same] });
    expect(await shop()).toMatchObject({ state: "connected" });
  });
});

describe("of a Vault item", () => {
  const item = (secret?: string) =>
    createVaultItem({ ...a.deps, sources: {} }, a.f.owner.id, a.f.org.id, {
      ...{ kind: "login" as const, scope: "team" as const, title: "Shop", website: "https://shop.example.com" },
      ...{ username: "7", secret },
      access: { everyone: true, roleIds: [], userIds: [], allAgents: false, agentIds: [] },
    });
  const change = (id: string, to: { secret: string } | { username: string }) =>
    updateVaultItem({ ...a.deps, sources: {} }, a.f.owner.id, a.f.org.id, id, to);

  test("one that has no such value leaves the field empty, until it has one", async () => {
    const { id } = await item();
    expect(await connect({ token: TOKEN, second: { item: id }, place: { item: id } })).toBeNull();
    await sweepAppAccounts({ db: a.f.db });
    expect(await shop()).toMatchObject({ state: "connected" });
    expect(await a.call("holds")).toMatchObject({ second: null, place: "7" });
    const second = (await shop()).form?.fields.find(({ name }) => name === "second");
    expect(second?.kept).toMatchObject({ item: { title: "Shop" } });
    // Filled in anew with the item kept as it is.
    expect(await connect({ token: keep, second: keep, place: keep })).toBeNull();
    await change(id, { secret: "the-item-has-one-now" });
    expect((await a.call("holds")).second).toStartWith("standin_");
    await change(id, { username: "" });
    expect(await shop()).toMatchObject({ state: "connected" });
    expect(await a.call("holds")).toMatchObject({ place: null });
  });

  test("one that has none is asked for by a Version that needs it", async () => {
    const { id } = await item();
    await connect({ token: TOKEN, second: { item: id } });
    await a.submit({ "index.ts": indexOf(["second"]) }, 1);
    expect(await shop()).toMatchObject({ state: "needs_reconnect", why: "vault_empty" });
    await a.submit({ "index.ts": indexOf() }, 2);
    expect(await shop()).toMatchObject({ state: "connected", why: null });
  });
});
