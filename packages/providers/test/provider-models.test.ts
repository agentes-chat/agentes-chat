import { expect, test } from "bun:test";
import {
  estimatedModelInfo,
  isKnownModel,
  listProviderModels,
  MODEL_CATALOG,
  modelInfo,
  parseProviderModels,
  setEstimatedModels,
} from "../src";

test("OpenAI's list keeps its chat models: no audio, image, embedding, old or pro lines, a dated copy of a listed id goes", () => {
  const ids = parseProviderModels("openai", {
    data: [
      { id: "gpt-7-nova" },
      { id: "gpt-7-nova-2027-01-05" },
      { id: "gpt-7-nova-pro" },
      { id: "gpt-7-nova-realtime" },
      { id: "gpt-image-3" },
      { id: "text-embedding-3-large" },
      { id: "gpt-4.1" },
      { id: "o5-mini" },
      { id: "gpt-7-nova" },
    ],
  }).map((m) => m.id);
  expect(ids).toEqual(["gpt-7-nova", "o5-mini"]);
});

test("Anthropic's and Gemini's lists give names and limits; Gemini's non-chat models and old lines go", () => {
  expect(
    parseProviderModels("anthropic", {
      data: [
        { id: "claude-zephyr-6", display_name: "Claude Zephyr 6", max_input_tokens: 500_000, max_tokens: 64_000 },
        { id: "claude-3-haiku-20240307" },
      ],
    }),
  ).toEqual([{ id: "claude-zephyr-6", label: "Claude Zephyr 6", contextWindow: 500_000, maxOutputTokens: 64_000 }]);
  expect(
    parseProviderModels("gemini", {
      models: [
        {
          name: "models/gemini-5-krypton",
          displayName: "Gemini 5 Krypton",
          inputTokenLimit: 1_048_576,
          outputTokenLimit: 65_536,
          supportedGenerationMethods: ["generateContent", "countTokens"],
        },
        { name: "models/gemini-embedding-2", supportedGenerationMethods: ["embedContent"] },
        { name: "models/gemini-5-xenon-tts", supportedGenerationMethods: ["generateContent"] },
        { name: "models/gemini-1.5-pro", supportedGenerationMethods: ["generateContent"] },
      ],
    }),
  ).toEqual([{ id: "gemini-5-krypton", label: "Gemini 5 Krypton", contextWindow: 1_048_576, maxOutputTokens: 65_536 }]);
});

test("a key's list is asked with that key, as its provider wants it sent", async () => {
  const asked: { url: string; headers: Record<string, string> }[] = [];
  const http = (async (url: string, init: RequestInit) => {
    asked.push({ url, headers: init.headers as Record<string, string> });
    return Response.json({ data: [{ id: "claude-zephyr-6" }] });
  }) as unknown as typeof fetch;
  expect(
    await listProviderModels("anthropic", { apiKey: "sk-ant-fake-key", workspaceId: "wrkspc_fake" }, http),
  ).toEqual([{ id: "claude-zephyr-6" }]);
  expect(asked[0]?.url).toStartWith("https://api.anthropic.com/v1/models");
  expect(asked[0]?.headers).toMatchObject({ "x-api-key": "sk-ant-fake-key", "anthropic-workspace-id": "wrkspc_fake" });
  const failing = (async () => new Response("no", { status: 401 })) as unknown as typeof fetch;
  await expect(listProviderModels("openai", { apiKey: "sk-fake-key" }, failing)).rejects.toThrow("401");
});

test("an estimated model costs its provider's dearest known rates, long-context ones included, and is never a known model", () => {
  const openai = Object.values(MODEL_CATALOG).filter((m) => m.provider === "openai");
  const top = Math.max(...openai.flatMap((m) => [m.prices.output, m.longContext?.prices.output ?? 0]));
  const info = estimatedModelInfo("openai", { id: "gpt-7-nova" });
  expect(info).toMatchObject({ provider: "openai", label: "gpt-7-nova", estimated: true, structuredOutput: false });
  expect(info.prices.output).toBe(top);
  expect(info.contextWindow).toBe(200_000);

  setEstimatedModels("org-estimated", { "gpt-7-nova": info, "gpt-6.2-sol": info });
  // Priced through `modelInfo`, but no catalog id is ever shadowed and no estimated one counts as known.
  expect(modelInfo("gpt-7-nova")?.estimated).toBe(true);
  expect(modelInfo("gpt-6.2-sol")?.estimated).toBeUndefined();
  expect(isKnownModel("gpt-7-nova")).toBe(false);
  setEstimatedModels("org-estimated", {});
});
