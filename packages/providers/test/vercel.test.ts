import { afterEach, expect, test } from "bun:test";
import {
  costNanoUsd,
  createModelProviders,
  createVercelProvider,
  enableVercelModels,
  ensureVercelModels,
  isOpenRouterModel,
  keyRefusalOf,
  type ModelMessage,
  modelInfo,
  modelProvider,
  ProviderError,
  parseVercelModels,
  setVercelModels,
  VERCEL_API,
} from "../src";
import { sse } from "./scripted";

const gpt = "openai/gpt-6-luna";
const claude = "anthropic/claude-opus-5.5";
const noEffort = "google/plain";
const catalogRow = {
  type: "language",
  name: "Language model",
  tags: ["tool-use", "vision", "structured-output"],
  context_window: 500_000,
  max_tokens: 64_000,
  pricing: {
    input: "0.0000001",
    output: "0.0000005",
    input_tiers: [{ cost: "0.0000002", min: 272001 }],
    output_tiers: [{ cost: "0.00000075", min: 272001 }],
    input_cache_read: "0.00000001",
  },
  reasoning_options: [{ type: "effort", values: ["none", "low", "high"] }],
};
const catalog = {
  data: [
    { ...catalogRow, id: gpt },
    {
      ...catalogRow,
      id: claude,
      pricing: { input: "0.000004", output: "0.000020", input_cache_write: "0.000005" },
    },
    {
      ...catalogRow,
      id: noEffort,
      tags: ["tool-use"],
      reasoning_options: [{ type: "toggle" }],
      pricing: { ...catalogRow.pricing, peak_pricing: { multiplier: 2 } },
    },
    { ...catalogRow, id: "openai/gpt-6-luna-decisions", type: "evaluation" },
    { ...catalogRow, id: "example/unpriced", pricing: { input: 10, output: "bad" } },
    { ...catalogRow, id: "example/short", context_window: 10 },
  ],
};

afterEach(() => {
  enableVercelModels(null);
  setVercelModels({}, 0);
});

test("Vercel's catalog supplies limits, modalities, structured output and conservative context tier prices", () => {
  setVercelModels(parseVercelModels(catalog));
  expect(Object.keys(parseVercelModels(catalog))).toEqual([gpt, claude, noEffort].map((id) => `vercel:${id}`));
  expect(modelProvider(`vercel:${gpt}`)).toBe("vercel");
  expect(isOpenRouterModel(`vercel:${gpt}`)).toBe(false);
  expect(createModelProviders().vercel?.id).toBe("vercel");
  expect(modelInfo(`vercel:${gpt}`)).toMatchObject({
    maxOutputTokens: 64_000,
    contextWindow: 500_000,
    images: true,
    leastThinking: "off",
    prices: { input: 100, output: 500, cacheRead: 10, cacheWrite: 100 },
    longContext: {
      aboveInputTokens: 272_000,
      prices: { input: 200, output: 750, cacheRead: 10, cacheWrite: 200 },
    },
  });
  expect(modelInfo(`vercel:${noEffort}`)).toMatchObject({
    structuredOutput: false,
    prices: { input: 200, output: 1000, cacheRead: 20, cacheWrite: 200 },
    longContext: { prices: { input: 400, output: 1500, cacheRead: 20, cacheWrite: 400 } },
  });
});

const stream = (chunks: unknown[]) =>
  new Response(`${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
const textChunk = (model: string) => ({ model, choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] });
const metadata = {
  gateway: {
    cost: "0",
    marketCost: "0.00017",
    isByok: true,
    routing: { canonicalSlug: claude, finalProvider: "anthropic" },
  },
};

function fakeGateway() {
  const requests: { path: string; headers: Headers; body: Record<string, unknown> }[] = [];
  const transport = (async (input) => {
    const request = input instanceof Request ? input : new Request(input.toString());
    const { origin, pathname } = new URL(request.url);
    expect(origin).toBe(VERCEL_API);
    for (const name of request.headers.keys())
      expect(name).not.toMatch(/^(?:ai-reporting-|x-vercel-|x-ai-gateway-|http-referer$|x-openrouter-)/i);
    const body = request.body ? ((await request.json()) as Record<string, unknown>) : {};
    const options = body.providerOptions as { gateway?: { models?: string[] } } | undefined;
    for (const target of [body, options ?? {}, options?.gateway ?? {}])
      for (const field of Object.keys(target))
        expect(field).not.toMatch(/^(?:user|tags|metadata|.*reporting.*|.*quota.*|sessionId)$/i);
    requests.push({ path: pathname, headers: request.headers, body });
    if (pathname === "/v1/models") return Response.json(catalog);
    if (pathname === "/v1/chat/completions")
      return stream([
        textChunk(String(body.model)),
        {
          choices: [],
          usage: { prompt_tokens: 50, completion_tokens: 3 },
          ...(options?.gateway?.models?.includes(claude) ? { provider_metadata: metadata } : {}),
        },
      ]);
    if (pathname === "/v1/messages")
      return new Response(
        sse([
          {
            type: "message_start",
            message: {
              id: "msg_1",
              type: "message",
              role: "assistant",
              model: claude,
              content: [],
              stop_reason: null,
              usage: { input_tokens: 50, output_tokens: 0 },
            },
          },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: { output_tokens: 3 },
            providerMetadata: metadata,
          },
          { type: "message_stop" },
        ]),
        { headers: { "content-type": "text/event-stream" } },
      );
    throw new Error(`Unexpected Vercel gateway request to ${pathname}`);
  }) as typeof fetch;
  return { transport, requests };
}

test("every outgoing Gateway request omits reporting, with images, routing and usage over both protocols", async () => {
  const { transport, requests } = fakeGateway();
  enableVercelModels(transport);
  await Promise.all([ensureVercelModels(), ensureVercelModels()]);
  await ensureVercelModels();
  const adapter = createVercelProvider({ fetch: transport, maxRetries: 0 });
  expect(adapter).not.toHaveProperty("generateImage");
  const messages: ModelMessage[] = [
    { role: "user", content: "Read the picture." },
    { role: "assistant", content: [{ type: "tool_use", name: "see", id: "toolu_1", input: {} }] },
    {
      role: "user",
      content: [
        {
          type: "tool_result",
          toolUseId: "toolu_1",
          content: "Picture",
          images: [{ mediaType: "image/png", data: "cGljdHVyZQ==" }],
        },
      ],
    },
  ];
  const request = { system: "s", messages, maxTokens: 100, effort: "high" as const };
  const key = { apiKey: "fake-vercel-key", workspaceId: "other-scope", session: "local-session", onDelta() {} };
  const chat = await adapter.stream(
    { ...request, model: `vercel:${gpt}` },
    {
      ...key,
      gateway: {
        // Extra persisted fields, if any, are ignored by the wire builder.
        ...{ tags: ["never-sent"], user: "never-sent" },
        models: { [gpt]: { only: ["openai", "anthropic"], fallbacks: [claude] } },
        zeroDataRetention: true,
      },
    },
  );
  const message = await adapter.stream({ ...request, model: `vercel:${claude}` }, key);
  await adapter.stream({ ...request, model: `vercel:${noEffort}` }, key);
  await adapter.stream({ ...request, model: `vercel:${gpt}`, effort: "medium" }, key);
  expect(requests.map((r) => r.path)).toEqual([
    "/v1/models",
    "/v1/chat/completions",
    "/v1/messages",
    "/v1/chat/completions",
    "/v1/chat/completions",
  ]);
  expect(requests[0]?.headers.has("authorization")).toBe(false);
  for (const req of requests.slice(1)) {
    expect(req.headers.get("authorization")).toBe("Bearer fake-vercel-key");
    expect(req.headers.has("x-api-key")).toBe(false);
  }
  expect(requests[1]?.body).toMatchObject({
    model: gpt,
    providerOptions: { gateway: { only: ["openai", "anthropic"], models: [claude], zeroDataRetention: true } },
    stream_options: { include_usage: true },
    messages: expect.arrayContaining([
      { role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,cGljdHVyZQ==" } }] },
    ]),
  });
  expect(requests[1]?.body).not.toHaveProperty("reasoning_effort");
  expect(requests[2]?.body).toMatchObject({
    model: claude,
    providerOptions: { gateway: { only: ["anthropic"] } },
    output_config: { effort: "high" },
  });
  expect(requests[2]?.body).not.toHaveProperty("fallbacks");
  expect(JSON.stringify(requests[2]?.body)).toContain('"media_type":"image/png"');
  expect(requests[3]?.body).not.toHaveProperty("reasoning_effort");
  expect(requests[3]?.body).toMatchObject({ providerOptions: { gateway: { only: ["google"] } } });
  expect(JSON.stringify(requests[3]?.body)).not.toContain("image_url");
  expect(requests[4]?.body).toMatchObject({
    reasoning_effort: "high",
    providerOptions: { gateway: { only: ["openai"] } },
  });
  for (const result of [chat, message]) {
    expect(result.model).toBe(`vercel:${claude}`);
    expect(result.gatewayUsage).toEqual({
      finalProvider: "anthropic",
      costNanoUsd: 0,
      marketCostNanoUsd: 170_000,
      isByok: true,
    });
    expect(result.costNanoUsd).toBeUndefined();
    expect(costNanoUsd(result.model, result.usage)).toBe(260_000);
  }
});

test("key checks keep a 401 or Vercel's own 402 budget refusal", async () => {
  setVercelModels(parseVercelModels(catalog));
  const request = { model: `vercel:${gpt}`, system: "s", messages: [], maxTokens: 16 };
  const key = { apiKey: "fake-vercel-key", onDelta() {} };
  for (const [status, code, refusal] of [
    [401, "unauthorized", "invalid"],
    [402, "quota_for_entity_exceeded", "no_credit"],
  ] as const) {
    const http = (() =>
      Promise.resolve(Response.json({ error: { code, message: code } }, { status }))) as unknown as typeof fetch;
    const provider = createVercelProvider({ fetch: http, maxRetries: 0 });
    const error = await provider.stream(request, key).catch((error: unknown) => error);
    expect(error).toBeInstanceOf(ProviderError);
    if (!(error instanceof ProviderError)) throw new Error("Expected a provider refusal");
    expect(error.said).toBe(code);
    expect(keyRefusalOf(error)).toBe(refusal);
  }
});
