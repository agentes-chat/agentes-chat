import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { monthStartUtc, sealSecret } from "@agenteschat/engine";
import {
  type Browser,
  browser,
  createTestServer,
  deletionCode,
  deletionsDue,
  signUp,
  type TestServer,
} from "./harness";

let t: TestServer | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

const SECRET_KEY = "ts_live_do_not_leak_9f2c";

/** A fake TypeSafe (or OpenRouter) that answers every call with `status`, and records who was called with what. */
function typesafe(status = 200) {
  const calls: string[] = [];
  const urls: string[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push(new Headers(init.headers).get("authorization") ?? "");
    urls.push(url);
    return Response.json(status < 300 ? { answers: { ok: { noul: 1 } } } : { detail: {} }, { status });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls, urls };
}

/** A provider key sealed as Provider keys keeps it, written straight to its table. */
async function providerKey(t: TestServer, orgId: string, provider: string, apiKey: string, revoked = false) {
  const id = crypto.randomUUID();
  const sealed = await sealSecret(t.adapters.keyWrapper, apiKey, `provider-credential|${orgId}|${id}`);
  await t.db.insert(schema.providerCredentials).values({
    id,
    orgId,
    provider,
    label: provider,
    secretCiphertext: sealed.ciphertext,
    wrappedDataKey: sealed.wrappedDataKey,
    kekId: sealed.kekId,
    keyHint: apiKey.slice(-4),
    revokedAt: revoked ? new Date() : null,
  });
  return id;
}

async function server(options: { env?: Record<string, string>; status?: number } = {}) {
  const ts = typesafe(options.status);
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true", ...options.env }, jevFetch: ts.fetch });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const other = browser(t);
  await signUp(other, "other@example.com");
  return { t, owner, other, ts };
}

const org = async (b: Browser, name: string) =>
  ((await (await b("/api/app/organizations", { json: { name } })).json()) as { organization: { id: string } })
    .organization.id;

test("only the installation's first account reaches it: signed out 401, anyone else 404", async () => {
  const { t, owner, other } = await server();
  expect((await browser(t)("/api/app/jev")).status).toBe(401);
  expect((await other("/api/app/jev")).status).toBe(404);
  expect((await other("/api/app/jev", { method: "PUT", json: { apiKey: SECRET_KEY } })).status).toBe(404);
  expect((await other("/api/app/jev/check", { json: {} })).status).toBe(404);
  expect((await other("/api/app/jev", { method: "DELETE" })).status).toBe(404);
  const res = await owner("/api/app/jev");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    source: null,
    via: null,
    hint: null,
    state: "off",
    target: null,
    month: { decisions: 0, costUsd: 0 },
  });
});

test("on agentes.chat itself nobody has it", async () => {
  const origin = "https://app.agentes.chat";
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true", PUBLIC_URL: origin } });
  const first = browser(t);
  const signedUp = await first("/api/auth/sign-up/email", {
    json: { email: "first@example.com", password: "correct horse battery", name: "First" },
    origin,
  });
  expect(signedUp.status).toBe(200);
  expect((await first("/api/app/jev")).status).toBe(404);
  expect((await first("/api/app/jev", { method: "PUT", json: { apiKey: SECRET_KEY }, origin })).status).toBe(404);
});

test("a key TypeSafe refuses, or one that can't be a key: 422 and nothing stored", async () => {
  const { t, owner, ts } = await server({ status: 401 });
  const res = await owner("/api/app/jev", { method: "PUT", json: { apiKey: SECRET_KEY } });
  expect(res.status).toBe(422);
  expect(((await res.json()) as { error: { code: string } }).error.code).toBe("jev_key_invalid");
  // Pasted with curly quotes, a zero-width space or a space: refused before TypeSafe is asked.
  for (const apiKey of [`“${SECRET_KEY}”`, "ts_live\u200b_9f2c", "ts with spaces"]) {
    expect((await owner("/api/app/jev", { method: "PUT", json: { apiKey } })).status).toBe(422);
  }
  expect(ts.calls).toHaveLength(1);
  expect(await t.db.select().from(schema.instanceSecrets)).toEqual([]);
  expect((await owner("/api/app/jev", { method: "PUT", json: { apiKey: "short" } })).status).toBe(400);
});

test("saved: shown by its last 4 only, recorded in every workspace without the key; then removed", async () => {
  const { t, owner, other, ts } = await server();
  const acme = await org(owner, "Acme");
  const beta = await org(other, "Beta");
  // Routing decisions name who decides: the cheap model until there is a key.
  expect(t.engine.router?.strategy.name).toBe("llm");
  const saved = await owner("/api/app/jev", { method: "PUT", json: { apiKey: ` ${SECRET_KEY} ` } });
  expect(saved.status).toBe(200);
  expect(t.engine.router?.strategy.name).toBe("jev");
  const text = await saved.text();
  expect(text).not.toContain("do_not_leak");
  expect(JSON.parse(text)).toMatchObject({ source: "settings", hint: "9f2c", state: "ok" });
  expect(ts.calls).toEqual([`Bearer ${SECRET_KEY}`]);
  const read = await (await owner("/api/app/jev")).text();
  expect(read).not.toContain("do_not_leak");
  expect(JSON.parse(read)).toMatchObject({ source: "settings", hint: "9f2c" });

  const audit = await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "jev.key_saved"));
  expect(audit.map((a) => a.orgId).sort()).toEqual([acme, beta].sort());
  expect(JSON.stringify(audit)).not.toContain("do_not_leak");

  // Check again asks TypeSafe once more.
  expect((await owner("/api/app/jev/check", { json: {} })).status).toBe(200);
  expect(ts.calls).toHaveLength(2);

  const removed = await owner("/api/app/jev", { method: "DELETE" });
  expect(await removed.json()).toMatchObject({ source: null, hint: null, state: "off" });
  expect(await t.db.select().from(schema.instanceSecrets)).toEqual([]);
  const gone = await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "jev.key_removed"));
  expect(gone).toHaveLength(2);
});

test("with TYPESAFE_API_KEY set: shown read-only, 409 on save and remove", async () => {
  const { owner } = await server({ env: { TYPESAFE_API_KEY: "ts_env_key_abcd" } });
  expect(await (await owner("/api/app/jev")).json()).toMatchObject({ source: "env", hint: "abcd", state: "ok" });
  const put = await owner("/api/app/jev", { method: "PUT", json: { apiKey: SECRET_KEY } });
  expect(put.status).toBe(409);
  expect(((await put.json()) as { error: { code: string } }).error.code).toBe("jev_key_env");
  expect((await owner("/api/app/jev", { method: "DELETE" })).status).toBe(409);
});

test("ten saves or checks a minute, then 429", async () => {
  const { owner } = await server();
  for (let i = 0; i < 10; i++) {
    expect((await owner("/api/app/jev", { method: "PUT", json: { apiKey: `${SECRET_KEY}${i}` } })).status).toBe(200);
  }
  expect((await owner("/api/app/jev", { method: "PUT", json: { apiKey: SECRET_KEY } })).status).toBe(429);
  expect((await owner("/api/app/jev/check", { json: {} })).status).toBe(429);
});

test("the month: Jev's calls since the 1st (UTC), every workspace together, and nothing else", async () => {
  const { t, owner, other } = await server();
  const acme = await org(owner, "Acme");
  const beta = await org(other, "Beta");
  const start = monthStartUtc(new Date());
  const row = (orgId: string, provider: string, createdAt: Date) => ({
    orgId,
    kind: "router" as const,
    provider,
    model: "jev-latest",
    requestedModel: "jev-latest",
    inputTokens: 1000,
    outputTokens: 0,
    costNanoUsd: 42_000,
    billedTo: "platform",
    createdAt,
  });
  await t.db
    .insert(schema.usageRecords)
    .values([
      row(acme, "typesafe", new Date()),
      row(beta, "typesafe", new Date()),
      row(acme, "typesafe", new Date(start.getTime() - 3600_000)),
      row(acme, "anthropic", new Date()),
    ]);
  const view = (await (await owner("/api/app/jev")).json()) as { month: { decisions: number; costUsd: number } };
  expect(view.month.decisions).toBe(2);
  expect(view.month.costUsd).toBeCloseTo(0.000084, 9);
});

test("once the first account deletes itself, its key goes with it and nobody inherits the card", async () => {
  const { t, owner, other } = await server();
  const beta = await org(other, "Beta");
  expect((await owner("/api/app/jev", { method: "PUT", json: { apiKey: SECRET_KEY } })).status).toBe(200);
  const code = await deletionCode(t, owner, null);
  expect((await owner("/api/app/account", { method: "DELETE", json: { code } })).status).toBe(204);
  await deletionsDue(t);
  expect(await t.db.select().from(schema.instanceSecrets)).toEqual([]);
  const gone = await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "jev.key_removed"));
  expect(gone).toMatchObject([{ orgId: beta, actorType: "system", details: { hint: "9f2c" } }]);
  expect((await other("/api/app/jev")).status).toBe(404);
  expect((await other("/api/app/jev", { method: "PUT", json: { apiKey: SECRET_KEY } })).status).toBe(404);
});

test("once no account is left, the next first account has it", async () => {
  const app = await createTestServer({ env: { ALLOW_SIGNUP: "true" }, jevFetch: typesafe().fetch });
  t = app;
  const first = browser(app);
  await signUp(first, "first@example.com");
  expect((await first("/api/app/jev")).status).toBe(200);
  const code = await deletionCode(app, first, null);
  expect((await first("/api/app/account", { method: "DELETE", json: { code } })).status).toBe(204);
  await deletionsDue(app);
  const next = browser(t);
  await signUp(next, "next@example.com");
  expect((await next("/api/app/jev")).status).toBe(200);
});

test("an OpenRouter key, pasted or the workspace's own, calls Jev through OpenRouter (ADR 0073 §9)", async () => {
  const { t, owner, other, ts } = await server();
  const acme = await org(owner, "Acme");
  const beta = await org(other, "Beta");
  const pasted = await owner("/api/app/jev", { method: "PUT", json: { apiKey: "sk-or-v1-pasted_do_not_leak_1a2b" } });
  expect(pasted.status).toBe(200);
  expect(await pasted.json()).toMatchObject({ source: "settings", via: "openrouter", hint: "1a2b", state: "ok" });
  expect(ts.urls).toEqual(["https://openrouter.ai/api/alpha/decisions"]);

  // The workspace's own: copied as Jev's key, never returned.
  const own = await providerKey(t, acme, "openrouter", "sk-or-v1-workspace_do_not_leak_3c4d");
  const handed = await owner("/api/app/jev", { method: "PUT", json: { orgId: acme, credentialId: own } });
  expect(handed.status).toBe(200);
  const text = await handed.text();
  expect(text).not.toContain("do_not_leak");
  expect(JSON.parse(text)).toMatchObject({ source: "settings", via: "openrouter", hint: "3c4d" });
  expect(ts.calls.at(-1)).toBe("Bearer sk-or-v1-workspace_do_not_leak_3c4d");

  // Not one of its workspace's keys, revoked, or another provider's: 404, nothing changes.
  const anthropic = await providerKey(t, acme, "anthropic", "sk-ant-api03-not_openrouter_5e6f");
  const revoked = await providerKey(t, acme, "openrouter", "sk-or-v1-revoked_key_7a8b", true);
  const betaKey = await providerKey(t, beta, "openrouter", "sk-or-v1-other_workspace_9c0d");
  for (const credentialId of [anthropic, revoked, crypto.randomUUID()]) {
    expect((await owner("/api/app/jev", { method: "PUT", json: { orgId: acme, credentialId } })).status).toBe(404);
  }
  expect((await owner("/api/app/jev", { method: "PUT", json: { orgId: acme, credentialId: betaKey } })).status).toBe(
    404,
  );
  // A workspace the owner isn't in: its keys aren't theirs to hand over.
  expect((await owner("/api/app/jev", { method: "PUT", json: { orgId: beta, credentialId: betaKey } })).status).toBe(
    403,
  );
  expect(await (await owner("/api/app/jev")).json()).toMatchObject({ via: "openrouter", hint: "3c4d" });
});

test("another provider (ADR 0073 §11): saved with its model, its calls there, its target shown", async () => {
  const { owner, ts } = await server();
  const res = await owner("/api/app/jev", {
    method: "PUT",
    json: { apiKey: "oc_zen_key_5678", provider: "opencode", model: "jev-1.13-free", inputPrice: 0 },
  });
  expect(res.status).toBe(200);
  const view = await res.json();
  expect(view).toMatchObject({
    source: "settings",
    hint: "5678",
    state: "ok",
    target: {
      provider: "opencode",
      baseURL: null,
      accountId: null,
      model: "jev-1.13-free",
      visionModel: null,
      inputPrice: 0,
    },
  });
  expect(ts.urls).toEqual(["https://opencode.ai/inference/systemone/v1/systemone"]);
  expect(JSON.stringify(view)).not.toContain("oc_zen_key");

  // Another model on the same key, checked there first.
  const changed = await owner("/api/app/jev/models", {
    method: "PUT",
    json: { model: "jev-1.14", visionModel: "jev-1.14", inputPrice: 0.042 },
  });
  expect(changed.status).toBe(200);
  expect(((await changed.json()) as { target: unknown }).target).toMatchObject({
    provider: "opencode",
    model: "jev-1.14",
    visionModel: "jev-1.14",
  });
  expect(ts.calls.at(-1)).toBe("Bearer oc_zen_key_5678");
});

test("another provider: a model it needs, a Cloudflare account id, a public https address", async () => {
  const { owner, ts } = await server();
  const put = (json: Record<string, unknown>) => owner("/api/app/jev", { method: "PUT", json });
  const code = async (json: Record<string, unknown>) => {
    const res = await put(json);
    return [res.status, ((await res.json()) as { error?: { code?: string } }).error?.code];
  };
  expect(await code({ apiKey: "cc_key_123456", provider: "commandcode" })).toEqual([422, "jev_model_invalid"]);
  expect(
    await code({ apiKey: "cf_token_123456", provider: "cloudflare", accountId: "x", model: "@cf/cloudflare/clef" }),
  ).toEqual([422, "jev_endpoint_invalid"]);
  // ALLOW_SIGNUP: strangers' workspaces would reach this server's network, so no private address and no http.
  expect(
    await code({ apiKey: "gw_key_123456", provider: "other", baseURL: "http://127.0.0.1:9000/v1", model: "m" }),
  ).toEqual([422, "jev_endpoint_invalid"]);
  expect(ts.calls).toEqual([]);
});

test("the models a provider lists: read without a key where the list is public, the saved key only where it is saved", async () => {
  const lists: { url: string; auth: string | null }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const auth = new Headers(init.headers).get("authorization");
    if (url.endsWith("/models")) {
      lists.push({ url, auth });
      return Response.json({
        data: [
          { id: "jev-1.14", type: "decision", name: "Jev 1.14" },
          { id: "big-pickle", type: "chat" },
        ],
      });
    }
    return Response.json({ answers: { ok: { noul: 1 } } });
  }) as unknown as typeof globalThis.fetch;
  t = await createTestServer({ env: { MODEL_ENDPOINTS_PRIVATE: "true" }, jevFetch: fetch });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const list = async (json: Record<string, unknown>) =>
    (await owner("/api/app/jev/models/list", { json })).json() as Promise<{
      models: { id: string; label?: string }[];
      listed: boolean;
    }>;

  expect(await list({ provider: "opencode-go" })).toEqual({
    models: [{ id: "jev-1.14", label: "Jev 1.14" }],
    listed: true,
  });
  expect(lists.at(-1)).toEqual({ url: "https://opencode.ai/inference/go/v1/models", auth: null });
  expect((await list({ provider: "cloudflare", accountId: "0123456789abcdef0123456789abcdef" })).models).toHaveLength(
    3,
  );
  expect((await list({ provider: "commandcode" })).models.map((m) => m.id)).toEqual([
    "typesafe/jev",
    "typesafe/jev-1.14.0",
  ]);

  await owner("/api/app/jev", {
    method: "PUT",
    json: { apiKey: "gw_saved_key_1", provider: "other", baseURL: "http://gw.local/v1", model: "jev-1.14" },
  });
  await list({ provider: "other", baseURL: "http://gw.local/v1" });
  expect(lists.at(-1)).toEqual({ url: "http://gw.local/v1/models", auth: "Bearer gw_saved_key_1" });
  // Another address never gets the saved key: without one typed, its list isn't read.
  const before = lists.length;
  expect(await list({ provider: "other", baseURL: "http://elsewhere.local/v1" })).toEqual({
    models: [],
    listed: false,
  });
  expect(lists.length).toBe(before);
});
