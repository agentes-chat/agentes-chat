import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { eq, schema } from "@agenteschat/db";
import {
  type ComposioConnectors,
  type ConnectorDeps,
  completeOAuth,
  connectorListing,
  createNativeConnectorToolSource,
  setOwnOAuthClient,
  startOAuth,
  type ToolContext,
  ValidationError,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { runContext } from "./mail-fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const ACME = "https://acme.zendesk.com";
const REDIRECT = "https://chat.example.com/api/app/connectors/oauth/callback";
const TOKEN = "zd-fake-access-token";

/**
 * A Zendesk account at acme.zendesk.com, in memory: its token endpoint checks PKCE and the client, its API the
 * bearer. Each call's method, path, query and body are kept.
 */
function fakeZendesk(client = { id: "agentes_chat_local", secret: "fake-client-secret" }) {
  const seen = { challenge: "", tokenForms: [] as URLSearchParams[] };
  const calls: { method: string; host: string; path: string; query: URLSearchParams; body: unknown }[] = [];
  const http = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    if (url.pathname === "/oauth/tokens" && method === "POST") {
      const form = new URLSearchParams(String(init?.body));
      seen.tokenForms.push(form);
      if (form.get("client_id") !== client.id || form.get("client_secret") !== client.secret) {
        return Response.json({ error: "invalid_client" }, { status: 401 });
      }
      const challenge = createHash("sha256")
        .update(form.get("code_verifier") ?? "")
        .digest("base64url");
      if (challenge !== seen.challenge) return Response.json({ error: "invalid_grant" }, { status: 400 });
      return Response.json({ access_token: TOKEN, token_type: "bearer", scope: "read tickets:write" });
    }
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, host: url.host, path: url.pathname, query: url.searchParams, body });
    if (new Headers(init?.headers).get("authorization") !== `Bearer ${TOKEN}`) {
      return Response.json({ error: "Couldn't authenticate you" }, { status: 401 });
    }
    const path = url.pathname.replace(/^\/api\/v2/, "");
    if (path === "/users/me.json") {
      return Response.json({ user: { id: 3001, name: "Ana Suporte", email: "ana@acme.com", role: "agent" } });
    }
    if (path === "/search.json") {
      return Response.json({
        count: 2,
        results: [
          {
            result_type: "ticket",
            id: 42,
            subject: "Não consigo emitir a segunda via",
            status: "open",
            priority: "high",
            requester_id: 77,
            tags: ["iptu"],
            via: { channel: "email" },
            url: "https://acme.zendesk.com/api/v2/tickets/42.json",
            raw_subject: "noise",
          },
          { result_type: "user", id: 77, name: "Carla", email: "carla@example.com", role: "end-user" },
        ],
      });
    }
    if (path === "/tickets/42/comments.json") {
      return Response.json({
        comments: [
          {
            id: 2,
            author_id: 3001,
            plain_body: "Verificando com o setor.",
            public: false,
            created_at: "2026-12-04T10:00:00Z",
          },
          {
            id: 1,
            author_id: 77,
            plain_body: "O boleto não abre.",
            public: true,
            created_at: "2026-12-04T09:00:00Z",
            attachments: [{ file_name: "print.png", content_type: "image/png", size: 1200 }],
          },
        ],
        users: [
          { id: 77, name: "Carla" },
          { id: 3001, name: "Ana Suporte" },
        ],
      });
    }
    if (path === "/tickets/42.json" && method === "PUT") {
      return Response.json({ ticket: { id: 42, subject: "Não consigo emitir a segunda via", status: "pending" } });
    }
    if (path === "/tickets/404.json") return Response.json({ error: "RecordNotFound" }, { status: 404 });
    if (path === "/tickets/429.json") {
      return Response.json({ error: "too many" }, { status: 429, headers: { "retry-after": "30" } });
    }
    return Response.json({ error: "InvalidEndpoint" }, { status: 404 });
  }) as unknown as typeof fetch;
  return { http, seen, calls };
}

const depsOf = (http: typeof fetch, extra: Partial<ConnectorDeps> = {}): ConnectorDeps => ({
  db: f.db,
  keyWrappers: [f.keyWrapper],
  publicUrl: "https://chat.example.com",
  http,
  resolveHost: async () => ["93.184.216.34"],
  ...extra,
});

/** Signs in at the typed address and comes back with the code: the authorize URL it went through and the connection. */
async function signIn(deps: ConnectorDeps, seen: { challenge: string }, typed = "acme.zendesk.com") {
  const { authorizeUrl } = await startOAuth(deps, f.owner.id, f.org.id, "zendesk", { serverUrl: typed });
  const url = new URL(authorizeUrl);
  seen.challenge = url.searchParams.get("code_challenge") ?? "";
  const { connection } = await completeOAuth(
    deps,
    { id: f.owner.id },
    { state: url.searchParams.get("state") ?? "", code: "zd-code" },
  );
  return { url, connection };
}

async function world(http: typeof fetch, extra: Partial<ConnectorDeps> = {}) {
  f = await setup({
    toolSources: [{ name: "native", tools: (ctx) => createNativeConnectorToolSource(depsOf(http, extra)).tools(ctx) }],
  });
  return runContext(f);
}

/** A read's JSON, out of the block that marks other people's words as data (`external`). */
const read = (content: string) =>
  JSON.parse(content.slice(content.search(/[[{]/), content.search(/[\]}][^\]}]*$/) + 1));

async function call(ctx: ToolContext, name: string, input: Record<string, unknown>) {
  const r = await f.tools?.invoke(ctx, { toolUseId: `tu_${Math.random()}`, name, input });
  if (r?.type !== "result") throw new Error(`expected a result, got ${r?.type}`);
  return r.output;
}

test("ours where Composio isn't set up, signed in at the account's address. With Composio and no app of ours, the preset", () => {
  expect(connectorListing({ oauthApps: {} }).find((e) => e.id === "zendesk")).toMatchObject({
    kind: "catalog",
    auth: ["oauth"],
    accountAddress: true,
    oauthConfigured: false,
    available: true,
    iconUrl: "/connectors/zendesk.svg",
  });
  expect(connectorListing({ oauthApps: {} }).find((e) => e.id === "zendesk")?.needsApp).toBeUndefined();
  const composio = {} as ComposioConnectors;
  expect(connectorListing({ oauthApps: {}, composio }).find((e) => e.id === "zendesk")).toMatchObject({
    kind: "remote_mcp",
    via: "composio",
  });
  const app = { zendesk: { clientId: "zdg-agentes", clientSecret: "s" } };
  expect(connectorListing({ oauthApps: app, composio }).find((e) => e.id === "zendesk")).toMatchObject({
    kind: "catalog",
    oauthConfigured: true,
  });
});

test("the workspace's own client signs in at its Zendesk, asks for nothing on the network, and names the account", async () => {
  const zd = fakeZendesk();
  await world(zd.http);
  const deps = depsOf(zd.http);
  // Neither this server's app nor the workspace's: an admin adds one.
  await expect(startOAuth(deps, f.owner.id, f.org.id, "zendesk", { serverUrl: ACME })).rejects.toMatchObject({
    code: "connector.needs_own_client",
  });
  for (const typed of ["", "https://evil.example.com", "https://acme.zendesk.com.evil.io", "http://acme.zendesk.com"]) {
    const refused = await startOAuth(deps, f.owner.id, f.org.id, "zendesk", { serverUrl: typed }).catch((e) => e);
    expect(refused).toBeInstanceOf(ValidationError);
    expect(refused.code).toBe("connector.account_address");
  }

  const saved = await setOwnOAuthClient(deps, f.owner.id, f.org.id, {
    serverUrl: ACME,
    clientId: "agentes_chat_local",
    clientSecret: "fake-client-secret",
  });
  expect(saved).toEqual({
    redirectUri: REDIRECT,
    issuer: ACME,
    client: { clientId: "agentes_chat_local", hasSecret: true, scopes: null },
  });
  expect(zd.calls).toEqual([]);
  const [client] = await f.db.select().from(schema.oauthClients);
  expect(client).toMatchObject({
    issuer: ACME,
    authorizationEndpoint: `${ACME}/oauth/authorizations/new`,
    tokenEndpoint: `${ACME}/oauth/tokens`,
    providedByPerson: true,
    tokenAuthMethod: "client_secret_post",
  });

  const { url, connection } = await signIn(deps, zd.seen);
  expect(`${url.origin}${url.pathname}`).toBe(`${ACME}/oauth/authorizations/new`);
  expect(url.searchParams.get("client_id")).toBe("agentes_chat_local");
  expect(url.searchParams.get("redirect_uri")).toBe(REDIRECT);
  expect(url.searchParams.get("scope")).toBe("read tickets:write");
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  // Not an MCP server: no RFC 8707 resource.
  expect(url.searchParams.has("resource")).toBe(false);
  expect(zd.seen.tokenForms[0]?.get("redirect_uri")).toBe(REDIRECT);
  expect(connection).toMatchObject({
    connector: "zendesk",
    serverUrl: `${ACME}/`,
    accountLabel: "Ana Suporte (acme.zendesk.com)",
    accountId: "acme.zendesk.com:3001",
    oauthClientId: client?.id,
  });
  const [row] = await f.db
    .select()
    .from(schema.connectorConnections)
    .where(eq(schema.connectorConnections.id, connection.id));
  expect(row?.secretCiphertext).not.toContain(TOKEN);
});

test("this server's own app signs in at the typed address, the token asked there", async () => {
  const zd = fakeZendesk({ id: "zdg-agentes", secret: "global-secret" });
  const extra = { oauthApps: { zendesk: { clientId: "zdg-agentes", clientSecret: "global-secret" } } };
  await world(zd.http, extra);
  const { url, connection } = await signIn(depsOf(zd.http, extra), zd.seen, "https://Acme.zendesk.com/");
  expect(`${url.origin}${url.pathname}`).toBe(`${ACME}/oauth/authorizations/new`);
  expect(url.searchParams.get("client_id")).toBe("zdg-agentes");
  expect(zd.seen.tokenForms).toHaveLength(1);
  expect(connection).toMatchObject({
    serverUrl: `${ACME}/`,
    accountLabel: "Ana Suporte (acme.zendesk.com)",
    oauthClientId: null,
  });
});

test("the tools: search, a ticket's conversation, a change and a public reply, each at the account's address", async () => {
  const zd = fakeZendesk();
  const ctx = await world(zd.http);
  const deps = depsOf(zd.http);
  await setOwnOAuthClient(deps, f.owner.id, f.org.id, {
    serverUrl: ACME,
    clientId: "agentes_chat_local",
    clientSecret: "fake-client-secret",
  });
  await signIn(deps, zd.seen);

  const tools = await createNativeConnectorToolSource(deps).tools(ctx);
  const byName = new Map(tools.map((t) => [t.name, t]));
  expect([...byName.keys()].sort()).toEqual(
    [
      "add_internal_note",
      "create_ticket",
      "get_organization",
      "get_ticket",
      "get_ticket_comments",
      "get_user",
      "reply_to_requester",
      "search_zendesk",
      "update_ticket",
    ].map((v) => `zendesk_${v}`),
  );
  // A public reply and a new ticket reach the requester: a person approves them.
  expect(byName.get("zendesk_reply_to_requester")?.sensitive).toBe(true);
  expect(byName.get("zendesk_create_ticket")?.sensitive).toBe(true);
  expect(byName.get("zendesk_add_internal_note")?.sensitive).toBe(false);

  const found = read((await call(ctx, "zendesk_search_zendesk", { query: "type:ticket status:open" })).content);
  expect(found.results[0]).toMatchObject({ result_type: "ticket", id: 42, status: "open", tags: ["iptu"] });
  expect(found.results[0].raw_subject).toBeUndefined();
  expect(found.results[1]).toMatchObject({ result_type: "user", id: 77, name: "Carla" });
  const search = zd.calls.find((c) => c.path === "/api/v2/search.json");
  expect(search?.host).toBe("acme.zendesk.com");
  expect(search?.query.get("query")).toBe("type:ticket status:open");
  expect(search?.query.get("per_page")).toBe("10");

  const conversation = read((await call(ctx, "zendesk_get_ticket_comments", { id: 42 })).content);
  expect(conversation).toEqual([
    {
      id: 2,
      author_id: 3001,
      author: "Ana Suporte",
      public: false,
      created_at: "2026-12-04T10:00:00Z",
      body: "Verificando com o setor.",
    },
    {
      id: 1,
      author_id: 77,
      author: "Carla",
      public: true,
      created_at: "2026-12-04T09:00:00Z",
      body: "O boleto não abre.",
      attachments: [{ name: "print.png", type: "image/png", size: 1200 }],
    },
  ]);

  await call(ctx, "zendesk_update_ticket", { id: 42, status: "pending", add_tags: ["aguardando"] });
  expect(zd.calls.at(-1)).toMatchObject({
    method: "PUT",
    path: "/api/v2/tickets/42.json",
    body: { ticket: { status: "pending", additional_tags: ["aguardando"] } },
  });
  await call(ctx, "zendesk_add_internal_note", { id: 42, body: "Pedi o print ao setor." });
  expect(zd.calls.at(-1)?.body).toEqual({ ticket: { comment: { body: "Pedi o print ao setor.", public: false } } });

  const missing = await call(ctx, "zendesk_get_ticket", { id: 404 });
  expect(missing).toMatchObject({ isError: true, data: { code: "connector.refused" } });
  const busy = await call(ctx, "zendesk_get_ticket", { id: 429 });
  expect(busy).toMatchObject({ isError: true, data: { code: "connector.rate_limited" } });
});
