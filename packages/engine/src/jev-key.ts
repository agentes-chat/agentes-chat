import type { KeyWrapper } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, gte, schema, sql } from "@agenteschat/db";
import { type AuditEntry, auditEveryOrg } from "./audit";
import { openSecret, sealSecret } from "./crypto";
import { ConflictError, ValidationError } from "./errors";
import {
  answersEvery,
  type JevModelList,
  type JevTarget,
  jevAnswerOf,
  jevErrorWords,
  jevModelFor,
  jevProviderName,
  jevRequest,
  legacyJevTarget,
  listJevModels,
  servesJevByDefault,
} from "./jev-provider";
import { monthStartUtc } from "./usage";

const { instanceSecrets, usageRecords } = schema;

/**
 * The installation's key for Jev (ADR 0073): `TYPESAFE_API_KEY`, else the one its owner adds in Settings. A
 * TypeSafe key calls TypeSafe's API; an OpenRouter key calls the same Jev through OpenRouter's Decisions route,
 * which takes TypeSafe's request as written (§9); with a provider the owner chose (§11: OpenCode, Command Code,
 * Cloudflare, an address of their own), that provider's API and model. Read on every call, so a saved key works without a restart. Live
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

export interface JevKeyView {
  source: "env" | "settings" | null;
  /** Who the key is from. Null: no key, or a saved one this server can't open. */
  via: JevVia | null;
  /** The key's last 4 characters. The key itself never leaves the server. */
  hint: string | null;
  state: JevShownState;
  /** Where its calls go and with which model (§11): nothing in it is secret. Null: no key. */
  target: JevTarget | null;
}

export interface JevKey {
  /** Resolves once the saved key was read (no TypeSafe call), so `usable()` is right from the first call. */
  ready(): Promise<void>;
  /** The key for a call now. Null: none, or skipped for now. */
  key(): Promise<string | null>;
  /** Whether a call now would get a key. */
  usable(): boolean;
  /** Where a call with the current key goes (§11). Null: no key. */
  target(): JevTarget | null;
  /** The fetch a call to a provider the owner typed goes through (guarded unless private addresses are allowed). */
  http?(): typeof fetch | undefined;
  /** How a call went. `key`: the one it was made with, so an answer for a key replaced since is dropped. */
  report(state: JevState, retryAfterMs?: number, key?: string): void;
  view(): Promise<JevKeyView>;
  /** Checked with TypeSafe or OpenRouter first: a refused key is never stored (`jev_key_invalid`). */
  /** `from`: a workspace's own key it was copied from (§9), named in the audit rows. */
  /** `target`: who serves it (§11); absent, the key's prefix says (TypeSafe, or OpenRouter for `sk-or-`). */
  save(
    apiKey: string,
    userId: string,
    from?: { orgId: string; credentialId: string },
    target?: JevTarget,
  ): Promise<JevKeyView>;
  /** Another model on the same key and provider, checked with one call first (`jev_model_refused`). */
  setModels(userId: string, models: Pick<JevTarget, "model" | "visionModel" | "inputPrice">): Promise<JevKeyView>;
  remove(userId: string): Promise<JevKeyView>;
  /**
   * The decision models `target`'s provider lists. The key typed, else the saved one, but only for the provider and
   * address it is saved for: a saved key never goes to another address.
   */
  models(target: JevTarget, apiKey?: string): Promise<JevModelList>;
  /** Asks again. An answer that says nothing about the key leaves its state as it was. */
  check(): Promise<JevKeyView>;
}

/** A fixed key (evals, tests), or the installation's. */
export type JevKeySource =
  | string
  | (Pick<JevKey, "key" | "report" | "usable"> & Partial<Pick<JevKey, "target" | "http">>);

/** The provider has no model for this request (images where none was chosen): the next step decides. */
export class JevNoModelError extends Error {
  constructor() {
    super("Jev's provider has no model for this request");
    this.name = "JevNoModelError";
  }
}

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
// Cloudflare's free plan ends a day's calls past its allocation of Neurons, until 00:00 UTC.
const CREDIT_WORDS = /credit|balance|billing|payment|funds|neurons|allocation/i;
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
export function jevStateOf(status: number, body?: unknown, via: string = "typesafe"): JevState | null {
  if (status >= 200 && status < 300) return "ok";
  const words = jevErrorWords(body);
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
  /** Images or a `box` in it: the target's vision model answers (§11). */
  vision?: boolean;
}

/**
 * One System One call where the target says (§11): `POST /v1/systemone` to TypeSafe, `POST /api/alpha/decisions` to
 * OpenRouter with an OpenRouter key, `{base}/systemone` to another provider, Cloudflare's `run` route. The same
 * request and the same answer (`answers`, `usage`) everywhere. `state` is null when our own deadline passed or the
 * answer is the request's fault.
 */
async function systemOne(apiKey: string, call: JevCall, target: JevTarget = legacyJevTarget(apiKey)) {
  const req = jevRequest(target, apiKey, call.body, { baseURL: call.baseURL, headers: call.headers });
  let res: Response;
  try {
    res = await (call.fetch ?? fetch)(req.url, {
      method: "POST",
      headers: req.headers,
      body: JSON.stringify(req.body),
      signal: AbortSignal.timeout(call.timeoutMs),
      redirect: "error",
    });
  } catch (error) {
    // A deadline we set says the request was slow, not that TypeSafe is down: one server calls for every workspace.
    const late = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { state: late ? null : ("down" as const), status: 0, body: null };
  }
  const raw: unknown = await res.json().catch(() => null);
  const body = res.ok ? jevAnswerOf(target, raw) : raw;
  const seconds = Number(res.headers.get("retry-after"));
  return {
    state: jevStateOf(res.status, body, target.provider),
    status: res.status,
    body,
    retryAfterMs: seconds > 0 ? seconds * 1000 : undefined,
  };
}

/**
 * A live call with the installation's key: its outcome reported, its answer returned. Any failure throws. Another
 * provider's answer must hold one for every question, and when it reports no cost its price is the owner's, or the
 * list's, or none (`usage.cost` 0: unpriced, like a workspace's own endpoint, ADR 0146 §5).
 */
export async function callJev<T>(source: JevKeySource, call: JevCall): Promise<T> {
  const jev = typeof source === "string" ? { key: async () => source, report: () => {} } : source;
  const apiKey = await jev.key();
  if (!apiKey) throw new JevOffError();
  const target = (typeof source === "string" ? null : source.target?.()) ?? legacyJevTarget(apiKey);
  const model = jevModelFor(target, call.body.model, Boolean(call.vision));
  if (!model) throw new JevNoModelError();
  const http = call.fetch ?? (typeof source === "string" ? undefined : source.http?.());
  const r = await systemOne(apiKey, { ...call, fetch: http, body: { ...call.body, model } }, target);
  const who = jevProviderName(target.provider);
  // An answer without every question's is the provider's fault, like an outage: three in a row skip it for a while.
  if (r.state === "ok" && !servesJevByDefault(target) && !answersEvery(r.body, call.body.questions)) {
    jev.report("down", undefined, apiKey);
    throw new Error(`${who} answered without every question's answer`);
  }
  if (r.state) jev.report(r.state, r.retryAfterMs, apiKey);
  if (r.state !== "ok" || r.body === null) {
    throw new Error(r.status ? `${who} answered ${r.status}` : `${who} didn't answer`);
  }
  const body = r.body as { model?: unknown; usage?: { input_tokens?: number; cost?: unknown } };
  if (!servesJevByDefault(target)) {
    if (typeof body.model !== "string") body.model = model;
    if (!body.usage) body.usage = {};
    const usage = body.usage;
    if (typeof usage.cost !== "number")
      usage.cost = target.inputPrice === null ? 0 : ((usage.input_tokens ?? 0) * target.inputPrice) / 1e6;
  }
  return r.body as T;
}

/** A tiny real call (about 50 tokens): only a real call can say that a key has no credit. */
export async function checkJevKey(
  apiKey: string,
  o: { fetch?: typeof fetch; baseURL?: string; target?: JevTarget } = {},
): Promise<JevState> {
  return (await checkJev(apiKey, o)).state;
}

/** `checkJevKey` with the answer's status and words: a model the provider refused says why (`jev_model_refused`). */
async function checkJev(apiKey: string, o: { fetch?: typeof fetch; baseURL?: string; target?: JevTarget }) {
  const target = o.target ?? legacyJevTarget(apiKey);
  const question = {
    type: "noul",
    instructions: "Is the state the word ok?",
    criteria: { true: "The state is the word ok.", false: "The state is something else." },
  };
  const questions = { ok: question };
  const r = await systemOne(
    apiKey,
    {
      ...o,
      timeoutMs: CHECK_TIMEOUT_MS,
      body: { model: jevModelFor(target, "jev-latest", false) ?? "jev-latest", state: "ok", questions },
    },
    target,
  );
  // Another provider's answer counts only with the question's answer in it.
  if (r.state === "ok" && !servesJevByDefault(target) && !answersEvery(r.body, questions))
    return { state: "unchecked" as JevState, status: r.status, words: "no answer to the question" };
  return { state: r.state ?? ("unchecked" as JevState), status: r.status, words: jevErrorWords(r.body).trim() };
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

/** A target that says no more than the key's prefix does: stored as no target at all, as before §11. */
const legacyLike = (t: JevTarget) => !t.baseURL && !t.model && !t.visionModel && t.inputPrice === null;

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
const invalidError = (target: JevTarget) =>
  new ValidationError(`${jevProviderName(target.provider)} didn't accept this key.`, "jev_key_invalid");
/** A provider that answered the check with the request's own fault: most often a model it doesn't serve. */
const refusedError = (target: JevTarget, status: number, words: string) =>
  new ValidationError(
    `${jevProviderName(target.provider)} answered ${status}${words ? `: ${words.slice(0, 200)}` : ""}`,
    "jev_model_refused",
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
  /** The guarded fetch for a provider the owner typed (`other`), when private addresses aren't allowed. */
  endpointFetch?: typeof fetch;
  baseURL?: string;
  now?: () => number;
}): JevKey {
  const now = deps.now ?? Date.now;
  const env = deps.envKey?.trim() || null;
  // An env key that can't be sent reads as not accepted, and nothing calls with it.
  const envKey = env && KEY_SHAPE.test(env) ? env : null;
  /** The saved row as last read. `key` is null when it doesn't open (another `AGENTES_SECRET`). */
  let saved: { key: string | null; hint: string; target: JevTarget | null; at: number } | null = null;
  const targetOf = (key: string, stored?: JevTarget | null) => stored ?? legacyJevTarget(key);
  /** A typed address goes through the guarded fetch; tests hand their own to everything. */
  const httpFor = (t: JevTarget) => deps.fetch ?? (t.provider === "other" ? deps.endpointFetch : undefined);
  const tsa = (t: JevTarget) => ({ fetch: httpFor(t), baseURL: deps.baseURL, target: t });
  let readAt = Number.NEGATIVE_INFINITY;
  let reading: Promise<void> | null = null;
  let state: JevState = env ? (envKey ? "unchecked" : "invalid") : "off";
  let skipUntil = 0;
  let downs = 0;

  const restart = (s: JevState) => {
    state = s;
    skipUntil = 0;
    downs = 0;
  };
  const current = () => (env ? envKey : (saved?.key ?? null));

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
    saved = { key, hint: row.keyHint, target: row.options?.jev ?? null, at };
    restart(key ? "unchecked" : "invalid");
  }
  const refresh = () => {
    if (env || now() - readAt < REREAD_MS) return Promise.resolve();
    reading ??= read().finally(() => {
      reading = null;
    });
    return reading;
  };
  const initial = refresh();
  // Awaited by `ready()`; nobody else has to.
  initial.catch(() => {});

  const currentTarget = () => {
    if (env) return legacyJevTarget(env);
    return saved ? (saved.target ?? (saved.key ? legacyJevTarget(saved.key) : null)) : null;
  };
  const snapshot = (): JevKeyView => ({
    source: env ? "env" : saved ? "settings" : null,
    via: env ? jevViaOf(env) : saved?.key ? jevViaOf(saved.key) : null,
    hint: env ? env.slice(-4) : (saved?.hint ?? null),
    state: !env && !saved ? "off" : state === "invalid" || state === "no_credit" ? state : "ok",
    target: currentTarget(),
  });

  /** Checks `key` at `target` and stores both; a refused key or model is never stored. */
  async function store(key: string, target: JevTarget, userId: string, audit: Record<string, unknown>) {
    const checked = await checkJev(key, tsa(target));
    if (checked.state === "invalid") throw invalidError(target);
    // Another provider must answer the check: a 400 or a 404 there is a model it doesn't serve.
    if (!servesJevByDefault(target) && checked.state === "unchecked" && checked.status >= 400 && checked.status < 500)
      throw refusedError(target, checked.status, checked.words);
    const values = {
      ...(await sealSecret(deps.keyWrapper, key, AAD)),
      keyHint: key.slice(-4),
      // A key saved the old way keeps no target, so it reads as before (§9).
      options: target.provider === legacyJevTarget(key).provider && legacyLike(target) ? null : { jev: target },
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
        via: target.provider,
        ...(target.model ? { model: target.model } : {}),
        ...audit,
      });
    });
    saved = { key, hint: values.keyHint, target: values.options?.jev ?? null, at: values.updatedAt.getTime() };
    readAt = now();
    restart("unchecked");
    if (checked.state === "ok" || checked.state === "no_credit") report(checked.state);
    return snapshot();
  }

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
      return now() < skipUntil ? null : current();
    },
    usable: () => current() !== null && now() >= skipUntil,
    target: currentTarget,
    http: () => {
      const t = currentTarget();
      return t ? httpFor(t) : deps.fetch;
    },
    report,
    async view() {
      await refresh();
      return snapshot();
    },
    async save(apiKey, userId, from, target) {
      if (env) throw envError();
      const key = apiKey.trim();
      const t = targetOf(key, target);
      if (!KEY_SHAPE.test(key)) throw invalidError(t);
      return store(key, t, userId, from ? { fromOrgId: from.orgId, fromCredentialId: from.credentialId } : {});
    },
    async setModels(userId, models) {
      if (env) throw envError();
      await refresh();
      const key = saved?.key;
      const target = currentTarget();
      if (!key || !target) throw new ConflictError("There is no Jev key to change the model of.", "jev_key_none");
      return store(key, { ...target, ...models }, userId, {});
    },
    async models(target, apiKey) {
      await refresh();
      const cur = currentTarget();
      const same = cur !== null && cur.provider === target.provider && cur.baseURL === target.baseURL;
      const key = apiKey?.trim() || (same ? current() : null);
      return listJevModels(target, key, httpFor(target) ?? fetch);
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
      const target = currentTarget();
      if (key && target) {
        const checked = await checkJevKey(key, tsa(target));
        if (checked === "ok" || checked === "invalid" || checked === "no_credit") report(checked, undefined, key);
      }
      return snapshot();
    },
  };
}
