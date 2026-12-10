import type { KeyWrapper } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, gte, schema, sql } from "@agenteschat/db";
import { type AuditEntry, auditEveryOrg } from "./audit";
import { openSecret, sealSecret } from "./crypto";
import { ConflictError, ValidationError } from "./errors";
import { type CompatConfig, type CompatImage, type CompatQuestion, systemOneCompat, visionUsable } from "./jev-compat";
import { monthStartUtc } from "./usage";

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

/** Where Jev is called and paid: TypeSafe's own API, OpenRouter with an OpenRouter key (ADR 0073 §9), or a
 * third-party provider that speaks the same `/v1/systemone` protocol (ADR 0295). */
export type JevVia = "typesafe" | "openrouter" | "systemone";

/** OpenRouter's keys start with `sk-or-` (`sk-or-v1-…`); any other key is TypeSafe's. */
export const jevViaOf = (key: string): JevVia => (key.startsWith("sk-or-") ? "openrouter" : "typesafe");

/**
 * Jev's name on OpenRouter: the aliases go to `~typesafe/jev-latest`, which also answers images and boxes there
 * (OpenRouter has no preview alias); a release such as `jev-1.14` to `typesafe/jev-1.14`.
 */
export const openRouterJevModel = (model: string) =>
  model === "jev-latest" || model === "jev-preview" ? "~typesafe/jev-latest" : `typesafe/${model}`;

const OPENROUTER_URL = "https://openrouter.ai";
/** OpenRouter's attribution: the product, never a self-hosted server's own address (as for its models, ADR 0087 §5). */
const OPENROUTER_HEADERS = { "HTTP-Referer": "https://agentes.chat", "X-OpenRouter-Title": "agentes.chat" };

export interface JevKeyView {
  /** Where the key comes from. `provider`: Jev is called on a third-party server (ADR 0295), not on a key. */
  source: "env" | "settings" | "provider" | null;
  /** Who the key is from. Null: no key, or a saved one this server can't open. */
  via: JevVia | null;
  /** The key's last 4 characters. The key itself never leaves the server. */
  hint: string | null;
  state: JevShownState;
}

export interface JevKey {
  /** Resolves once the saved key was read (no TypeSafe call), so `usable()` is right from the first call. */
  ready(): Promise<void>;
  /** The key for a call now. Null: none, or skipped for now. */
  key(): Promise<string | null>;
  /** Whether a call now would get a key. */
  usable(): boolean;
  /** How a call went. `key`: the one it was made with, so an answer for a key replaced since is dropped. */
  report(state: JevState, retryAfterMs?: number, key?: string): void;
  view(): Promise<JevKeyView>;
  /** Checked with TypeSafe or OpenRouter first: a refused key is never stored (`jev_key_invalid`). */
  /** `from`: a workspace's own key it was copied from (§9), named in the audit rows. */
  save(apiKey: string, userId: string, from?: { orgId: string; credentialId: string }): Promise<JevKeyView>;
  remove(userId: string): Promise<JevKeyView>;
  /** Asks again. An answer that says nothing about the key leaves its state as it was. */
  check(): Promise<JevKeyView>;
}

/** A fixed key (evals, tests), or the installation's. */
export type JevKeySource = string | Pick<JevKey, "key" | "report" | "usable">;

/** No Jev key to call with now: the next step decides. */
export class JevOffError extends Error {
  constructor() {
    super("Jev has no key now");
    this.name = "JevOffError";
  }
}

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

export interface JevCall {
  /** TypeSafe's request: `model` is TypeSafe's name (`jev-latest`), renamed for OpenRouter. */
  body: { model: string } & Record<string, unknown>;
  timeoutMs: number;
  /** TypeSafe's own headers (`TypeSafe-Danger-Zone-Images`): OpenRouter sets what Jev needs itself. */
  headers?: Record<string, string>;
  fetch?: typeof fetch;
  baseURL?: string;
  /**
   * Only a calibrated judge may answer (the caller acts on the probabilities): on a compatible channel with no
   * fitted calibration the request fails before anything is sent. TypeSafe and OpenRouter always answer it.
   */
  calibrated?: boolean;
}

/**
 * The channel Jev is called on (ADR 0073 addendum): TypeSafe's `systemone` (or OpenRouter's Decisions route) as
 * always, or `openai-compatible`, where `jev-compat.ts` speaks `POST /chat/completions` for a provider that only
 * offers that. Set once by the assembly layer from `JEV_CHANNEL`; unset (the default) is the original path, so
 * leaving the variable out rolls the whole thing back.
 */
let compatChannel: CompatConfig | null = null;

/** Sets the compatible channel's configuration, or clears it with null (back to TypeSafe). */
export function setJevCompat(config: CompatConfig | null) {
  compatChannel = config;
}

/** The compatible channel's configuration now, or null: no channel, or TypeSafe's own. */
export const jevCompat = () => compatChannel;

/**
 * The third-party provider Jev is called on (ADR 0295): its address, the model it answers with and, when it wants
 * one, its key. Set once by the assembly layer from the installation's active provider; unset (the default) leaves
 * Jev on TypeSafe's own API.
 */
export interface JevProviderChannel {
  baseURL: string;
  model: string;
  /** Its key, or null: the provider wants none. */
  apiKey: string | null;
  timeoutMs?: number;
}

let providerChannel: JevProviderChannel | null = null;

/** Sets the third-party provider's configuration, or clears it with null (back to TypeSafe). */
export function setJevProvider(config: JevProviderChannel | null) {
  providerChannel = config;
}

/** The third-party provider's configuration now, or null: none, or TypeSafe's own. */
export const jevProvider = () => providerChannel;

/** A request that looks at images, on a channel whose model may not take them (ADR 0295). */
export class ProviderNoVisionError extends Error {
  constructor() {
    super("jev-provider: images and boxes are not sent to a third-party provider");
    this.name = "ProviderNoVisionError";
  }
}

/** Whether a request needs a model that sees images (an image in it, or a `box` question). */
const seesImages = (body: Record<string, unknown>) =>
  Object.keys((body.assets as Record<string, unknown> | undefined) ?? {}).length > 0 ||
  Object.values((body.questions as Record<string, { type?: string }> | undefined) ?? {}).some((q) => q.type === "box");

/** Which channel a usage row was called on: `typesafe`, `openrouter`, `openai-compatible` or `systemone`. */
export const jevChannelOf = (key?: string): string =>
  compatChannel
    ? "openai-compatible"
    : providerChannel
      ? "systemone"
      : key && jevViaOf(key) === "openrouter"
        ? "openrouter"
        : "typesafe";

/**
 * Whether a call that looks at images would be answered on the current channel. A third-party provider is taken to
 * have no model that sees them, as the compatible channel without `JEV_COMPAT_VISION_MODEL` (ADR 0294 §4): the
 * screenshot path stays off, and the non-visual path takes over.
 */
export const jevVisionUsable = () => (compatChannel ? visionUsable(compatChannel) : !providerChannel);

/**
 * One `POST /v1/systemone` to TypeSafe, or `POST /api/alpha/decisions` to OpenRouter with an OpenRouter key: the
 * same request and the same answer (`answers`, `usage`), with OpenRouter's model name. `state` is null when our own
 * deadline passed or the answer is the request's fault. On the compatible channel `systemOneCompat` answers in the
 * same shape, and the key is the installation's as always (the provider's own key goes in `JEV_COMPAT_API_KEY`
 * through the assembly layer, which passes it as the key). On a third-party provider (ADR 0295) the same request goes
 * to its own address, with its model and, when it wants one, its key; a request that looks at images fails before
 * anything is sent.
 */
async function systemOne(apiKey: string, call: JevCall) {
  if (compatChannel) {
    const { state, questions, assets, model } = call.body as {
      state?: Record<string, unknown>;
      questions?: Record<string, CompatQuestion>;
      assets?: Record<string, CompatImage>;
      model?: string;
    };
    return systemOneCompat(
      apiKey,
      { model: model ?? "", state: state ?? {}, questions: questions ?? {}, ...(assets ? { assets } : {}) },
      compatChannel,
      { timeoutMs: call.timeoutMs, ...(call.calibrated ? { calibrated: true } : {}) },
    );
  }
  // A third-party provider (ADR 0295) speaks the same protocol as TypeSafe, on its own address. It may
  // want no key at all (Laya's own server does not), so the authorization header is only there when there is one.
  if (providerChannel) {
    // Its model may not take images at all, and nothing tells us which ones do (ADR 0295): the same rule as a
    // compatible channel with no vision model, so the caller's non-visual path is the one that runs.
    if (seesImages(call.body)) throw new ProviderNoVisionError();
    const url = `${providerChannel.baseURL.replace(/\/$/, "")}/v1/systemone`;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (providerChannel.apiKey) headers.authorization = `Bearer ${providerChannel.apiKey}`;
    let res: Response;
    try {
      res = await (call.fetch ?? fetch)(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ ...call.body, model: providerChannel.model }),
        signal: AbortSignal.timeout(call.timeoutMs),
      });
    } catch (error) {
      const late = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      return { state: late ? null : ("down" as const), status: 0, body: null };
    }
    const body: unknown = await res.json().catch(() => null);
    const seconds = Number(res.headers.get("retry-after"));
    return {
      state: jevStateOf(res.status, body, "typesafe"),
      status: res.status,
      body,
      retryAfterMs: seconds > 0 ? seconds * 1000 : undefined,
    };
  }
  const via = jevViaOf(apiKey);
  const openRouter = via === "openrouter";
  const url = openRouter
    ? `${OPENROUTER_URL}/api/alpha/decisions`
    : `${(call.baseURL ?? "https://api.typesafe.ai").replace(/\/$/, "")}/v1/systemone`;
  const auth = { authorization: `Bearer ${apiKey}`, "content-type": "application/json" };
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
  const body: unknown = await res.json().catch(() => null);
  // Usage rows keep TypeSafe's name for the release that answered (`jev-1.14-…`), never OpenRouter's slash id.
  const named = body as { model?: unknown } | null;
  if (openRouter && typeof named?.model === "string") named.model = named.model.replace(/^~?typesafe\//, "");
  const seconds = Number(res.headers.get("retry-after"));
  return {
    state: jevStateOf(res.status, body, via),
    status: res.status,
    body,
    retryAfterMs: seconds > 0 ? seconds * 1000 : undefined,
  };
}

/**
 * A provider speaking the same protocol may add fields of its own. Laya's gateway names the probability of the
 * answer it chose `answer_confidence`, where the protocol's own field for that is `confidence` (its own
 * `confidence` is another number altogether: 0.21 against a pick of 0.67). So an answer that chose one of the
 * options we gave it (`choice`, or a `score`'s `probabilities`) takes the added field in `confidence`'s place.
 * A `noul` answer is left as it came: its `confidence` is not that probability either way. TypeSafe sends no such
 * field, so this changes nothing on its channel.
 */
function readChosenConfidence(body: unknown) {
  const answers = (body as { answers?: unknown } | null)?.answers;
  if (!answers || typeof answers !== "object") return;
  for (const answer of Object.values(answers as Record<string, unknown>)) {
    if (!answer || typeof answer !== "object") continue;
    const said = answer as { answer_confidence?: unknown; choice?: unknown; probabilities?: unknown };
    if (typeof said.answer_confidence !== "number") continue;
    if (typeof said.choice !== "string" && !said.probabilities) continue;
    (answer as { confidence?: number }).confidence = said.answer_confidence;
  }
}

/** A live call with the installation's key: its outcome reported, its answer returned. Any failure throws. */
export async function callJev<T>(source: JevKeySource, call: JevCall): Promise<T> {
  const jev = typeof source === "string" ? { key: async () => source, report: () => {} } : source;
  const apiKey = await jev.key();
  // A third-party provider may want no key (ADR 0295): the call goes out without one.
  if (!apiKey && !providerChannel) throw new JevOffError();
  const r = await systemOne(apiKey ?? "", call);
  readChosenConfidence(r.body);
  if (r.state) jev.report(r.state, r.retryAfterMs, apiKey ?? undefined);
  if (r.state !== "ok" || r.body === null) {
    const who = compatChannel
      ? "The compatible provider"
      : providerChannel
        ? "The provider"
        : apiKey && jevViaOf(apiKey) === "openrouter"
          ? "OpenRouter"
          : "TypeSafe";
    throw new Error(r.status ? `${who} answered ${r.status}` : `${who} didn't answer`);
  }
  return r.body as T;
}

/** A tiny real call (about 50 tokens): only a real call can say that a key has no credit. */
export async function checkJevKey(
  apiKey: string,
  o: { fetch?: typeof fetch; baseURL?: string } = {},
): Promise<JevState> {
  const question = {
    type: "noul",
    instructions: "Is the state the word ok?",
    criteria: { true: "The state is the word ok.", false: "The state is something else." },
  };
  const r = await systemOne(apiKey, {
    ...o,
    timeoutMs: CHECK_TIMEOUT_MS,
    body: { model: "jev-latest", state: "ok", questions: { ok: question } },
  });
  return r.state ?? "unchecked";
}

/** Jev's calls this month (UTC), every workspace together: what the key's account pays for. */
export async function jevMonth(db: Database, now = new Date()) {
  // ponytail: scans the month's usage rows. Only a self-hosted server's owner asks (404 on the Cloud).
  const [row] = await db
    .select({ decisions: sql<number>`count(*)::int`, cost: sql<string>`coalesce(sum(${usageRecords.costNanoUsd}), 0)` })
    .from(usageRecords)
    .where(and(eq(usageRecords.provider, "typesafe"), gte(usageRecords.createdAt, monthStartUtc(now))));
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

const envError = () =>
  new ConflictError("The Jev key is set in this server's settings (TYPESAFE_API_KEY).", "jev_key_env");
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
  /**
   * The third-party provider Jev is called on (ADR 0295), read from somewhere slower than the environment: it is
   * read at most once a minute, so a provider its owner swaps is picked up without a restart. Null: Jev stays on
   * TypeSafe's own API.
   */
  provider?: () => Promise<JevProviderChannel | null>;
  fetch?: typeof fetch;
  baseURL?: string;
  now?: () => number;
}): JevKey {
  const now = deps.now ?? Date.now;
  const env = deps.envKey === undefined || deps.envKey === null ? null : deps.envKey.trim();
  // An env key that can't be sent reads as not accepted, and nothing calls with it. On the third-party channel
  // (ADR 0295) the provider may want no key at all, so an empty one is a key and not a missing one.
  const envKey = !env ? (providerChannel ? "" : null) : KEY_SHAPE.test(env) ? env : null;
  const tsa = { fetch: deps.fetch, baseURL: deps.baseURL };
  /** The saved row as last read. `key` is null when it doesn't open (another `AGENTES_SECRET`). */
  let saved: { key: string | null; hint: string; at: number } | null = null;
  let readAt = Number.NEGATIVE_INFINITY;
  let reading: Promise<void> | null = null;
  // An empty key on the third-party channel (ADR 0295) is a provider that wants none: it is not a
  // refused key, so it starts as unchecked like any other working one.
  let state: JevState = env !== null ? (envKey !== null ? "unchecked" : "invalid") : "off";
  let skipUntil = 0;
  let downs = 0;

  const restart = (s: JevState) => {
    state = s;
    skipUntil = 0;
    downs = 0;
  };
  const current = () => (env !== null ? envKey : providerChannel ? providerChannel.apiKey : (saved?.key ?? null));
  /**
   * The key for a call now: the environment's, the third-party provider's own (ADR 0295), or the saved row's. On the
   * provider channel the installation's own key is never sent there: the provider has a key of its own, or none.
   */
  const currentKey = async (): Promise<string | null> => {
    if (env !== null) return envKey;
    if (providerChannel) return providerChannel.apiKey;
    return saved?.key ?? null;
  };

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
    const key = await openSecret(deps.keyWrappers, row, AAD).catch(() => null);
    saved = { key, hint: row.keyHint, at };
    restart(key ? "unchecked" : "invalid");
  }
  /**
   * The provider as it is now (ADR 0295): read at most once a minute, so a provider its owner swaps in Settings is
   * picked up without a restart. Its address, model and key all come from it, so the channel never mixes two.
   */
  let providerAt = Number.NEGATIVE_INFINITY;
  const refreshProvider = async () => {
    if (!deps.provider || now() - providerAt < REREAD_MS) return;
    providerAt = now();
    setJevProvider(await deps.provider());
  };
  const refresh = async () => {
    await refreshProvider();
    if (env || now() - readAt < REREAD_MS) return;
    reading ??= read().finally(() => {
      reading = null;
    });
    await reading;
  };
  const initial = refresh();
  // Awaited by `ready()`; nobody else has to.
  initial.catch(() => {});

  const snapshot = (): JevKeyView => ({
    // The provider is the channel when one is on (ADR 0295): the installation's own key is then beside it, not used.
    source: env ? "env" : providerChannel ? "provider" : saved ? "settings" : null,
    via: env ? jevViaOf(env) : providerChannel ? "systemone" : saved?.key ? jevViaOf(saved.key) : null,
    hint: env ? env.slice(-4) : providerChannel ? (providerChannel.apiKey?.slice(-4) ?? null) : (saved?.hint ?? null),
    state: !env && !saved && !providerChannel ? "off" : state === "invalid" || state === "no_credit" ? state : "ok",
  });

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

  return {
    ready: () => initial,
    async key() {
      await refresh();
      return now() < skipUntil ? null : await currentKey();
    },
    // A provider that wants no key (ADR 0295): the calls go out without an authorization header.
    /**
     * Whether a call now would go out. On the third-party channel (ADR 0295) the provider decides: it may want no
     * key at all, so the key's own absence says nothing about it.
     */
    usable: () => (providerChannel ? now() >= skipUntil : current() !== null && now() >= skipUntil),
    report,
    async view() {
      await refresh();
      return snapshot();
    },
    async save(apiKey, userId, from) {
      if (env) throw envError();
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
      saved = { key, hint: values.keyHint, at: values.updatedAt.getTime() };
      readAt = now();
      restart("unchecked");
      if (checked === "ok" || checked === "no_credit") report(checked);
      return snapshot();
    },
    async remove(userId) {
      if (env) throw envError();
      await deps.db.transaction((tx) => deleteJevKey(tx, { type: "person", id: userId }));
      saved = null;
      readAt = now();
      restart("off");
      return snapshot();
    },
    async check() {
      await refresh();
      const key = current();
      if (key) {
        const checked = await checkJevKey(key, tsa);
        if (checked === "ok" || checked === "invalid" || checked === "no_credit") report(checked, undefined, key);
      }
      return snapshot();
    },
  };
}
