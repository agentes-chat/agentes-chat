import type { KeyWrapper } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, gte, schema, sql } from "@agenteschat/db";
import { type AuditEntry, auditEveryOrg } from "./audit";
import { openSecret, sealSecret } from "./crypto";
import { ConflictError, ValidationError } from "./errors";
import { JevOffError } from "./jev-off";
import { monthStartUtc } from "./usage";

export { JevOffError };

const { instanceSecrets, usageRecords } = schema;

/**
 * The installation's key for Jev (ADR 0073): `TYPESAFE_API_KEY`, else the one its owner adds in Settings. A
 * TypeSafe key calls TypeSafe's API; an OpenRouter key calls the same Jev through OpenRouter's Decisions route,
 * which takes TypeSafe's request as written (§9). Read on every call, so a saved key works without a restart. Live
 * calls report how they went, and a broken key is skipped for a while, so the next step decides at once instead of
 * waiting on it.
 */

/** How a call with the key went. `unchecked`: a key nobody has called with yet. */
export type JevState = "off" | "unchecked" | "ok" | "invalid" | "no_credit" | "rate_limited" | "down";
/** What screens show: the two states the key's owner can fix. A limit, an outage or a slow answer reads `ok`. */
export type JevShownState = "off" | "ok" | "invalid" | "no_credit";

/** Where Jev is called and paid: TypeSafe's own API, or OpenRouter with an OpenRouter key (ADR 0073 §9). */
export type JevVia = "typesafe" | "openrouter";

/** OpenRouter's keys start with `sk-or-` (`sk-or-v1-…`); any other key is TypeSafe's. */
export const jevViaOf = (key: string): JevVia => (key.startsWith("sk-or-") ? "openrouter" : "typesafe");

/**
 * The Jev release a judgment asks for unless `JEV_MODEL` / `JEV_VISION_MODEL` say otherwise: pinned, not an alias,
 * so a new release never changes judgments unannounced. 1.16 is an LTSafe release (available through
 * at least 2028-12-16, 12 months' notice before retiring; docs.typesafe.ai/models, 2026-12). Change it only after
 * `bun run eval:turn-end` and `eval:browser:micro` score the new one at least as well (`JEV_MODEL=<id>` on both).
 */
export const DEFAULT_JEV_MODEL = "jev-1.16.0";

/**
 * Picking who answers (`JEV_ROUTER_MODEL`) and memory relations (`JEV_MEMORY_MODEL`) stay on 1.14: on 1.16 the
 * router eval scored lower and the memory eval read every contradiction as an update, which archives the older item.
 * Move each only after its own eval (`eval/router.ts`, `eval/memory.ts`) scores the new release at least as well.
 */
export const DEFAULT_JEV_ROUTER_MODEL = "jev-1.14.0";
export const DEFAULT_JEV_MEMORY_MODEL = "jev-1.14.0";

/**
 * Jev's name on OpenRouter: the aliases go to `~typesafe/jev-latest`, which also answers images and boxes there
 * (OpenRouter has no preview alias); a release by its minor version, without the patch (`jev-1.16.0` to
 * `typesafe/jev-1.16`, the only versioned names OpenRouter lists).
 */
export const openRouterJevModel = (model: string) =>
  model === "jev-latest" || model === "jev-preview"
    ? "~typesafe/jev-latest"
    : `typesafe/${model.replace(/^(jev-\d+\.\d+)\.\d+$/, "$1")}`;

const OPENROUTER_URL = "https://openrouter.ai";
/** OpenRouter's attribution: the product, never a self-hosted server's own address (as for its models, ADR 0087 §5). */
const OPENROUTER_HEADERS = { "HTTP-Referer": "https://agentes.chat", "X-OpenRouter-Title": "agentes.chat" };

export interface JevKeyView {
  source: "env" | "settings" | null;
  /** Who answers Jev's questions now (ADR 0314): TypeSafe's Jev (directly or through OpenRouter), or another server. */
  provider: JevProvider;
  /** Who the key is from, on TypeSafe's Jev. Null: no key, a saved one this server can't open, or another provider. */
  via: JevVia | null;
  /** The key's last 4 characters. The key itself never leaves the server. Null: none (a server of one's own). */
  hint: string | null;
  /** Where another provider answers: the Cloudflare account, or the server's address. Null on TypeSafe's Jev. */
  server: string | null;
  /** The decision model it asks for. */
  model: string;
  state: JevShownState;
}

/**
 * Another server for Jev's questions, chosen in Settings (ADR 0314): Cloudflare's Clef on Workers AI, or a server of
 * one's own that speaks Jev's API (Clef on Ollama, or any other decision model). Sealed in the key's own row.
 */
export type JevServerChoice =
  | { provider: "cloudflare"; accountId: string; apiToken: string; model?: string }
  | { provider: "local"; baseURL: string; model?: string };

export interface JevKey {
  /** Resolves once the saved key was read (no TypeSafe call), so `usable()` is right from the first call. */
  ready(): Promise<void>;
  /** The key for a call now. Null: none, or skipped for now. */
  key(): Promise<string | null>;
  /** Whether a call now would get a key. */
  usable(): boolean;
  /** Whether a call now would get a key and who answers reads Jev's images and `box` questions. */
  sees(): boolean;
  /** How a call went. `key`: the one it was made with, so an answer for a key replaced since is dropped. */
  report(state: JevState, retryAfterMs?: number, key?: string): void;
  view(): Promise<JevKeyView>;
  /** Checked with TypeSafe or OpenRouter first: a refused key is never stored (`jev_key_invalid`). */
  /** `from`: a workspace's own key it was copied from (§9), named in the audit rows. */
  save(apiKey: string, userId: string, from?: { orgId: string; credentialId: string }): Promise<JevKeyView>;
  /**
   * Another server in place of TypeSafe's Jev, checked with one tiny call first: a token Cloudflare refuses is
   * `jev_key_invalid`, a server of one's own that doesn't answer is `jev_server_unreachable`. Replaces the key.
   */
  saveServer(choice: JevServerChoice, userId: string): Promise<JevKeyView>;
  /** Who answers a call now: the saved choice, else the server's settings. */
  endpoint(): Promise<JevEndpoint>;
  remove(userId: string): Promise<JevKeyView>;
  /** Asks again. An answer that says nothing about the key leaves its state as it was. */
  check(): Promise<JevKeyView>;
}

/** A fixed key (evals, tests), or the installation's, which also says who answers. */
export type JevKeySource = string | (Pick<JevKey, "key" | "report" | "usable"> & Partial<Pick<JevKey, "endpoint">>);

/** Who answers a call with `source`: the installation's choice, else `fallback` (TypeSafe's Jev). */
export const jevEndpointOf = async (source: JevKeySource, fallback: JevEndpoint = TYPESAFE_JEV) =>
  typeof source !== "string" && source.endpoint ? source.endpoint() : fallback;

const NAME = "typesafe";
const AAD = `instance-secret|${NAME}`;
const BAD_KEY_SKIP_MS = 30 * 60_000;
// TypeSafe's errors page says only "retry after a short delay" when `retry-after` is absent.
const RATE_LIMIT_SKIP_MS = 10_000;
const DOWN_SKIP_MS = 60_000;
const DOWNS_TO_SKIP = 3;
const REREAD_MS = 60_000;
const CHECK_TIMEOUT_MS = 5000;
const CREDIT_WORDS = /credit|balance|billing|payment|funds/i;
// A key is printable ASCII. Anything else, like a pasted curly quote or zero-width space, fails in fetch before the
// request leaves, which would read as an outage and keep a key TypeSafe never saw.
const KEY_SHAPE = /^[\x21-\x7E]+$/;

/**
 * What an answer says about the key, first match first. Null: the request's own fault (400, 404, 413, 415, 422,
 * such as an image outside 280 to 1568 px a side), which says nothing about the key. TypeSafe documents no status
 * for an account out of credit, so both 402 and credit words in the body count: TypeSafe's `detail`, OpenRouter's
 * `error.message`. Through OpenRouter (`via`), a 403 is also a key past its own spending limit (out of credit) or input
 * its moderation flagged (the request's fault), and a 404 an outage: its alpha route or Jev's name there moved, and
 * every call would fail the same way.
 */
export function jevStateOf(status: number, body?: unknown, via: JevVia = "typesafe"): JevState | null {
  if (status >= 200 && status < 300) return "ok";
  const b = body as
    | { detail?: { error_type?: unknown; message?: unknown } | string; error?: { message?: unknown } }
    | null
    | undefined;
  const detail = b?.detail;
  const words = `${typeof detail === "string" ? detail : `${detail?.error_type ?? ""} ${detail?.message ?? ""}`} ${
    typeof b?.error?.message === "string" ? b.error.message : ""
  }`;
  if (status === 402 || CREDIT_WORDS.test(words)) return "no_credit";
  if (via === "openrouter") {
    if (status === 403 && /key limit/i.test(words)) return "no_credit";
    if (status === 403 && /flagged|moderation/i.test(words)) return null;
    if (status === 404) return "down";
  }
  // 403 is TypeSafe's answer to a request without a key (probed 2026-10-26), and OpenRouter's to a key it won't serve.
  if (status === 401 || status === 403) return "invalid";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "down";
  return null;
}

/**
 * Who answers Jev's questions (`JEV_PROVIDER`, ADR 0314): TypeSafe's Jev (directly or through OpenRouter, by the
 * key), or Cloudflare's Clef, which speaks the same API (state, typed questions, calibrated answers), on Workers AI or
 * on a server of the installation's own (Ollama, or any server with `POST /v1/systemone`).
 */
export type JevProvider = "typesafe" | "cloudflare" | "local";

export interface JevEndpoint {
  /** Recorded as the usage rows' provider. */
  provider: JevProvider;
  /** For judgments over text. */
  model: string;
  /** For picking who answers, and for memory relations: TypeSafe's are pinned apart, the others answer with `model`. */
  routerModel: string;
  memoryModel: string;
  /** For images (`assets`) and `box` questions. Null: it reads neither the way Jev does, and none is sent. */
  visionModel: string | null;
  /** Where a request for `model` goes (TypeSafe's own API; an OpenRouter key goes to OpenRouter instead). */
  url(model: string): string;
  /** No key to send: a server of one's own. */
  keyless: boolean;
  /** Nano-USD per input token when the answer reports no cost (output is free on both services; a server of one's own is free). */
  nanoUsdPerInputToken: number;
  /** What the screens show of where it answers: the Cloudflare account, or the server's address. */
  server: string | null;
}

/**
 * Jev price: $0.042 per million input tokens ($42 per billion); output tokens are free
 * (docs.typesafe.ai/models, 2026-10). In nano-USD per token like the catalog (USD per million × 1000): 42.
 */
export const JEV_NANO_USD_PER_INPUT_TOKEN = 42;
/**
 * The decision models Workers AI runs, each with its price in nano-USD per input token (output is free):
 * developers.cloudflare.com/workers-ai/platform/pricing, 2026-12. It refuses any other name. `packages/config` checks
 * `JEV_MODEL` against the same names at boot.
 */
export const CLEF_MODELS: Record<string, number> = { "clef-flash": 38, clef: 240, "clef-2": 240, "clef-omni": 150 };

/** Ollama's address on the same machine: it serves Clef's decisions at `/v1/systemone`. */
export const LOCAL_JEV_URL = "http://localhost:11434";

/** The endpoint `JEV_PROVIDER` names. `baseURL`: the local server, or another address for TypeSafe's API. */
export function jevEndpoint(o: {
  provider?: JevProvider;
  baseURL?: string;
  accountId?: string;
  model?: string;
  /** TypeSafe's alone, like the pins they replace: another service has one model for every text question. */
  routerModel?: string;
  memoryModel?: string;
  visionModel?: string;
}): JevEndpoint {
  const provider = o.provider ?? "typesafe";
  const base = (o.baseURL ?? (provider === "local" ? LOCAL_JEV_URL : "https://api.typesafe.ai")).replace(/\/+$/, "");
  const model =
    o.model ?? (provider === "typesafe" ? DEFAULT_JEV_MODEL : provider === "cloudflare" ? "clef-flash" : "clef");
  if (provider === "cloudflare") {
    const account = o.accountId ?? "";
    return {
      provider,
      model,
      routerModel: model,
      memoryModel: model,
      // Clef takes pictures as `images`, not Jev's `assets`, and has no `box` question, which finding a target needs.
      visionModel: null,
      keyless: false,
      server: account,
      nanoUsdPerInputToken: CLEF_MODELS[model] ?? 0,
      url: (m) => `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/@cf/cloudflare/${m}`,
    };
  }
  return {
    provider,
    model,
    routerModel: provider === "typesafe" ? (o.routerModel ?? DEFAULT_JEV_ROUTER_MODEL) : model,
    memoryModel: provider === "typesafe" ? (o.memoryModel ?? DEFAULT_JEV_MEMORY_MODEL) : model,
    // A server of one's own has them only where it says so.
    visionModel: o.visionModel ?? (provider === "typesafe" ? DEFAULT_JEV_MODEL : null),
    keyless: provider === "local",
    server: provider === "local" ? base : null,
    nanoUsdPerInputToken: provider === "local" ? 0 : JEV_NANO_USD_PER_INPUT_TOKEN,
    url: () => `${base}/v1/systemone`,
  };
}

/** TypeSafe's Jev, as before `JEV_PROVIDER`: evals and tests. */
export const TYPESAFE_JEV = jevEndpoint({});

export interface JevCall {
  /** Jev's request: `model` is the endpoint's name (`jev-1.16.0`, `clef-flash`), renamed for OpenRouter. */
  body: { model: string } & Record<string, unknown>;
  timeoutMs: number;
  /** TypeSafe's own headers (`TypeSafe-Danger-Zone-Images`): OpenRouter sets what Jev needs itself. */
  headers?: Record<string, string>;
  fetch?: typeof fetch;
  /** Who answers: TypeSafe's Jev by default. */
  endpoint?: JevEndpoint;
}

/** Workers AI wraps every answer (`{ result, success, errors }`); the others answer bare. */
const unwrap = (body: unknown) => {
  const b = body as { result?: unknown; success?: unknown } | null;
  return b && typeof b === "object" && "success" in b && b.result && typeof b.result === "object" ? b.result : body;
};

/**
 * One decision request: `POST /v1/systemone` to TypeSafe, `POST /api/alpha/decisions` to OpenRouter with an
 * OpenRouter key, or Clef's endpoint (Workers AI, a local server): the same request and the same answer (`answers`,
 * `usage`). `state` is null when our own deadline passed or the answer is the request's fault.
 */
async function systemOne(apiKey: string, call: JevCall) {
  const endpoint = call.endpoint ?? TYPESAFE_JEV;
  const via = jevViaOf(apiKey);
  const openRouter = endpoint.provider === "typesafe" && via === "openrouter";
  const url = openRouter ? `${OPENROUTER_URL}/api/alpha/decisions` : endpoint.url(call.body.model);
  const auth = { ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}), "content-type": "application/json" };
  let res: Response;
  try {
    res = await (call.fetch ?? fetch)(url, {
      method: "POST",
      headers: openRouter ? { ...auth, ...OPENROUTER_HEADERS } : { ...auth, ...call.headers },
      body: JSON.stringify(openRouter ? { ...call.body, model: openRouterJevModel(call.body.model) } : call.body),
      signal: AbortSignal.timeout(call.timeoutMs),
    });
  } catch (error) {
    // A deadline we set says the request was slow, not that TypeSafe is down: one server calls for every workspace.
    const late = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { state: late ? null : ("down" as const), status: 0, body: null };
  }
  const body: unknown = unwrap(await res.json().catch(() => null));
  // Usage rows keep TypeSafe's name for the release that answered (`jev-1.14-…`), never OpenRouter's slash id.
  const named = body as { model?: unknown } | null;
  if (openRouter && typeof named?.model === "string") named.model = named.model.replace(/^~?typesafe\//, "");
  const seconds = Number(res.headers.get("retry-after"));
  return {
    state: jevStateOf(res.status, body, openRouter ? "openrouter" : "typesafe"),
    status: res.status,
    body,
    retryAfterMs: seconds > 0 ? seconds * 1000 : undefined,
  };
}

/** A live call with the installation's key: its outcome reported, its answer returned. Any failure throws. */
export async function callJev<T>(source: JevKeySource, call: JevCall): Promise<T> {
  const jev = typeof source === "string" ? { key: async () => source, report: () => {} } : source;
  const apiKey = await jev.key();
  if (apiKey === null) throw new JevOffError();
  const r = await systemOne(apiKey, call);
  if (r.state) jev.report(r.state, r.retryAfterMs, apiKey);
  if (r.state !== "ok" || r.body === null) {
    const provider = (call.endpoint ?? TYPESAFE_JEV).provider;
    const who =
      provider === "cloudflare"
        ? "Cloudflare"
        : provider === "local"
          ? "The local Jev server"
          : jevViaOf(apiKey) === "openrouter"
            ? "OpenRouter"
            : "TypeSafe";
    throw new Error(r.status ? `${who} answered ${r.status}` : `${who} didn't answer`);
  }
  return r.body as T;
}

/** A tiny real call (about 50 tokens): only a real call can say that a key has no credit. */
export async function checkJevKey(
  apiKey: string,
  o: { fetch?: typeof fetch; endpoint?: JevEndpoint } = {},
): Promise<JevState> {
  const question = {
    type: "noul",
    instructions: "Is the state the word ok?",
    criteria: { true: "The state is the word ok.", false: "The state is something else." },
  };
  const r = await systemOne(apiKey, {
    ...o,
    timeoutMs: CHECK_TIMEOUT_MS,
    body: { model: (o.endpoint ?? TYPESAFE_JEV).model, state: "ok", questions: { ok: question } },
  });
  return r.state ?? "unchecked";
}

/** Jev's calls this month (UTC), every workspace together: what the key's account pays for. */
export async function jevMonth(db: Database, provider: JevProvider = "typesafe", now = new Date()) {
  // ponytail: scans the month's usage rows. Only a self-hosted server's owner asks (404 on the Cloud).
  const [row] = await db
    .select({ decisions: sql<number>`count(*)::int`, cost: sql<string>`coalesce(sum(${usageRecords.costNanoUsd}), 0)` })
    .from(usageRecords)
    .where(and(eq(usageRecords.provider, provider), gte(usageRecords.createdAt, monthStartUtc(now))));
  return { decisions: row?.decisions ?? 0, costNanoUsd: Number(row?.cost ?? 0) };
}

/** Deletes the saved key, with a `jev.key_removed` row in each organization. Processes drop it at their next read. */
export async function deleteJevKey(tx: Executor, actor: AuditEntry["actor"]) {
  const [gone] = await tx
    .delete(instanceSecrets)
    .where(eq(instanceSecrets.name, NAME))
    .returning({ hint: instanceSecrets.keyHint });
  if (gone) await auditEveryOrg(tx, NAME, actor, "jev.key_removed", { hint: gone.hint });
}

const envError = () => new ConflictError("The Jev key is set in this server's settings.", "jev_key_env");
const unreachableError = () =>
  new ValidationError("The server didn't answer Jev's questions at this address.", "jev_server_unreachable");
const ACCOUNT_ID = /^[0-9a-f]{32}$/;
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

/** A saved row's plaintext: a key (TypeSafe or OpenRouter), or another server's choice as JSON (ADR 0314). */
function savedChoice(plain: string): JevServerChoice | null {
  if (!plain.startsWith("{")) return null;
  const c = JSON.parse(plain) as JevServerChoice;
  return c.provider === "cloudflare" || c.provider === "local" ? c : null;
}

const endpointOfChoice = (c: JevServerChoice) =>
  c.provider === "cloudflare"
    ? jevEndpoint({ provider: "cloudflare", accountId: c.accountId, model: c.model })
    : jevEndpoint({ provider: "local", baseURL: c.baseURL, model: c.model });

/** A choice as typed, checked: its shape refused as the key's would be (`jev_key_invalid`). */
function cleanChoice(c: JevServerChoice): JevServerChoice {
  const model = c.model?.trim() || undefined;
  const bad = (why: string) => new ValidationError(why, "jev_server_invalid");
  if (model && !MODEL_NAME.test(model)) throw bad("That isn't a model's name.");
  if (c.provider === "cloudflare") {
    const accountId = c.accountId.trim().toLowerCase();
    const apiToken = c.apiToken.trim();
    if (!ACCOUNT_ID.test(accountId)) throw bad("A Cloudflare account ID is 32 letters and numbers.");
    if (!KEY_SHAPE.test(apiToken)) throw bad("Cloudflare didn't accept this token.");
    if (model && !Object.hasOwn(CLEF_MODELS, model)) throw bad("Cloudflare has no decision model with this name.");
    return { provider: "cloudflare", accountId, apiToken, ...(model ? { model } : {}) };
  }
  let url: URL;
  try {
    url = new URL(c.baseURL.trim());
  } catch {
    throw bad("That isn't an address.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw bad("The address starts with http:// or https://.");
  return { provider: "local", baseURL: url.href.replace(/\/+$/, ""), ...(model ? { model } : {}) };
}
const invalidError = (key: string) =>
  new ValidationError(
    `${jevViaOf(key) === "openrouter" ? "OpenRouter" : "TypeSafe"} didn't accept this key.`,
    "jev_key_invalid",
  );

/**
 * The key and how its calls went, in memory: the saved row is read when built and again every 60 s (a second
 * replica sees a change within that), and the state isn't stored (after a restart it is `unchecked`, shown On).
 */
export function createJevKey(deps: {
  db: Database;
  keyWrapper: KeyWrapper;
  keyWrappers: KeyWrapper[];
  envKey?: string;
  fetch?: typeof fetch;
  /** TypeSafe's by default. Clef's key (or none, on a server of one's own) is only in the server's settings. */
  endpoint?: JevEndpoint;
  now?: () => number;
}): JevKey {
  const now = deps.now ?? Date.now;
  // Another service's key is its own env var: the saved row is TypeSafe's (or OpenRouter's) alone.
  const fixed = deps.endpoint !== undefined && deps.endpoint.provider !== "typesafe";
  const env = deps.endpoint?.keyless ? "" : deps.envKey?.trim() || (fixed ? "" : null);
  // An env key that can't be sent reads as not accepted, and nothing calls with it.
  const envKey = env !== null && (deps.endpoint?.keyless || KEY_SHAPE.test(env)) ? env : null;
  const tsa = { fetch: deps.fetch, endpoint: deps.endpoint };
  /** The server's own endpoint: TypeSafe's Jev unless `JEV_PROVIDER` names another. */
  const base = deps.endpoint ?? TYPESAFE_JEV;
  /**
   * The saved row as last read. `key` is null when it doesn't open (another `AGENTES_SECRET`); `endpoint` is another
   * server's, chosen in Settings, else the server's own.
   */
  let saved: { key: string | null; hint: string; at: number; endpoint: JevEndpoint } | null = null;
  let readAt = Number.NEGATIVE_INFINITY;
  let reading: Promise<void> | null = null;
  let state: JevState = env !== null ? (envKey !== null ? "unchecked" : "invalid") : "off";
  let skipUntil = 0;
  let downs = 0;

  const restart = (s: JevState) => {
    state = s;
    skipUntil = 0;
    downs = 0;
  };
  const current = () => (env !== null ? envKey : (saved?.key ?? null));

  async function read() {
    const [row] = await deps.db.select().from(instanceSecrets).where(eq(instanceSecrets.name, NAME));
    readAt = now();
    if (!row) {
      if (saved) restart("off");
      saved = null;
      return;
    }
    const at = row.updatedAt.getTime();
    if (saved?.at === at) return;
    const plain = await openSecret(deps.keyWrappers, row, AAD).catch(() => null);
    const choice = plain === null ? null : savedChoice(plain);
    const key = choice ? (choice.provider === "cloudflare" ? choice.apiToken : "") : plain;
    saved = { key, hint: row.keyHint, at, endpoint: choice ? endpointOfChoice(choice) : base };
    restart(key !== null ? "unchecked" : "invalid");
  }
  const refresh = () => {
    if (env !== null || now() - readAt < REREAD_MS) return Promise.resolve();
    reading ??= read().finally(() => {
      reading = null;
    });
    return reading;
  };
  const initial = refresh();
  // Awaited by `ready()`; nobody else has to.
  initial.catch(() => {});

  const endpointNow = () => (env === null && saved ? saved.endpoint : base);
  const snapshot = (): JevKeyView => {
    const endpoint = endpointNow();
    const typesafe = endpoint.provider === "typesafe";
    return {
      source: env !== null ? "env" : saved ? "settings" : null,
      provider: endpoint.provider,
      via: !typesafe ? null : env ? jevViaOf(env) : saved?.key ? jevViaOf(saved.key) : null,
      hint: env === null ? saved?.hint || null : env.slice(-4) || null,
      server: endpoint.server,
      model: endpoint.model,
      state: env === null && !saved ? "off" : state === "invalid" || state === "no_credit" ? state : "ok",
    };
  };

  function report(s: JevState, retryAfterMs?: number, key?: string) {
    if (key !== undefined && key !== current()) return;
    const t = now();
    if (s === "ok") restart("ok");
    else if (s === "invalid" || s === "no_credit") {
      state = s;
      skipUntil = t + BAD_KEY_SKIP_MS;
    } else if (s === "rate_limited") skipUntil = t + (retryAfterMs ?? RATE_LIMIT_SKIP_MS);
    // One bad answer never turns Jev off for everyone: only a run of them.
    else if (s === "down" && ++downs >= DOWNS_TO_SKIP) skipUntil = t + DOWN_SKIP_MS;
  }

  const usable = () => current() !== null && now() >= skipUntil;

  return {
    ready: () => initial,
    async key() {
      await refresh();
      return now() < skipUntil ? null : current();
    },
    usable,
    sees: () => usable() && endpointNow().visionModel !== null,
    report,
    async endpoint() {
      await refresh();
      return endpointNow();
    },
    async view() {
      await refresh();
      return snapshot();
    },
    async save(apiKey, userId, from) {
      if (env !== null) throw envError();
      const key = apiKey.trim();
      if (!KEY_SHAPE.test(key)) throw invalidError(key);
      const checked = await checkJevKey(key, tsa);
      if (checked === "invalid") throw invalidError(key);
      const values = {
        ...(await sealSecret(deps.keyWrapper, key, AAD)),
        keyHint: key.slice(-4),
        updatedBy: userId,
        updatedAt: new Date(),
      };
      await deps.db.transaction(async (tx) => {
        await tx
          .insert(instanceSecrets)
          .values({ name: NAME, ...values })
          .onConflictDoUpdate({ target: instanceSecrets.name, set: values });
        await auditEveryOrg(tx, NAME, { type: "person", id: userId }, "jev.key_saved", {
          hint: values.keyHint,
          via: jevViaOf(key),
          ...(from ? { fromOrgId: from.orgId, fromCredentialId: from.credentialId } : {}),
        });
      });
      saved = { key, hint: values.keyHint, at: values.updatedAt.getTime(), endpoint: base };
      readAt = now();
      restart("unchecked");
      if (checked === "ok" || checked === "no_credit") report(checked);
      return snapshot();
    },
    async saveServer(input, userId) {
      if (env !== null) throw envError();
      const choice = cleanChoice(input);
      const endpoint = endpointOfChoice(choice);
      const key = choice.provider === "cloudflare" ? choice.apiToken : "";
      const checked = await checkJevKey(key, { fetch: deps.fetch, endpoint });
      if (choice.provider === "local" && checked !== "ok") throw unreachableError();
      if (checked === "invalid") throw new ValidationError("Cloudflare didn't accept this token.", "jev_key_invalid");
      const values = {
        ...(await sealSecret(deps.keyWrapper, JSON.stringify(choice), AAD)),
        keyHint: key.slice(-4),
        updatedBy: userId,
        updatedAt: new Date(),
      };
      await deps.db.transaction(async (tx) => {
        await tx
          .insert(instanceSecrets)
          .values({ name: NAME, ...values })
          .onConflictDoUpdate({ target: instanceSecrets.name, set: values });
        await auditEveryOrg(tx, NAME, { type: "person", id: userId }, "jev.key_saved", {
          hint: values.keyHint,
          provider: choice.provider,
          server: endpoint.server,
        });
      });
      saved = { key, hint: values.keyHint, at: values.updatedAt.getTime(), endpoint };
      readAt = now();
      restart("unchecked");
      if (checked === "ok" || checked === "no_credit") report(checked);
      return snapshot();
    },
    async remove(userId) {
      if (env !== null) throw envError();
      await deps.db.transaction((tx) => deleteJevKey(tx, { type: "person", id: userId }));
      saved = null;
      readAt = now();
      restart("off");
      return snapshot();
    },
    async check() {
      await refresh();
      const key = current();
      if (key !== null) {
        const checked = await checkJevKey(key, { fetch: deps.fetch, endpoint: endpointNow() });
        if (checked === "ok" || checked === "invalid" || checked === "no_credit") report(checked, undefined, key);
      }
      return snapshot();
    },
  };
}
