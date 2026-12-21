import { MODEL_CATALOG, type ModelInfo, type ProviderId } from "./catalog";
import { REASONING_EFFORTS } from "./model-limits";
import { parseOpenRouterModels } from "./openrouter";

/** OpenRouter's maker prefix → the catalog's provider. xAI has no API provider here: Grok goes through OpenRouter. */
export const MAKERS: Record<string, ProviderId> = {
  anthropic: "anthropic",
  openai: "openai",
  google: "gemini",
  deepseek: "deepseek",
  moonshotai: "moonshot",
  "z-ai": "zai",
  minimax: "minimax",
};

const FALLBACK_DAYS = 60;

export interface NewModel {
  id: string;
  /** OpenRouter's id it came from. */
  source: string;
  /** When OpenRouter listed it (UTC day). */
  listed: string;
  info: ModelInfo;
}

/** An id compared across makers' spellings: Anthropic writes `claude-opus-5-5` where OpenRouter writes `5.5`. */
export const sameModelId = (id: string) => id.toLowerCase().replaceAll(".", "-");

/**
 * The provider's API id: Anthropic writes versions with dashes (`claude-opus-5-5`), MiniMax capitalizes each word
 * (`minimax-m3.1-flash` → `MiniMax-M3.1-Flash`), the rest as OpenRouter does.
 */
const apiId = (provider: ProviderId, name: string) =>
  provider === "anthropic"
    ? name.replaceAll(".", "-")
    : provider === "minimax"
      ? name
          .split("-")
          .map((w) => (w === "minimax" ? "MiniMax" : w.charAt(0).toUpperCase() + w.slice(1)))
          .join("-")
      : name;

/**
 * The providers' models in OpenRouter's public list (`GET /api/v1/models`, no key) that the catalog lacks, each as a
 * catalog row: its prices, window, output limit and reasoning levels as the list gives them, nothing else (no tier,
 * no `recommended`). A model is new when no catalog row of its provider has its id and OpenRouter listed it after the
 * newest one that does (60 days back for a provider with none listed). The daily `model-catalog` workflow writes them
 * into the catalog for review; the server learns the ones its own keys list (`learnedModels`).
 */
export function newModels(
  body: unknown,
  catalog: Record<string, ModelInfo> = MODEL_CATALOG,
  ignored: readonly string[] = [],
  now = Date.now(),
): NewModel[] {
  const raw = (body as { data?: { id?: unknown; created?: unknown }[] } | null)?.data ?? [];
  const created = new Map(
    raw.flatMap((m) => (typeof m.id === "string" && typeof m.created === "number" ? [[m.id, m.created]] : [])),
  );
  const known = new Set(Object.entries(catalog).map(([id, m]) => `${m.provider} ${sameModelId(id)}`));
  const candidates: (NewModel & { at: number })[] = [];
  const newest = new Map<ProviderId, number>();
  for (const [source, info] of Object.entries(parseOpenRouterModels(body))) {
    const [maker, name] = source.split("/") as [string, string];
    const provider = MAKERS[maker];
    // Variants (`:free`), aliases (`~…-latest`) and dated snapshots (`-0731`, `-20261017`) of a line are no new model.
    if (!provider || name.includes(":") || source.startsWith("~") || /-(\d{4}|\d{8})$/.test(name)) continue;
    const at = created.get(source) ?? 0;
    if (known.has(`${provider} ${sameModelId(name)}`)) {
      newest.set(provider, Math.max(newest.get(provider) ?? 0, at));
      continue;
    }
    if (ignored.includes(source)) continue;
    const { label, prices, longContext, contextWindow, maxOutputTokens, reasoning, efforts, images } = info;
    // The levels the list names, as the apps offer them (`none` and `minimal` aren't: low is the least).
    const levels = efforts ? REASONING_EFFORTS.filter((e) => efforts.includes(e)) : undefined;
    candidates.push({
      id: apiId(provider, name),
      source,
      listed: new Date(at * 1000).toISOString().slice(0, 10),
      at,
      info: {
        provider,
        label: label.replace(/^[^:]+: /, ""),
        prices,
        ...(longContext ? { longContext } : {}),
        ...(contextWindow ? { contextWindow } : {}),
        ...(maxOutputTokens ? { maxOutputTokens } : {}),
        ...(levels ? { efforts: levels } : {}),
        ...(images ? { images: true } : {}),
        serverSideFallback: false,
        // Only OpenAI's rows take a reasoning effort.
        ...(provider === "openai" && reasoning ? { reasoning } : {}),
      },
    });
  }
  const fallback = now / 1000 - FALLBACK_DAYS * 86_400;
  return candidates
    .filter((m) => m.at > (newest.get(m.info.provider) ?? fallback))
    .sort((a, b) => a.at - b.at)
    .map(({ at: _, ...m }) => m);
}

/**
 * The new models (`newModels`) a provider's own list names, by its own id and name: what the platform's keys may run
 * the day it ships, priced from OpenRouter's list. A model only OpenRouter lists, or only the key, isn't learned.
 */
export function learnedModels(
  body: unknown,
  lists: Partial<Record<ProviderId, readonly { id: string; label?: string }[]>>,
  now = Date.now(),
): Record<string, ModelInfo> {
  const out: Record<string, ModelInfo> = {};
  for (const m of newModels(body, MODEL_CATALOG, [], now)) {
    const own = lists[m.info.provider]?.find((l) => sameModelId(l.id) === sameModelId(m.id));
    if (own) out[own.id] = { ...m.info, label: own.label ?? m.info.label };
  }
  return out;
}
