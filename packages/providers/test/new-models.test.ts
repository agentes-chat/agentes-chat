import { expect, test } from "bun:test";
import { learnedModels } from "../src";
import { readModelLimits } from "../src/model-limits";

test("a list's row says whether its model reads pictures and which levels it takes, where it says so", () => {
  // Venice's shape (probed 2026-12-21), with made-up values.
  expect(
    readModelLimits({
      id: "example-vision",
      model_spec: {
        availableContextTokens: 256_000,
        maxCompletionTokens: 32_000,
        capabilities: { supportsVision: true, supportsReasoning: true, reasoningEffortOptions: ["low", "high"] },
      },
    }),
  ).toEqual({ contextWindow: 256_000, maxOutputTokens: 32_000, efforts: ["low", "high"], images: true });
  expect(
    readModelLimits({
      id: "example-text",
      model_spec: { capabilities: { supportsVision: false, supportsReasoning: true, supportsReasoningEffort: false } },
    }),
  ).toEqual({ efforts: [], images: false });
  // OpenRouter's shape.
  expect(
    readModelLimits({
      id: "maker/example",
      architecture: { input_modalities: ["text", "image"] },
      reasoning: { supported_efforts: ["max", "high", "minimal"] },
    }),
  ).toEqual({ efforts: ["high", "max"], images: true });
  expect(readModelLimits({ id: "plain" })).toEqual({});
});

const DAY = 86_400;
const NOW = 1_900_000_000;

const listed = (id: string, created: number) => ({
  id,
  name: `Maker: ${id.split("/")[1]}`,
  created,
  context_length: 500_000,
  architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
  endpoints: ["/api/v1/chat/completions"],
  supported_parameters: ["tools", "structured_outputs"],
  reasoning: { supported_efforts: ["high", "medium", "low", "none"] },
  top_provider: { max_completion_tokens: 64_000 },
  pricing: { prompt: "0.000002", completion: "0.00001" },
});

test("the platform learns a new model its own key lists, by the key's id and name, priced from OpenRouter's list", () => {
  const body = {
    data: [
      listed("anthropic/claude-opus-5.5", NOW - 90 * DAY),
      listed("anthropic/claude-example-9.1", NOW - DAY),
      // OpenRouter lists it, the platform's key doesn't: not learned.
      listed("anthropic/claude-example-9.2", NOW - DAY),
      // No platform key of its provider: not learned.
      listed("z-ai/glm-example-9", NOW - DAY),
    ],
  };
  const learned = learnedModels(
    body,
    { anthropic: [{ id: "claude-example-9-1", label: "Claude Example 9.1" }, { id: "claude-opus-5-5" }] },
    NOW * 1000,
  );
  expect(Object.keys(learned)).toEqual(["claude-example-9-1"]);
  expect(learned["claude-example-9-1"]).toMatchObject({
    provider: "anthropic",
    label: "Claude Example 9.1",
    prices: { input: 2000, output: 10_000 },
    contextWindow: 500_000,
    maxOutputTokens: 64_000,
    efforts: ["low", "medium", "high"],
    images: true,
  });
  expect(learned["claude-example-9-1"]?.tier).toBeUndefined();
});
