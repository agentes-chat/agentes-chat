import { afterEach, expect, test } from "bun:test";
import {
  agreedPrice,
  clearLearnedModels,
  costNanoUsd,
  disputedModels,
  enableModelFeeds,
  familyPriceRow,
  isKnownModel,
  LITELLM_PRICES_URL,
  learnedModels,
  listedModels,
  MODEL_CATALOG,
  MODELS_DEV_URL,
  type ModelInfo,
  modelInfo,
  newestClaudeModels,
  openRouterFeed,
  parseLiteLLM,
  parseModelsDev,
  readModelFeeds,
  setLearnedModels,
  type TokenPrices,
} from "../src";

afterEach(() => {
  enableModelFeeds(null);
  clearLearnedModels();
});

// Made-up models and prices: `zephyr` is no family the catalog knows, so only two lists can agree on it.
const ZEPHYR = { input: 3000, output: 15000, cacheRead: 300, cacheWrite: 3750 };

const modelsDev = (
  id: string,
  usdPerMillion: { input: number; output: number; cache_read: number; cache_write: number },
  extra = {},
) => ({
  anthropic: {
    models: {
      [id]: {
        id,
        name: "Claude Zephyr 9",
        cost: usdPerMillion,
        limit: { context: 400_000, output: 64_000 },
        reasoning: true,
        reasoning_options: [{ type: "effort", values: ["low", "medium", "high", "xhigh", "max"] }],
        ...extra,
      },
    },
  },
});

const litellm = (key: string, usdPerToken: TokenPrices, extra = {}) => ({
  [key]: {
    litellm_provider: "anthropic",
    mode: "chat",
    input_cost_per_token: usdPerToken.input,
    output_cost_per_token: usdPerToken.output,
    cache_read_input_token_cost: usdPerToken.cacheRead,
    cache_creation_input_token_cost: usdPerToken.cacheWrite,
    max_input_tokens: 500_000,
    max_output_tokens: 32_000,
    ...extra,
  },
});

const perToken = (p: TokenPrices): TokenPrices => ({
  input: p.input / 1e9,
  output: p.output / 1e9,
  cacheRead: p.cacheRead / 1e9,
  cacheWrite: p.cacheWrite / 1e9,
});
const perMillion = (p: TokenPrices) => ({
  input: p.input / 1000,
  output: p.output / 1000,
  cache_read: p.cacheRead / 1000,
  cache_write: p.cacheWrite / 1000,
});

test("both lists parse to exact nano-USD prices under the provider's own ids", () => {
  const dev = parseModelsDev(modelsDev("claude-zephyr-9", perMillion(ZEPHYR)));
  const lite = parseLiteLLM(litellm("claude-zephyr-9", perToken(ZEPHYR)));
  expect(dev.get("claude-zephyr-9")).toEqual({
    prices: ZEPHYR,
    label: "Claude Zephyr 9",
    contextWindow: 400_000,
    maxOutputTokens: 64_000,
    efforts: ["low", "medium", "high", "xhigh", "max"],
    reasoning: true,
  });
  expect(lite.get("claude-zephyr-9")?.prices).toEqual(ZEPHYR);
  // A provider prefix goes; another cloud's copy, a dated snapshot, an older line or a non-chat row doesn't count.
  const more = parseLiteLLM({
    ...litellm("anthropic/claude-zephyr-10", perToken(ZEPHYR)),
    ...litellm("bedrock/anthropic.claude-zephyr-9", perToken(ZEPHYR)),
    ...litellm("claude-zephyr-9-20270101", perToken(ZEPHYR)),
    ...litellm("claude-3-haiku-20240307", perToken(ZEPHYR)),
    ...litellm("claude-zephyr-embed", perToken(ZEPHYR), { mode: "embedding" }),
  });
  expect([...more.keys()]).toEqual(["claude-zephyr-10"]);
});

test("a price between two nano-USD is rounded to the nearer, in both lists alike, never read as missing", () => {
  // US$ 0.0375 a million tokens is 37.5 nano-USD a token.
  const read = { ...ZEPHYR, cacheRead: 37.5 };
  const feeds = [
    parseModelsDev(modelsDev("claude-zephyr-9", perMillion(read))),
    parseLiteLLM(litellm("claude-zephyr-9", perToken(read))),
  ];
  expect(feeds.map((f) => f.get("claude-zephyr-9")?.prices.cacheRead)).toEqual([38, 38]);
  expect(agreedPrice("claude-zephyr-9", feeds)).toEqual({ ...ZEPHYR, cacheRead: 38 });
  // A price given but not a sane number leaves the model unpriced by that list.
  expect(
    parseModelsDev(modelsDev("claude-zephyr-9", { ...perMillion(ZEPHYR), cache_write: "1.25" as never })).size,
  ).toBe(0);
});

test("a cache write no list gives is never input's where the maker charges writes apart: the model stays unpriced", () => {
  const { cache_write: _, ...noWrite } = perMillion(ZEPHYR);
  const lite = litellm("claude-zephyr-9", perToken(ZEPHYR));
  delete (lite["claude-zephyr-9"] as Record<string, unknown>).cache_creation_input_token_cost;
  const feeds = [parseModelsDev(modelsDev("claude-zephyr-9", noWrite as never)), parseLiteLLM(lite)];
  expect(feeds.map((f) => f.size)).toEqual([0, 0]);
  expect(learnedModels(feeds)).toEqual({});
  // OpenRouter's parse reads a missing write as input's: that counts as none for such a maker.
  const openrouter = openRouterFeed([
    [
      "anthropic/claude-zephyr-9",
      {
        provider: "openrouter",
        label: "Claude Zephyr 9",
        prices: { ...ZEPHYR, cacheWrite: ZEPHYR.input },
        serverSideFallback: false,
      },
    ],
  ]);
  expect(openrouter.size).toBe(0);
  // A maker whose catalog rows all charge writes at input's rate: a missing write is input's, as there.
  const gemini = parseLiteLLM({
    "gemini-zephyr-9-pro": {
      litellm_provider: "gemini",
      mode: "chat",
      input_cost_per_token: 2e-6,
      output_cost_per_token: 1.2e-5,
      cache_read_input_token_cost: 2e-7,
    },
  });
  expect(gemini.get("gemini-zephyr-9-pro")?.prices).toEqual({
    input: 2000,
    output: 12000,
    cacheRead: 200,
    cacheWrite: 2000,
  });
});

test("two lists that give the same four prices agree; the learned row runs on the platform key at them", () => {
  const feeds = [
    parseModelsDev(modelsDev("claude-zephyr-9", perMillion(ZEPHYR))),
    parseLiteLLM(litellm("claude-zephyr-9", perToken(ZEPHYR))),
  ];
  expect(agreedPrice("claude-zephyr-9", feeds)).toEqual(ZEPHYR);
  const learned = learnedModels(feeds)["claude-zephyr-9"];
  expect(learned).toMatchObject({
    provider: "anthropic",
    label: "Claude Zephyr 9",
    prices: ZEPHYR,
    contextWindow: 400_000,
    maxOutputTokens: 32_000,
    learned: true,
  });

  expect(isKnownModel("claude-zephyr-9")).toBe(false);
  setLearnedModels(learnedModels(feeds));
  expect(isKnownModel("claude-zephyr-9")).toBe(true);
  expect(modelInfo("claude-zephyr-9")?.estimated).toBeUndefined();
  expect(listedModels().some(([id]) => id === "claude-zephyr-9")).toBe(true);
  const usage = { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 10, cacheWriteTokens: 20 };
  expect(costNanoUsd("claude-zephyr-9", usage)).toBe(1000 * 3000 + 100 * 15000 + 10 * 300 + 20 * 3750);
});

test("lists that differ in any one price don't agree", () => {
  const feeds = [
    parseModelsDev(modelsDev("claude-zephyr-9", perMillion(ZEPHYR))),
    parseLiteLLM(litellm("claude-zephyr-9", perToken({ ...ZEPHYR, cacheRead: 250 }))),
  ];
  expect(agreedPrice("claude-zephyr-9", feeds)).toBeNull();
  expect(learnedModels(feeds)).toEqual({});
});

test("one list at its family's newest catalog row's prices is no agreement: the row never counts", () => {
  const family = familyPriceRow("claude-opus-9-1");
  const prices = MODEL_CATALOG[family ?? ""]?.prices as TokenPrices;
  expect(family).not.toBeNull();
  // A list that copied the previous model's price, as a new model's first entry often is.
  const copied = [parseLiteLLM(litellm("claude-opus-9-1", perToken(prices)))];
  expect(agreedPrice("claude-opus-9-1", copied)).toBeNull();
  expect(learnedModels(copied)).toEqual({});
  const both = [...copied, parseModelsDev(modelsDev("claude-opus-9-1", perMillion(prices)))];
  expect(agreedPrice("claude-opus-9-1", both)).toEqual(prices);
});

test("OpenRouter's dotted Claude ids count as the same model", () => {
  const openrouter: [string, ModelInfo][] = [
    [
      "anthropic/claude-zephyr-9.1",
      { provider: "openrouter", label: "Claude Zephyr 9.1", prices: ZEPHYR, serverSideFallback: false },
    ],
    [
      "~anthropic/claude-zephyr-latest",
      { provider: "openrouter", label: "Latest", prices: ZEPHYR, serverSideFallback: false },
    ],
  ];
  const feed = openRouterFeed(openrouter);
  expect([...feed.keys()]).toEqual(["claude-zephyr-9-1"]);
  expect(
    agreedPrice("claude-zephyr-9-1", [feed, parseModelsDev(modelsDev("claude-zephyr-9-1", perMillion(ZEPHYR)))]),
  ).toEqual(ZEPHYR);
});

test("a list that prices by prompt length or another cache rate never agrees", () => {
  const long = [
    parseModelsDev(modelsDev("claude-zephyr-9", perMillion(ZEPHYR))),
    parseLiteLLM(litellm("claude-zephyr-9", perToken(ZEPHYR), { input_cost_per_token_above_200k_tokens: 6e-6 })),
  ];
  expect(agreedPrice("claude-zephyr-9", long)).toBeNull();
  const hour = [
    parseModelsDev(modelsDev("claude-zephyr-9", perMillion(ZEPHYR))),
    parseLiteLLM(litellm("claude-zephyr-9", perToken(ZEPHYR), { cache_creation_input_token_cost_above_1hr: 5e-6 })),
  ];
  expect(agreedPrice("claude-zephyr-9", hour)).toBeNull();
  // At 2× input, a 1-hour write is what `tokensCost` charges: still agreed.
  const twice = [
    parseModelsDev(modelsDev("claude-zephyr-9", perMillion(ZEPHYR))),
    parseLiteLLM(litellm("claude-zephyr-9", perToken(ZEPHYR), { cache_creation_input_token_cost_above_1hr: 6e-6 })),
  ];
  expect(agreedPrice("claude-zephyr-9", twice)).toEqual(ZEPHYR);
  const tiers = parseModelsDev(
    modelsDev("claude-zephyr-9", { ...perMillion(ZEPHYR), context_over_200k: { input: 6 } } as never),
  );
  expect(
    agreedPrice("claude-zephyr-9", [tiers, parseLiteLLM(litellm("claude-zephyr-9", perToken(ZEPHYR)))]),
  ).toBeNull();
});

test("a learned row never picks itself and never shadows the catalog", () => {
  const catalogId = Object.keys(MODEL_CATALOG)[0] as string;
  const before = MODEL_CATALOG[catalogId];
  setLearnedModels({
    "claude-zephyr-9": {
      provider: "anthropic",
      label: "Claude Zephyr 9",
      prices: ZEPHYR,
      tier: "large",
      recommended: true,
      router: true,
      cheap: true,
      serverSideFallback: true,
    },
    [catalogId]: { provider: "anthropic", label: "Wrong", prices: ZEPHYR, serverSideFallback: false },
  });
  const info = modelInfo("claude-zephyr-9");
  expect(info).toMatchObject({ learned: true, serverSideFallback: false });
  for (const k of ["tier", "recommended", "router", "cheap"] as const) expect(info?.[k]).toBeUndefined();
  expect(modelInfo(catalogId)).toBe(before);
});

test("reads go only to the two lists; one down leaves its models unagreed", async () => {
  const asked: string[] = [];
  enableModelFeeds((async (input: string) => {
    asked.push(input);
    if (input === MODELS_DEV_URL) throw new Error("down");
    return Response.json(litellm("claude-zephyr-9", perToken(ZEPHYR)));
  }) as unknown as typeof fetch);
  expect(await readModelFeeds()).toEqual({});
  expect(asked.sort()).toEqual([LITELLM_PRICES_URL, MODELS_DEV_URL].sort());
});

test("both lists agree through a read; both down: nothing throws and nothing is read", async () => {
  enableModelFeeds((async (input: string) =>
    Response.json(
      input === MODELS_DEV_URL
        ? modelsDev("claude-zephyr-9", perMillion(ZEPHYR))
        : litellm("claude-zephyr-9", perToken(ZEPHYR)),
    )) as unknown as typeof fetch);
  expect((await readModelFeeds())?.["claude-zephyr-9"]?.prices).toEqual(ZEPHYR);
  enableModelFeeds((async () => new Response("nope", { status: 503 })) as unknown as typeof fetch);
  expect(await readModelFeeds()).toBeNull();
});

test("MODEL_FEEDS=off: no read", async () => {
  let asked = 0;
  enableModelFeeds((async () => {
    asked++;
    return new Response("{}");
  }) as unknown as typeof fetch);
  enableModelFeeds(null);
  expect(await readModelFeeds()).toBeNull();
  expect(asked).toBe(0);
});

test("an older line than its family's newest row and a moving -latest alias are never learned", () => {
  const family = familyPriceRow("claude-opus-1-1") ?? "";
  const prices = MODEL_CATALOG[family]?.prices as TokenPrices;
  const ids = ["claude-opus-1-1", "claude-opus-latest", "claude-opus-99"];
  const feeds = [
    parseLiteLLM(Object.assign({}, ...ids.map((id) => litellm(id, perToken(prices))))),
    parseModelsDev({
      anthropic: { models: Object.fromEntries(ids.map((id) => [id, { id, cost: perMillion(prices) }])) },
    }),
  ];
  expect(Object.keys(learnedModels(feeds))).toEqual(["claude-opus-99"]);
});

test("a learned Claude model is each family's newest at once, for Claude Code's choices", () => {
  const before = newestClaudeModels().get("zephyr");
  setLearnedModels({
    "claude-zephyr-9": { provider: "anthropic", label: "Claude Zephyr 9", prices: ZEPHYR, serverSideFallback: false },
  });
  expect(before).toBeUndefined();
  expect(newestClaudeModels().get("zephyr")).toBe("claude-zephyr-9");
  clearLearnedModels();
  expect(newestClaudeModels().get("zephyr")).toBeUndefined();
});

test("a kept price is disputed once a list gives another and no two agree; a list down or silent disputes nothing", () => {
  const corrected = { ...ZEPHYR, input: 5000 };
  const dev = parseModelsDev(modelsDev("claude-zephyr-9", perMillion(ZEPHYR)));
  const kept = { "claude-zephyr-9": ZEPHYR };
  expect(disputedModels([dev, parseLiteLLM(litellm("claude-zephyr-9", perToken(ZEPHYR)))], kept)).toEqual([]);
  expect(disputedModels([dev, parseLiteLLM(litellm("claude-zephyr-9", perToken(corrected)))], kept)).toEqual([
    "claude-zephyr-9",
  ]);
  expect(disputedModels([dev, parseLiteLLM(null)], kept)).toEqual([]);
  // Both moved to a new price: replaced by the agreement, and disputed until then.
  const both = [
    parseModelsDev(modelsDev("claude-zephyr-9", perMillion(corrected))),
    parseLiteLLM(litellm("claude-zephyr-9", perToken(corrected))),
  ];
  expect(disputedModels(both, kept)).toEqual(["claude-zephyr-9"]);
  expect(learnedModels(both)["claude-zephyr-9"]?.prices).toEqual(corrected);
});

test("a learned row left out is withdrawn: off every list and the platform key, yet it prices a call already running", () => {
  const usage = { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const zephyr = {
    provider: "anthropic" as const,
    label: "Claude Zephyr 9",
    prices: ZEPHYR,
    serverSideFallback: false,
  };
  setLearnedModels({ "claude-zephyr-9": zephyr });
  expect(isKnownModel("claude-zephyr-9")).toBe(true);
  setLearnedModels({});
  expect(isKnownModel("claude-zephyr-9")).toBe(false);
  expect(modelInfo("claude-zephyr-9")).toMatchObject({ estimated: true, prices: ZEPHYR });
  expect(modelInfo("claude-zephyr-9")?.learned).toBeUndefined();
  expect(listedModels().some(([id]) => id === "claude-zephyr-9")).toBe(false);
  expect(costNanoUsd("claude-zephyr-9", usage)).toBe(1000 * ZEPHYR.input + 100 * ZEPHYR.output);
  setLearnedModels({ "claude-zephyr-9": zephyr });
  expect(modelInfo("claude-zephyr-9")).toMatchObject({ learned: true });
});
