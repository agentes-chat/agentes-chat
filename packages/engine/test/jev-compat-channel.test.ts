import { afterEach, describe, expect, test } from "bun:test";
import { callJev, jevChannelOf, jevCompat, jevVisionUsable, setJevCompat } from "../src";

/** A compatible provider answering one `noul` with 0.8, and recording what it was sent. */
function provider(body?: unknown, status = 200) {
  const sent: Record<string, unknown>[] = [];
  const fetch = (async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return Response.json(
      body ?? {
        model: "chat-model",
        choices: [{ message: { content: '{"needs_agent":0.8}' } }],
        usage: { prompt_tokens: 50, completion_tokens: 10 },
      },
      { status },
    );
  }) as unknown as typeof globalThis.fetch;
  return { fetch, sent };
}

const question = {
  type: "noul" as const,
  instructions: "Should any agent reply?",
  criteria: { true: "It is for an agent.", false: "It is not." },
};

const call = (fetch: typeof globalThis.fetch) => ({
  fetch,
  timeoutMs: 4000,
  body: { model: "jev-latest", state: { message: "oi" }, questions: { needs_agent: question } },
});

afterEach(() => setJevCompat(null));

describe("the compatible channel in systemOne", () => {
  test("with no channel set, nothing changes: the key still picks TypeSafe or OpenRouter", () => {
    expect(jevCompat()).toBeNull();
    expect(jevChannelOf("sk-or-v1-abc")).toBe("openrouter");
    expect(jevChannelOf("ts-abc")).toBe("typesafe");
    // Without a channel every Jev endpoint answers images.
    expect(jevVisionUsable()).toBe(true);
  });

  test("a call goes to the compatible provider and comes back in TypeSafe's shape", async () => {
    const { fetch, sent } = provider();
    setJevCompat({
      baseURL: "https://provider.test/v1",
      model: "chat-model",
      visionModel: null,
      fetch,
      price: { inputNanoUsd: 100, outputNanoUsd: 400 },
      calibration: null,
    });
    const body = await callJev<{ answers: Record<string, { noul: number }>; usage: { input_tokens: number } }>(
      "key-123",
      call(fetch),
    );
    expect(body.answers.needs_agent?.noul).toBe(0.8);
    expect(body.usage.input_tokens).toBe(50);
    expect(sent.length).toBe(1);
    expect(jevChannelOf("ts-abc")).toBe("openai-compatible");
  });

  test("a failure names the compatible provider, not TypeSafe", async () => {
    const { fetch } = provider({ error: { message: "nope" } }, 503);
    setJevCompat({
      baseURL: "https://provider.test/v1",
      model: "chat-model",
      visionModel: null,
      fetch,
      calibration: null,
    });
    await expect(callJev("key-123", call(fetch))).rejects.toThrow("The compatible provider answered 503");
  });

  test("setting the channel back to null restores the original path", async () => {
    const { fetch } = provider();
    setJevCompat({
      baseURL: "https://provider.test/v1",
      model: "chat-model",
      visionModel: null,
      fetch,
      calibration: null,
    });
    expect(jevCompat()).not.toBeNull();
    setJevCompat(null);
    expect(jevCompat()).toBeNull();
    expect(jevChannelOf("ts-abc")).toBe("typesafe");
  });

  test("a calibrated request is refused on the channel until its calibration is fitted", async () => {
    const { fetch, sent } = provider();
    const config = {
      baseURL: "https://provider.test/v1",
      model: "chat-model",
      visionModel: null,
      fetch,
      calibration: null,
    };
    setJevCompat(config);
    await expect(callJev("key-123", { ...call(fetch), calibrated: true })).rejects.toThrow("JEV_COMPAT_CALIBRATION");
    expect(sent.length).toBe(0);

    setJevCompat({ ...config, calibration: { a: 1, b: 0 } });
    const body = await callJev<{ answers: Record<string, { noul: number }> }>("key-123", {
      ...call(fetch),
      calibrated: true,
    });
    expect(body.answers.needs_agent?.noul).toBeCloseTo(0.8, 6);
  });

  test("without a vision model the channel answers no image", () => {
    setJevCompat({ baseURL: "https://provider.test/v1", model: "chat-model", visionModel: null, calibration: null });
    expect(jevVisionUsable()).toBe(false);
    setJevCompat({
      baseURL: "https://provider.test/v1",
      model: "chat-model",
      visionModel: "vision-model",
      calibration: null,
    });
    expect(jevVisionUsable()).toBe(true);
  });
});
