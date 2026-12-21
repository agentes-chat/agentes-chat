import {
  familyPriceRow,
  isNewerModel,
  isOlderModelLine,
  LONG_CACHE_WRITE,
  listedModels,
  MODEL_CATALOG,
  type ModelInfo,
  REASONING_EFFORTS,
  setLearnedModels,
  setLearnedModelsPending,
  type TokenPrices,
} from "./catalog";
import { cappedJson } from "./custom";
import { ensureOpenRouterModels } from "./openrouter";
import { DATED, type ListedProvider, listedProviderOf } from "./provider-models";

/**
 * Public price lists read with no key, so a model released after this version runs on the platform key once its prices
 * are agreed (`agreedPrice`). Only these addresses are ever fetched, beside OpenRouter's own list (`openrouter.ts`).
 */
export const MODELS_DEV_URL = "https://models.dev/api.json";
export const LITELLM_PRICES_URL =
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";

const READ_TIMEOUT_MS = 30_000;
/** Each list was about 7 MB on 2026-12-21. */
const MAX_BYTES = 20_000_000;
/** Same sanity ceiling as OpenRouter's (US$ 0.01 a token), in nano-USD. */
const MAX_NANO = 10_000_000;

/** One list's word on a model, under the provider's own id. */
export interface FeedModel {
  prices: TokenPrices;
  /** Prices that change with the prompt's length, a time or a cache length one row can't hold: never agreed. */
  tiered?: true;
  label?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  efforts?: string[];
  reasoning?: true;
  structuredOutput?: false;
}
export type Feed = Map<string, FeedModel>;

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : null);
const positive = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : undefined);

/** A price in nano-USD per token from `v` in USD per `per` tokens; undefined unless it is exact and sane. */
function nanoOf(v: unknown, per: number): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return undefined;
  // Rounded to a thousandth of a nano-USD first, so float noise in a decimal doesn't make it inexact.
  const nano = Math.round((v * 1e12) / per) / 1000;
  return Number.isInteger(nano) && nano <= MAX_NANO ? nano : undefined;
}

/** Input and output must be priced (and not free); cache prices default to input's, as OpenRouter's parse does. */
function pricesOf(input?: number, output?: number, cacheRead?: number, cacheWrite?: number): TokenPrices | undefined {
  if (!input || !output) return undefined;
  return { input, output, cacheRead: cacheRead ?? input, cacheWrite: cacheWrite ?? input };
}

/** Whether `id` is one of `provider`'s chat models of a current line (`listedProviderOf`), not a dated copy. */
function ownId(provider: ListedProvider, id: string) {
  return listedProviderOf(id) === provider && !DATED.test(id) && !isOlderModelLine(provider, id);
}

const MODELS_DEV_PROVIDERS: Record<string, ListedProvider> = {
  anthropic: "anthropic",
  openai: "openai",
  google: "gemini",
  deepseek: "deepseek",
  moonshotai: "moonshot",
  minimax: "minimax",
};

/** models.dev's `api.json`: `{ [provider]: { models: { [id]: { name, cost (USD per million), limit, … } } } }`. */
export function parseModelsDev(body: unknown): Feed {
  const out: Feed = new Map();
  for (const [key, provider] of Object.entries(MODELS_DEV_PROVIDERS)) {
    for (const [id, value] of Object.entries(obj(obj(obj(body)?.[key])?.models) ?? {})) {
      const m = obj(value);
      const cost = obj(m?.cost);
      if (!m || !cost || !ownId(provider, id)) continue;
      const prices = pricesOf(
        nanoOf(cost.input, 1e6),
        nanoOf(cost.output, 1e6),
        nanoOf(cost.cache_read, 1e6),
        nanoOf(cost.cache_write, 1e6),
      );
      if (!prices) continue;
      const limit = obj(m.limit);
      const efforts = (Array.isArray(m.reasoning_options) ? m.reasoning_options : [])
        .map(obj)
        .find((o) => o?.type === "effort")?.values;
      const listed = Array.isArray(efforts) ? REASONING_EFFORTS.filter((e) => efforts.includes(e)) : [];
      out.set(id, {
        prices,
        ...("tiers" in cost || "context_over_200k" in cost ? { tiered: true as const } : {}),
        ...(typeof m.name === "string" && m.name.trim() && m.name.length <= 120 ? { label: m.name.trim() } : {}),
        ...(positive(limit?.context) ? { contextWindow: positive(limit?.context) } : {}),
        ...(positive(limit?.output) ? { maxOutputTokens: positive(limit?.output) } : {}),
        ...(listed.length > 0 ? { efforts: listed } : {}),
        ...(m.reasoning === true && listed.length > 0 ? { reasoning: true as const } : {}),
        ...(m.structured_output === false ? { structuredOutput: false as const } : {}),
      });
    }
  }
  return out;
}

const LITELLM_PROVIDERS = new Set<string>(["anthropic", "openai", "gemini", "deepseek", "moonshot", "minimax"]);
/** A price for long prompts (`…_above_200k_tokens`) or a long cache (`…_above_12hr`) one row can't hold. */
const LITELLM_TIER = /_above_(\d+k_tokens|\d+hr)/;
const HOUR_WRITE = "cache_creation_input_token_cost_above_1hr";

/** LiteLLM's `model_prices_and_context_window.json`: `{ [id or provider/id]: { litellm_provider, mode, …_cost_per_token } }`. */
export function parseLiteLLM(body: unknown): Feed {
  const out: Feed = new Map();
  for (const [key, value] of Object.entries(obj(body) ?? {})) {
    const m = obj(value);
    const provider = m?.litellm_provider;
    if (!m || typeof provider !== "string" || !LITELLM_PROVIDERS.has(provider) || m.mode !== "chat") continue;
    const id = key.startsWith(`${provider}/`) ? key.slice(provider.length + 1) : key;
    if (!ownId(provider as ListedProvider, id) || out.has(id)) continue;
    const prices = pricesOf(
      nanoOf(m.input_cost_per_token, 1),
      nanoOf(m.output_cost_per_token, 1),
      nanoOf(m.cache_read_input_token_cost, 1),
      nanoOf(m.cache_creation_input_token_cost, 1),
    );
    if (!prices) continue;
    // A 1-hour cache write is charged at `LONG_CACHE_WRITE` × input here (`tokensCost`); any other rate can't be held.
    const hour = m[HOUR_WRITE];
    const tiered =
      Object.keys(m).some((k) => k !== HOUR_WRITE && k.includes("cost") && LITELLM_TIER.test(k)) ||
      (hour !== undefined && nanoOf(hour, 1) !== LONG_CACHE_WRITE * prices.input);
    out.set(id, {
      prices,
      ...(tiered ? { tiered: true as const } : {}),
      ...(positive(m.max_input_tokens) ? { contextWindow: positive(m.max_input_tokens) } : {}),
      ...(positive(m.max_output_tokens) ? { maxOutputTokens: positive(m.max_output_tokens) } : {}),
    });
  }
  return out;
}

const OPENROUTER_VENDORS: Record<string, ListedProvider> = {
  anthropic: "anthropic",
  openai: "openai",
  google: "gemini",
  deepseek: "deepseek",
  moonshotai: "moonshot",
  minimax: "minimax",
};

/**
 * OpenRouter's list as this process last read it (`parseOpenRouterModels`), under the providers' own ids: its Claude
 * ids are dotted (`anthropic/claude-opus-9.1` is `claude-opus-9-1`). Its parse folds timed prices into the highest, so
 * a model with any is counted as tiered too, through its `longContext`.
 */
export function openRouterFeed(models: readonly [string, ModelInfo][] = listedModels()): Feed {
  const out: Feed = new Map();
  for (const [id, info] of models) {
    if (info.provider !== "openrouter") continue;
    const [vendor, name] = id.split("/");
    const provider = OPENROUTER_VENDORS[vendor ?? ""];
    if (!provider || !name) continue;
    const own = provider === "anthropic" ? name.replaceAll(".", "-") : name;
    if (!ownId(provider, own)) continue;
    out.set(own, { prices: info.prices, ...(info.longContext ? { tiered: true as const } : {}) });
  }
  return out;
}

const samePrices = (a: TokenPrices, b: TokenPrices) =>
  a.input === b.input && a.output === b.output && a.cacheRead === b.cacheRead && a.cacheWrite === b.cacheWrite;

/**
 * The prices of a model the catalog lacks, when two independent sources give exactly the same four (input, output,
 * cache read, cache write): two lists, or one list and its family's newest catalog row (one with flat prices). Null
 * when none agree, or when any list prices it by tiers one row can't hold.
 */
export function agreedPrice(id: string, feeds: readonly Feed[]): TokenPrices | null {
  const said = feeds.flatMap((f) => f.get(id) ?? []);
  if (said.some((m) => m.tiered)) return null;
  const sources = said.map((m) => m.prices);
  const family = MODEL_CATALOG[familyPriceRow(id) ?? ""];
  if (family && !family.longContext && !family.intro && !family.offPeak) sources.push(family.prices);
  for (let i = 0; i < sources.length; i++)
    for (let j = i + 1; j < sources.length; j++) {
      const [a, b] = [sources[i], sources[j]];
      if (a && b && samePrices(a, b)) return a;
    }
  return null;
}

const smallest = (values: (number | undefined)[]) => {
  const known = values.filter((v): v is number => v !== undefined);
  return known.length > 0 ? Math.min(...known) : undefined;
};

/**
 * The models the lists agree on, as catalog rows (`setLearnedModels` strips any pick). Catalog ids are left out, and so
 * are a moving `-latest` alias and a model no newer than its family's newest row: an older line the catalog left out.
 */
export function learnedModels(feeds: readonly Feed[]): Record<string, ModelInfo> {
  const out: Record<string, ModelInfo> = {};
  for (const id of new Set(feeds.flatMap((f) => [...f.keys()]))) {
    const provider = listedProviderOf(id);
    if (!provider || Object.hasOwn(MODEL_CATALOG, id) || id.endsWith("-latest")) continue;
    const family = familyPriceRow(id);
    if (family && !isNewerModel(id, family)) continue;
    const prices = agreedPrice(id, feeds);
    if (!prices) continue;
    const said = feeds.flatMap((f) => f.get(id) ?? []);
    const first = <K extends keyof FeedModel>(k: K) => said.find((m) => m[k] !== undefined)?.[k];
    const window = smallest(said.map((m) => m.contextWindow));
    const output = smallest(said.map((m) => m.maxOutputTokens));
    const efforts = first("efforts");
    out[id] = {
      provider,
      label: first("label") ?? id,
      prices,
      ...(window ? { contextWindow: window } : {}),
      ...(output ? { maxOutputTokens: output } : {}),
      ...(efforts ? { efforts } : {}),
      ...(provider === "openai" && first("reasoning") ? { reasoning: true } : {}),
      ...(first("structuredOutput") === false ? { structuredOutput: false as const } : {}),
      serverSideFallback: false,
      learned: true,
    };
  }
  return out;
}

// ── Reading ─────────────────────────────────────────────────────────────────

/** Null until the server turns reading on (`MODEL_FEEDS=on`): tests set models themselves. */
let http: typeof fetch | null = null;

/** Lets this process read the lists (the server, at boot); null turns reading off. */
export function enableModelFeeds(f: typeof fetch | null) {
  http = f;
  setLearnedModelsPending(f !== null);
}

async function readFeed(url: string, f: typeof fetch): Promise<unknown> {
  try {
    const res = await f(url, { signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    return await cappedJson(res, MAX_BYTES);
  } catch {
    return null;
  }
}

/**
 * Reads the lists and adds what they agree on (`setLearnedModels`), hourly on each replica and at boot. A list that is
 * down, slow, too big or unreadable only leaves its models unagreed; nothing ever throws, and what was learned stays.
 */
export async function refreshModelFeeds(): Promise<void> {
  const f = http;
  if (!f) return;
  const [dev, lite] = await Promise.all([
    readFeed(MODELS_DEV_URL, f),
    readFeed(LITELLM_PRICES_URL, f),
    ensureOpenRouterModels().catch(() => {}),
  ]);
  if (dev === null && lite === null) return;
  setLearnedModels(learnedModels([parseModelsDev(dev), parseLiteLLM(lite), openRouterFeed()]));
}
