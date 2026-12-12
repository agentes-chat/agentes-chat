import { afterEach, expect, test } from "bun:test";
import { schema } from "@agenteschat/db";
import {
  type AuthServerMetadata,
  beginMcpOAuth,
  type CustomDeps,
  connectorClientUrl,
  ensureOAuthClient,
  oauthRedirectUri,
  peekOAuthState,
  ValidationError,
  wrongIssuer,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

const SERVER = "https://mcp.example.com/mcp";
const ISSUER = "https://auth.example.com";
const PUBLIC = "https://chat.example.com";
const DOCUMENT = "https://chat.example.com/oauth/connector-client";
const CALLBACK = "https://chat.example.com/api/app/connectors/oauth/callback";

/** Every example.com host is public but `private.example.com`, which a self-host on a private network would be. */
const dns = async (host: string) => (host === "private.example.com" ? ["10.0.0.9"] : ["93.184.216.34"]);

/** A fake authorization server: CIMD and `iss` as asked, and DCR answering `register` (none: no registration). */
function authServer(options: { cimd?: boolean; iss?: boolean; register?: () => Response } = {}) {
  const seen = { fetched: [] as string[], registrations: 0 };
  const meta: AuthServerMetadata = {
    issuer: ISSUER,
    authorization_endpoint: `${ISSUER}/authorize`,
    token_endpoint: `${ISSUER}/token`,
    code_challenge_methods_supported: ["S256"],
    ...(options.register ? { registration_endpoint: `${ISSUER}/register` } : {}),
    ...(options.cimd ? { client_id_metadata_document_supported: true } : {}),
    ...(options.iss ? { authorization_response_iss_parameter_supported: true } : {}),
  };
  const http = (async (input: string | URL) => {
    const url = String(input);
    seen.fetched.push(url);
    if (url === `${ISSUER}/.well-known/oauth-authorization-server`) return Response.json(meta);
    if (url === `${ISSUER}/register` && options.register) {
      seen.registrations++;
      return options.register();
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return { meta, http, seen };
}

const depsOf = (http: typeof fetch, publicUrl = PUBLIC): CustomDeps => ({
  db: f.db,
  keyWrappers: [f.keyWrapper],
  publicUrl,
  resolveHost: dns,
  http,
});

const begin = (deps: CustomDeps, serverUrl = SERVER, issuer = ISSUER) =>
  beginMcpOAuth(deps, f.owner.id, f.org.id, {
    connector: "custom",
    serverUrl,
    resource: serverUrl,
    issuer,
    scopes: [],
  });

const registered = () => Response.json({ client_id: "fake-dcr-client" }, { status: 201 });

test("no registration endpoint, CIMD offered, a public https PUBLIC_URL: our document's URL is the client", async () => {
  f = await setup();
  const as = authServer({ cimd: true });
  const started = await begin(depsOf(as.http));
  if (started.status !== "oauth") throw new Error(`expected oauth, got ${started.status}`);
  const url = new URL(started.authorizeUrl);
  expect(url.searchParams.get("client_id")).toBe(DOCUMENT);
  expect(url.searchParams.get("redirect_uri")).toBe(CALLBACK);
  expect(await f.db.select().from(schema.oauthClients)).toMatchObject([
    { issuer: ISSUER, clientId: DOCUMENT, tokenAuthMethod: "none", redirectUris: [CALLBACK], secretCiphertext: null },
  ]);
  // The document's URL however PUBLIC_URL is written: one string.
  expect(connectorClientUrl("https://Chat.Example.com:443/")).toBe(DOCUMENT);
  expect(oauthRedirectUri(PUBLIC)).toBe(CALLBACK);
});

test("CIMD needs an https PUBLIC_URL the vendor can fetch: plain http or a private address stays not approved", async () => {
  f = await setup();
  for (const publicUrl of ["http://chat.example.com", "https://private.example.com"]) {
    const as = authServer({ cimd: true });
    expect(await begin(depsOf(as.http, publicUrl))).toEqual({ status: "needs_key", reason: "not_approved" });
  }
  // A server that doesn't take CIMD: as before.
  expect(await begin(depsOf(authServer().http))).toEqual({ status: "needs_key", reason: "not_approved" });
  expect(await f.db.select().from(schema.oauthClients)).toHaveLength(0);
});

test("a refused registration falls back to CIMD; a working one stays first unless the vendor's preset prefers CIMD", async () => {
  f = await setup();
  const input = { redirectUris: [CALLBACK], scope: null };
  const refused = authServer({ cimd: true, register: () => Response.json({ error: "nope" }, { status: 403 }) });
  const deps = depsOf(refused.http);
  expect(await ensureOAuthClient(deps, f.org.id, ISSUER, refused.meta, input)).toMatchObject({ clientId: DOCUMENT });
  expect(refused.seen.registrations).toBe(1);

  const works = authServer({ cimd: true, register: registered });
  const dcr = await ensureOAuthClient({ ...deps, http: works.http }, f.org.id, ISSUER, works.meta, input);
  expect(dcr).toMatchObject({ clientId: "fake-dcr-client" });
  expect(works.seen.registrations).toBe(1);

  const preferred = authServer({ cimd: true, register: registered });
  const cimd = await ensureOAuthClient({ ...deps, http: preferred.http }, f.org.id, ISSUER, preferred.meta, {
    ...input,
    preferCimd: true,
  });
  expect(cimd).toMatchObject({ clientId: DOCUMENT, tokenAuthMethod: "none" });
  expect(preferred.seen.registrations).toBe(0);
  // One row per (org, issuer), replaced in place while nothing uses it.
  expect(await f.db.select().from(schema.oauthClients)).toHaveLength(1);
});

test("a client an active connection uses is never replaced, not even for a vendor that prefers CIMD", async () => {
  f = await setup();
  const works = authServer({ cimd: true, register: registered });
  const deps = depsOf(works.http);
  const input = { redirectUris: [CALLBACK], scope: null };
  const client = await ensureOAuthClient(deps, f.org.id, ISSUER, works.meta, input);
  if (!client || "notApproved" in client) throw new Error("expected a client");
  await f.db.insert(schema.connectorConnections).values({
    orgId: f.org.id,
    connector: "custom",
    label: "Example",
    serverUrl: SERVER,
    authType: "oauth",
    toolPrefix: "example",
    oauthClientId: client.id,
  });
  const again = await ensureOAuthClient(deps, f.org.id, ISSUER, works.meta, { ...input, preferCimd: true });
  expect(again).toMatchObject({ id: client.id, clientId: "fake-dcr-client" });
  expect(works.seen.registrations).toBe(1);
});

test("RFC 9207: a server that names itself in `iss` must, and must name its own issuer", async () => {
  f = await setup();
  const started = await begin(depsOf(authServer({ cimd: true, iss: true }).http));
  if (started.status !== "oauth") throw new Error(`expected oauth, got ${started.status}`);
  const state = new URL(started.authorizeUrl).searchParams.get("state") ?? "";
  const peeked = await peekOAuthState({ db: f.db }, state);
  expect(peeked?.issuer).toBe(ISSUER);
  expect(wrongIssuer(peeked, ISSUER)).toBe(false);
  expect(wrongIssuer(peeked, "https://other.example.com")).toBe(true);
  expect(wrongIssuer(peeked, undefined)).toBe(true);

  // One that doesn't say it sends `iss`: nothing to check.
  const quiet = await begin(depsOf(authServer({ cimd: true }).http));
  if (quiet.status !== "oauth") throw new Error(`expected oauth, got ${quiet.status}`);
  const plain = await peekOAuthState({ db: f.db }, new URL(quiet.authorizeUrl).searchParams.get("state") ?? "");
  expect(plain?.issuer).toBeNull();
  expect(wrongIssuer(plain, undefined)).toBe(false);
});

test("a vendor that keeps gateways out is refused in our words before anything is asked of it, by server or issuer host", async () => {
  f = await setup();
  for (const [serverUrl, issuer] of [
    ["https://mcp.heygen.com/mcp/v1/", ISSUER],
    [SERVER, "https://mcp.heygen.com"],
  ] as const) {
    const as = authServer({ cimd: true, register: registered });
    const refused = await begin(depsOf(as.http), serverUrl, issuer).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ValidationError);
    expect(refused).toMatchObject({ code: "connector.closed_to_gateways", params: { name: "HeyGen" } });
    expect(as.seen.fetched).toEqual([]);
  }
  expect(await f.db.select().from(schema.oauthStates)).toHaveLength(0);
});
