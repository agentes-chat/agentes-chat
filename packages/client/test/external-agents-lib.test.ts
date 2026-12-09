import { describe, expect, test } from "bun:test";
import { en } from "@agenteschat/i18n";
import i18next from "i18next";
import type { ExternalAgent } from "../src/api/types";
import { createHttpApi } from "../src/index";
import { externalAgentActions, testWakeLine, webhookAuthOf } from "../src/lib/external-agents";

/** External agents' rows and test wakes on web and phone (ADR 0281 §5). */

const i18n = i18next.createInstance();
void i18n.init({
  lng: "en",
  resources: { en: { translation: en } },
  initAsync: false,
  interpolation: { escapeValue: false },
});
const t = i18n.t;

const agent = (over: Partial<ExternalAgent> = {}): ExternalAgent => ({
  agent: { id: "a1", name: "Grok", handle: "grok" },
  tokenHint: "abcd",
  tokenCreatedAt: null,
  connections: [],
  subscriptions: [],
  webhook: null,
  lastSeenAt: null,
  lastWakeAt: null,
  createdAt: "2026-12-08T00:00:00.000Z",
  ...over,
});
const hook = { url: "https://bot.example.com/r", keyHint: "1234", lastAt: null, lastError: null };

describe("a row's actions", () => {
  test("a test wake only with somewhere to send it; a new signing secret only for a signed webhook", () => {
    expect(externalAgentActions(agent())).toEqual(["webhook", "newToken", "revoke"]);
    expect(externalAgentActions(agent({ webhook: hook, tokenHint: null }))).toEqual([
      "webhook",
      "testWake",
      "newToken",
    ]);
    expect(externalAgentActions(agent({ webhook: { ...hook, auth: "hmac" } }))).toContain("rotateSecret");
    // An older server says nothing of the mode: bearer.
    expect(webhookAuthOf(agent({ webhook: hook }))).toBe("bearer");
  });
});

describe("a test wake's lines", () => {
  test("its status when delivered, its category when not, never more", () => {
    expect(testWakeLine(t, { via: "webhook", host: "bot.example.com", status: 204, error: null })).toBe(
      "Webhook to bot.example.com: Delivered (204)",
    );
    expect(testWakeLine(t, { via: "webhook", host: "bot.example.com", status: 404, error: "http_404" })).toBe(
      "Webhook to bot.example.com: Failed: http_404",
    );
    expect(testWakeLine(t, { via: "event", host: "hooks.example.com", status: 503, error: "http_5xx" })).toBe(
      "MCP events to hooks.example.com: Failed: http_5xx 503",
    );
    expect(testWakeLine(t, { via: "event", host: "hooks.example.com", status: null, error: "timeout" })).toBe(
      "MCP events to hooks.example.com: Failed: timeout",
    );
  });
});

describe("the routes", () => {
  test("a test wake and a new signing secret are POSTs to their own routes", async () => {
    const calls: { url: string; method: string }[] = [];
    const fetch = async (url: string, init: RequestInit) => {
      calls.push({ url, method: String(init.method) });
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    };
    const api = createHttpApi({ fetch });
    await api.externalAgents.testWake("o1", "a1");
    await api.externalAgents.rotateWebhookSecret("o1", "a1");
    expect(calls.map((c) => [c.method, new URL(c.url, "https://x.example").pathname])).toEqual([
      ["POST", "/api/app/organizations/o1/external-agents/a1/test-wake"],
      ["POST", "/api/app/organizations/o1/external-agents/a1/webhook/secret"],
    ]);
  });
});
