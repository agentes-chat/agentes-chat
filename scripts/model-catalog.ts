#!/usr/bin/env bun
/**
 * Adds the providers' new models to the catalog (`packages/providers/src/catalog.ts`) from OpenRouter's public model
 * list (`GET /api/v1/models`: no key, no paid call), which carries each maker's models with prices and windows. A
 * model is new when no catalog row of its provider has its id and OpenRouter listed it after the newest one that does
 * (60 days back for a provider with none listed). Each new row is put after its provider's last one, with the prices
 * and window the list gives and nothing else (no tier, no `recommended`): a person checks it on the provider's own
 * page before merging. Prints a summary for the pull request; with nothing new it leaves the file as it is. The
 * `model-catalog` workflow runs it daily and opens one draft pull request with the change, never merged by itself.
 *
 *   bun scripts/model-catalog.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MODEL_CATALOG, type ModelInfo } from "../packages/providers/src/catalog";
import { newModels as listNewModels, type NewModel } from "../packages/providers/src/new-models";
import { OPENROUTER_API, parseOpenRouterModels } from "../packages/providers/src/openrouter";

const FILE = path.join(import.meta.dir, "../packages/providers/src/catalog.ts");

/** OpenRouter ids a person chose not to carry: listed here, they are never proposed again. */
export const IGNORED: readonly string[] = [];

/** The catalog's new models (`newModels` in the providers package), less the ones a person chose not to carry. */
export const newModels = (
  body: unknown,
  catalog: Record<string, ModelInfo> = MODEL_CATALOG,
  ignored: readonly string[] = IGNORED,
  now = Date.now(),
): NewModel[] => listNewModels(body, catalog, ignored, now);

const num = (n: number) => (n >= 10_000 ? n.toLocaleString("en-US").replaceAll(",", "_") : String(n));
const prices = (p: ModelInfo["prices"]) =>
  `{ input: ${num(p.input)}, output: ${num(p.output)}, cacheRead: ${num(p.cacheRead)}, cacheWrite: ${num(p.cacheWrite)} }`;

/** A catalog row as source text, its comment saying where it came from and what is left to a person. */
export function renderRow({ id, source, listed, info }: NewModel): string {
  const lines = [
    "  // New on OpenRouter's public list, added for review: check the id, prices and window on the provider's own page,",
    `  // then set tier, recommended and the rest by hand. Listed as \`${source}\` on ${listed}.`,
    `  ${JSON.stringify(id)}: {`,
    `    provider: ${JSON.stringify(info.provider)},`,
    `    label: ${JSON.stringify(info.label)},`,
    `    prices: ${prices(info.prices)},`,
  ];
  if (info.longContext) {
    lines.push(
      "    longContext: {",
      `      aboveInputTokens: ${num(info.longContext.aboveInputTokens)},`,
      `      prices: ${prices(info.longContext.prices)},`,
      "    },",
    );
  }
  if (info.contextWindow) lines.push(`    contextWindow: ${num(info.contextWindow)},`);
  if (info.maxOutputTokens) lines.push(`    maxOutputTokens: ${num(info.maxOutputTokens)},`);
  if (info.efforts) lines.push(`    efforts: [${info.efforts.map((e) => JSON.stringify(e)).join(", ")}],`);
  if (info.images) lines.push("    images: true,");
  lines.push("    serverSideFallback: false,");
  if (info.reasoning) lines.push("    reasoning: true,");
  lines.push("  },");
  return `${lines.join("\n")}\n`;
}

/** The catalog's source with each row after its provider's last one (at the table's end for a provider with none). */
export function insertRows(source: string, models: readonly NewModel[]): string {
  let out = source;
  for (const m of models) {
    const start = out.indexOf("export const MODEL_CATALOG");
    const end = out.indexOf("\n};\n", start);
    if (start < 0 || end < 0) throw new Error("MODEL_CATALOG not found in the catalog's source");
    const last = out.lastIndexOf(`provider: ${JSON.stringify(m.info.provider)},`, end);
    const rowEnd = last > start ? out.indexOf("\n  },\n", last) : -1;
    const at = rowEnd > 0 && rowEnd < end ? rowEnd + "\n  },\n".length : end + 1;
    out = out.slice(0, at) + renderRow(m) + out.slice(at);
  }
  return out;
}

const usd = (nano: number) => `$${+(nano / 1000).toFixed(4)}`;

/** The pull request's summary: one line a model. */
export function summary(models: readonly NewModel[]): string {
  return [
    "New models on OpenRouter's public list (`bun scripts/model-catalog.ts`), added with its prices and windows.",
    "Check each against the provider's own model and pricing pages, set `tier`, `recommended` and the",
    "rest by hand, then mark this ready. A model not to carry goes in `IGNORED` in the script: closing this pull",
    "request does not stop its rows from coming back once anything else is new.",
    "",
    "Edits pushed here are kept: once this branch has a commit of anyone but the bot, or is marked ready, the daily",
    "run only comments with what it finds. CI does not start on the bot's pushes: close and reopen this pull request",
    "(or push a commit) to run the checks before merging.",
    "",
    "| Provider | Id | Name | Input / output per MTok | Window | OpenRouter id |",
    "| --- | --- | --- | --- | --- | --- |",
    ...models.map(
      ({ id, source, info }) =>
        `| ${info.provider} | \`${id}\` | ${info.label} | ${usd(info.prices.input)} / ${usd(info.prices.output)} | ${info.contextWindow ? num(info.contextWindow) : "?"} | \`${source}\` |`,
    ),
  ].join("\n");
}

if (import.meta.main) {
  const res = await fetch(`${OPENROUTER_API}/models`, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`OpenRouter answered ${res.status}`);
  const body = await res.json();
  if (Object.keys(parseOpenRouterModels(body)).length === 0) throw new Error("OpenRouter listed no model we can use");
  const models = newModels(body);
  if (models.length === 0) console.log("Nothing new.");
  else {
    writeFileSync(FILE, insertRows(readFileSync(FILE, "utf8"), models));
    console.log(summary(models));
  }
}
