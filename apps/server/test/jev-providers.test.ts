import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { browser, createTestServer, signUp, type TestServer } from "./harness";

let t: TestServer | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

/** A fake provider: it speaks TypeSafe's protocol, and it records where it was called. */
function provider(status = 200) {
  const urls: string[] = [];
  const auths: string[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    urls.push(url);
    auths.push(new Headers(init.headers).get("authorization") ?? "");
    return Response.json(
      status < 300 ? { answers: { ok: { noul: 1 } } } : { detail: { error_type: "authentication_error" } },
      { status },
    );
  }) as unknown as typeof globalThis.fetch;
  return { fetch, urls, auths };
}

async function server(options: { env?: Record<string, string>; status?: number } = {}) {
  const p = provider(options.status);
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true", ...options.env }, jevFetch: p.fetch });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const other = browser(t);
  await signUp(other, "other@example.com");
  return { t, owner, other, p };
}

const PROVIDER = {
  name: "Laya (local)",
  baseUrl: "http://127.0.0.1:8000",
  model: "multilingual",
};

test("only the installation's first account reaches it: signed out 401, anyone else 404", async () => {
  const { t, owner, other } = await server();
  expect((await browser(t)("/api/app/jev/providers")).status).toBe(401);
  expect((await other("/api/app/jev/providers")).status).toBe(404);
  expect((await other("/api/app/jev/providers", { method: "PUT", json: PROVIDER })).status).toBe(404);
  expect((await other("/api/app/jev/providers/Laya%20(local)/activate", { method: "POST", json: {} })).status).toBe(
    404,
  );
  expect((await other("/api/app/jev/providers/Laya%20(local)/check", { method: "POST", json: {} })).status).toBe(404);
  expect((await other("/api/app/jev/providers/Laya%20(local)", { method: "DELETE" })).status).toBe(404);
  expect((await owner("/api/app/jev/providers")).status).toBe(200);
});

test("on agentes.chat itself nobody has it", async () => {
  const origin = "https://app.agentes.chat";
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true", PUBLIC_URL: origin } });
  const first = browser(t);
  await signUp(first, "first@example.com");
  expect((await first("/api/app/jev/providers")).status).toBe(404);
  expect((await first("/api/app/jev/providers", { method: "PUT", json: PROVIDER, origin })).status).toBe(404);
});

test("a provider is added, shown by its last 4 only, and its key never leaves the server", async () => {
  const { t, owner, other } = await server();
  const otherOrg = await other("/api/app/organizations", { json: { name: "Beta" } });
  expect(otherOrg.status).toBe(201);
  const ownerOrg = await owner("/api/app/organizations", { json: { name: "Acme" } });
  const orgId = async (r: Response) => ((await r.json()) as { organization: { id: string } }).organization.id;
  const saved = await owner("/api/app/jev/providers", {
    method: "PUT",
    json: { ...PROVIDER, apiKey: "sk-local_do_not_leak_9f2c" },
  });
  expect(saved.status).toBe(200);
  const text = await saved.text();
  expect(text).not.toContain("do_not_leak");
  expect(JSON.parse(text)).toEqual({
    name: "Laya (local)",
    baseUrl: "http://127.0.0.1:8000",
    model: "multilingual",
    hasKey: true,
    keyHint: "9f2c",
    active: true,
  });

  const list = (await (await owner("/api/app/jev/providers")).json()) as unknown[];
  expect(list).toHaveLength(1);
  expect(JSON.stringify(list)).not.toContain("do_not_leak");

  // The row keeps the key sealed, and the change is in every workspace's audit log.
  const [row] = await t.db.select().from(schema.jevProviders);
  expect(row?.keyHint).toBe("9f2c");
  expect(JSON.stringify(row)).not.toContain("do_not_leak");
  const audit = await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "jev.provider_saved"));
  // The change is in every workspace's audit log, the owner of the installation's changes it.
  expect(audit.map((a) => a.orgId).sort()).toEqual([await orgId(ownerOrg), await orgId(otherOrg)].sort());
  expect(JSON.stringify(audit)).not.toContain("do_not_leak");
});

test("the check asks the provider itself, at its own address", async () => {
  const { owner, p } = await server();
  await owner("/api/app/jev/providers", { method: "PUT", json: PROVIDER });
  const checked = await owner("/api/app/jev/providers/Laya%20(local)/check", { method: "POST", json: {} });
  expect(checked.status).toBe(200);
  expect(await checked.json()).toMatchObject({ name: "Laya (local)", state: "ok" });
  expect(p.urls).toEqual(["http://127.0.0.1:8000/v1/systemone"]);
  // A provider that wants no key: no authorization header at all.
  expect(p.auths).toEqual([""]);
});

test("a key it refuses is said as such", async () => {
  const { owner } = await server({ status: 401 });
  await owner("/api/app/jev/providers", { method: "PUT", json: PROVIDER });
  const checked = await owner("/api/app/jev/providers/Laya%20(local)/check", { method: "POST", json: {} });
  expect(await checked.json()).toMatchObject({ state: "invalid" });
});

test("one at a time: the one in use stops being it, and removing it leaves Jev on TypeSafe", async () => {
  const { owner } = await server();
  await owner("/api/app/jev/providers", { method: "PUT", json: PROVIDER });
  await owner("/api/app/jev/providers", {
    method: "PUT",
    json: { ...PROVIDER, name: "LiteLLM", baseUrl: "http://gateway.internal" },
  });
  const list = (await (await owner("/api/app/jev/providers")).json()) as { name: string; active: boolean }[];
  expect(list.find((p) => p.name === "LiteLLM")?.active).toBe(true);
  expect(list.find((p) => p.name === "Laya (local)")?.active).toBe(false);

  const activated = await owner("/api/app/jev/providers/Laya%20(local)/activate", { method: "POST", json: {} });
  expect(activated.status).toBe(200);
  const after = (await (await owner("/api/app/jev/providers")).json()) as { name: string; active: boolean }[];
  expect(after.find((p) => p.name === "Laya (local)")?.active).toBe(true);

  const removed = await owner("/api/app/jev/providers/Laya%20(local)", { method: "DELETE" });
  expect(removed.status).toBe(200);
  expect((await (await owner("/api/app/jev/providers")).json()) as unknown[]).toHaveLength(1);
  // With no provider left, Jev is on TypeSafe's own API again.
  expect(await (await owner("/api/app/jev")).json()).toMatchObject({ source: null, state: "off" });
});

test("an address that isn't one, or a model that can't be a name: 422 and nothing stored", async () => {
  const { t, owner } = await server();
  for (const input of [
    { ...PROVIDER, baseUrl: "127.0.0.1:8000" },
    { ...PROVIDER, baseUrl: "ftp://decision.internal" },
    { ...PROVIDER, model: "two words" },
  ]) {
    const res = await owner("/api/app/jev/providers", { method: "PUT", json: input });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("jev_provider_invalid");
  }
  expect(await t.db.select().from(schema.jevProviders)).toEqual([]);
});

test("JEV_CHANNEL=typesafe pins TypeSafe: an address in the environment, and the saved one, are both ignored", async () => {
  const { owner, p } = await server({
    env: {
      TYPESAFE_API_KEY: "ts_key_0000",
      JEV_PROVIDER_BASE_URL: "http://127.0.0.1:8000",
      JEV_PROVIDER_MODEL: "multilingual",
      JEV_CHANNEL: "typesafe",
    },
  });
  // The owner's own one is ignored too: it can be saved, and it is not the one Jev is called on.
  expect((await owner("/api/app/jev/providers", { method: "PUT", json: PROVIDER })).status).toBe(200);
  const checked = await owner("/api/app/jev/check", { method: "POST", json: {} });
  expect(checked.status).toBe(200);
  // The real call went to TypeSafe's own API, through the installation's key.
  expect(p.urls).toEqual(["https://api.typesafe.ai/v1/systemone"]);
  expect(p.auths).toEqual(["Bearer ts_key_0000"]);
});
