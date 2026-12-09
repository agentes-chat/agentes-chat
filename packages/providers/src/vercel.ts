import { createAnthropicProvider } from "./anthropic";
import { type ModelInfo, modelInfo, setListedModels, type TokenPrices } from "./catalog";
import { createOpenRouterProvider, reasoningFor } from "./openrouter";
import { type ModelProvider, ProviderError } from "./types";
import {
  VERCEL_API,
  VERCEL_MODEL_SLUG,
  VERCEL_PROVIDER_SLUG,
  type VercelRoutingPolicy,
  type VercelUsage,
  type VercelWireOptions,
  vercelFetch,
  vercelModelOf,
} from "./vercel-wire";

export type { VercelRoutingPolicy, VercelUsage } from "./vercel-wire";
export { isVercelModel, VERCEL_API, VERCEL_MODEL_SLUG, VERCEL_PROVIDER_SLUG, vercelModelOf } from "./vercel-wire";

type Raw = Record<string, unknown>;
const object = (v: unknown): Raw | undefined =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : undefined;
const rows = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const strings = (v: unknown): string[] => rows(v).filter((s): s is string => typeof s === "string");
const slug = (v: unknown): v is string => typeof v === "string" && VERCEL_MODEL_SLUG.test(v);
const integer = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
const EFFORTS = ["max", "xhigh", "high", "medium", "low", "minimal", "none"];
const PRICE_KEYS = {
  input: "input",
  output: "output",
  cacheRead: "input_cache_read",
  cacheWrite: "input_cache_write",
} as const;

function usd(v: unknown, max: number): number | undefined {
  if (typeof v !== "number" && !(typeof v === "string" && /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(v))) return;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= max ? n : undefined;
}

function nano(v: unknown, multiplier: number): number | undefined {
  const n = usd(v, 0.01);
  return n === undefined ? undefined : Math.ceil(Math.round(n * multiplier * 1e12) / 1000);
}

function pricingOf(data: unknown): Pick<ModelInfo, "prices" | "longContext"> | undefined {
  const p = object(data);
  if (!p) return;
  // The public list can put a time-dependent multiplier on the standard tier. Reserve at its highest rate.
  const multiplier = Math.max(1, usd(object(p.peak_pricing)?.multiplier, 100) ?? 1);
  const rateOf = (value: unknown) => nano(value, multiplier);
  const input = rateOf(p.input);
  const output = rateOf(p.output);
  if (input === undefined || output === undefined) return;
  const prices: TokenPrices = {
    input,
    output,
    cacheRead: rateOf(p.input_cache_read) ?? input,
    cacheWrite: rateOf(p.input_cache_write) ?? input,
  };
  const long = { ...prices };
  let threshold = Infinity;
  // Vercel's tiers start at an inclusive prompt size. The catalog has a single exclusive breakpoint.
  for (const key of Object.keys(PRICE_KEYS) as (keyof TokenPrices)[]) {
    for (const row of rows(p[`${PRICE_KEYS[key]}_tiers`])) {
      const tier = object(row);
      const rate = rateOf(tier?.cost);
      if (!tier || !integer(tier.min) || tier.min < 0 || rate === undefined) continue;
      if (tier.min === 0) prices[key] = Math.max(prices[key], rate);
      else threshold = Math.min(threshold, tier.min);
      long[key] = Math.max(long[key], rate);
    }
  }
  if (p.input_cache_read === undefined && p.input_cache_read_tiers === undefined) long.cacheRead = long.input;
  if (p.input_cache_write === undefined && p.input_cache_write_tiers === undefined) long.cacheWrite = long.input;
  return {
    prices,
    ...(Number.isFinite(threshold) ? { longContext: { aboveInputTokens: threshold - 1, prices: long } } : {}),
  };
}

export function parseVercelModels(body: unknown): Record<string, ModelInfo> {
  const models: Record<string, ModelInfo> = {};
  let count = 0;
  for (const raw of rows(object(body)?.data)) {
    const m = object(raw);
    if (m?.type !== "language" || !slug(m.id) || m.id.startsWith("vmc/")) continue;
    const tags = strings(m.tags);
    if (!tags.includes("tool-use") || !integer(m.context_window) || m.context_window < 32_000) continue;
    if (typeof m.name !== "string" || !m.name.trim() || m.name.length > 120) continue;
    const pricing = pricingOf(m.pricing);
    if (!pricing) continue;
    const options = rows(m.reasoning_options).map(object);
    const values = options.flatMap((option) => (option?.type === "effort" ? strings(option.values) : []));
    const efforts = EFFORTS.filter((effort) => values.includes(effort));
    const images = strings(object(m.modalities)?.input).includes("image") || tags.includes("vision");
    const id = `vercel:${m.id}`;
    if (Object.hasOwn(models, id)) continue;
    models[id] = {
      provider: "vercel",
      label: m.name,
      ...pricing,
      serverSideFallback: false,
      contextWindow: m.context_window,
      ...(integer(m.max_tokens) && m.max_tokens > 0 && m.max_tokens <= m.context_window
        ? { maxOutputTokens: m.max_tokens }
        : {}),
      ...(images ? { images: true } : {}),
      ...(!tags.includes("structured-output") ? { structuredOutput: false } : {}),
      ...(efforts.length
        ? { reasoning: true, efforts, leastThinking: efforts.includes("none") ? "off" : "minimal" }
        : {}),
      ...(m.id === "openai/gpt-6-luna" ? { cheap: true } : {}),
      pick: false,
    };
    if (++count === 2_000) break;
  }
  return models;
}

let http: typeof fetch | null = null;
let readAt = 0;
let failedAt = 0;
let reading: Promise<void> | null = null;
const RETRY_MS = 60_000;

export function enableVercelModels(fetcher: typeof fetch | null) {
  http = fetcher ? vercelFetch(fetcher) : null;
}

export function setVercelModels(models: Record<string, ModelInfo>, at = Date.now()) {
  setListedModels(models, "vercel");
  readAt = at;
  failedAt = 0;
}

export const vercelListed = () => readAt > 0;

function refresh(fetcher: typeof fetch): Promise<void> {
  reading ??= Promise.resolve().then(async () => {
    try {
      const res = await fetcher(`${VERCEL_API}/v1/models`, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`Vercel AI Gateway answered ${res.status}`);
      const models = parseVercelModels(await res.json());
      if (Object.keys(models).length === 0) throw new Error("Vercel AI Gateway listed no model we can use");
      setVercelModels(models);
    } catch {
      failedAt = Date.now();
    } finally {
      reading = null;
    }
  });
  return reading;
}

export async function ensureVercelModels(model?: string): Promise<void> {
  const now = Date.now();
  if (!http || now - failedAt < RETRY_MS) return;
  if (!readAt || (model && !modelInfo(model) && now - readAt > RETRY_MS)) return refresh(http);
  if (now - readAt > 60 * RETRY_MS) void refresh(http);
}

export function vercelFallbacks(model: string, policy?: VercelRoutingPolicy): string[] {
  const primary = vercelModelOf(model);
  const info = modelInfo(model);
  if (!primary || !info) return [];
  return (policy?.models?.[primary]?.fallbacks ?? []).filter((fallback) => {
    const next = modelInfo(`vercel:${fallback}`);
    return (
      next && (!info.images || next.images) && (info.structuredOutput === false || next.structuredOutput !== false)
    );
  });
}

function amount(value: unknown): number | undefined {
  const n = usd(value, Number.MAX_SAFE_INTEGER / 1e9);
  return n === undefined ? undefined : Math.round(n * 1e9);
}

function usageOf(value: unknown): { model?: string; usage?: VercelUsage } {
  const event = object(value);
  const meta = object(event?.providerMetadata ?? event?.provider_metadata);
  const gateway = object(meta?.gateway);
  if (!gateway) return {};
  const routing = object(gateway.routing);
  const success = rows(routing?.modelAttempts)
    .map(object)
    .find((attempt) => attempt?.success === true);
  const model = success?.canonicalSlug ?? routing?.canonicalSlug;
  const provider = routing?.finalProvider;
  const costNanoUsd = amount(gateway.cost);
  const marketCostNanoUsd = amount(gateway.marketCost);
  const usage: VercelUsage = {
    ...(typeof provider === "string" && VERCEL_PROVIDER_SLUG.test(provider) ? { finalProvider: provider } : {}),
    ...(costNanoUsd !== undefined ? { costNanoUsd } : {}),
    ...(marketCostNanoUsd !== undefined ? { marketCostNanoUsd } : {}),
    ...(typeof gateway.isByok === "boolean" ? { isByok: gateway.isByok } : {}),
  };
  return { ...(slug(model) ? { model } : {}), ...(Object.keys(usage).length ? { usage } : {}) };
}

export function createVercelProvider(options: { fetch?: typeof fetch; maxRetries?: number } = {}): ModelProvider {
  const http = vercelFetch(options.fetch ?? fetch);
  return {
    id: "vercel",
    async stream(request, { apiKey, gateway, onDelta, onNote }) {
      const model = vercelModelOf(request.model);
      const info = modelInfo(request.model);
      if (!model || !info) throw new ProviderError("This model is not listed by Vercel AI Gateway", false);
      const fallbacks = vercelFallbacks(request.model, gateway);
      const only = gateway?.models?.[model]?.only;
      const reasoning = reasoningFor(request.effort, info);
      let usedModel: string | undefined;
      let gatewayUsage: VercelUsage | undefined;
      const vercel: VercelWireOptions = {
        info,
        // Cross-model translation cannot assume the fallback accepts this effort.
        ...(!fallbacks.length && reasoning && "effort" in reasoning ? { reasoningEffort: reasoning.effort } : {}),
        providerOptions: {
          gateway: {
            only: only?.length ? only : [model.split("/")[0] as string],
            ...(fallbacks.length ? { models: fallbacks } : {}),
            ...(gateway?.zeroDataRetention === true ? { zeroDataRetention: true } : {}),
          },
        },
        onEvent(event) {
          const parsed = usageOf(event);
          if (parsed.model) usedModel = parsed.model;
          if (parsed.usage) gatewayUsage = { ...gatewayUsage, ...parsed.usage };
        },
      };
      const transport = { fetch: http, maxRetries: options.maxRetries, vercel };
      const inner = model.startsWith("anthropic/")
        ? createAnthropicProvider({ ...transport, id: "vercel", baseURL: VERCEL_API })
        : createOpenRouterProvider({ ...transport, compatible: { id: "vercel", baseURL: `${VERCEL_API}/v1` } });
      const result = await inner.stream({ ...request, model }, { apiKey, onDelta, onNote });
      const chain = [model, ...fallbacks];
      const returned = chain.find(
        (candidate) => candidate === result.model || candidate.split("/")[1] === result.model,
      );
      const served = usedModel && modelInfo(`vercel:${usedModel}`) ? usedModel : (returned ?? model);
      return { ...result, model: `vercel:${served}`, ...(gatewayUsage ? { gatewayUsage } : {}) };
    },
  };
}
