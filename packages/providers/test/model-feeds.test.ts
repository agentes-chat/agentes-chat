import { afterEach, expect, test } from "bun:test";
import {
  agreedPrice,
  awaitingLearnedPrice,
  clearLearnedModels,
  costNanoUsd,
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
  openRouterFeed,
  parseLiteLLM,
  parseModelsDev,
  platformRunnable,
  refreshModelFeeds,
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
  // A price no integer nano-USD holds can't be exact: left out.
  expect(parseModelsDev(modelsDev("claude-zephyr-9", { ...perMillion(ZEPHYR), input: 0.0375 })).size).toBe(0);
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
  expect(platformRunnable("claude-zephyr-9")).toBe(false);
  setLearnedModels(learnedModels(feeds));
  expect(isKnownModel("claude-zephyr-9")).toBe(true);
  expect(platformRunnable("claude-zephyr-9")).toBe(true);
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

test("one list and its family's newest catalog row agree; one list alone at other prices doesn't", () => {
  const family = familyPriceRow("claude-opus-9-1");
  const prices = MODEL_CATALOG[family ?? ""]?.prices as TokenPrices;
  expect(family).not.toBeNull();
  const same = [parseLiteLLM(litellm("claude-opus-9-1", perToken(prices)))];
  expect(agreedPrice("claude-opus-9-1", same)).toEqual(prices);
  const other = [parseLiteLLM(litellm("claude-opus-9-1", perToken({ ...prices, output: prices.output + 1000 })))];
  expect(agreedPrice("claude-opus-9-1", other)).toBeNull();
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

test("before the first read, a known maker's new model waits as for an outage; reads go only to the two lists", async () => {
  const asked: string[] = [];
  const opus = MODEL_CATALOG[familyPriceRow("claude-opus-9-1") ?? ""]?.prices as TokenPrices;
  enableModelFeeds((async (input: string) => {
    asked.push(input);
    if (input === MODELS_DEV_URL) throw new Error("down");
    return Response.json(litellm("claude-opus-9-1", perToken(opus)));
  }) as unknown as typeof fetch);
  expect(awaitingLearnedPrice("claude-opus-9-1")).toBe(true);
  expect(awaitingLearnedPrice("not-a-model")).toBe(false);
  await refreshModelFeeds();
  expect(asked.sort()).toEqual([LITELLM_PRICES_URL, MODELS_DEV_URL].sort());
  // One list down: the other and the family's row still agree, and the window is over.
  expect(isKnownModel("claude-opus-9-1")).toBe(true);
  expect(awaitingLearnedPrice("claude-opus-9-2")).toBe(false);
});

test("both lists down: nothing throws, nothing is learned, and the window stays open", async () => {
  enableModelFeeds((async () => new Response("nope", { status: 503 })) as unknown as typeof fetch);
  await refreshModelFeeds();
  expect(isKnownModel("claude-opus-9-1")).toBe(false);
  expect(awaitingLearnedPrice("claude-opus-9-1")).toBe(true);
});

test("MODEL_FEEDS=off: no window, no read", async () => {
  let asked = 0;
  enableModelFeeds((async () => {
    asked++;
    return new Response("{}");
  }) as unknown as typeof fetch);
  enableModelFeeds(null);
  expect(awaitingLearnedPrice("claude-opus-9-1")).toBe(false);
  await refreshModelFeeds();
  expect(asked).toBe(0);
});

test("an older line than its family's newest row and a moving -latest alias are never learned", () => {
  const family = familyPriceRow("claude-opus-1-1") ?? "";
  const prices = MODEL_CATALOG[family]?.prices as TokenPrices;
  const feeds = [
    parseLiteLLM({
      ...litellm("claude-opus-1-1", perToken(prices)),
      ...litellm("claude-opus-latest", perToken(prices)),
      ...litellm("claude-opus-99", perToken(prices)),
    }),
  ];
  expect(Object.keys(learnedModels(feeds))).toEqual(["claude-opus-99"]);
});
