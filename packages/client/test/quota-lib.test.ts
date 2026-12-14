import { expect, test } from "bun:test";
import { en } from "@agenteschat/i18n";
import i18next from "i18next";
import type { QuotaMeter } from "../src/api/types";
import { createHttpApi } from "../src/index";
import { quotaLimited, quotaMeterText, quotaResetText, quotaSourceTitle } from "../src/lib/quota";

/** "Usage limits" words on web and phone (ADR 0281 and 0251 addenda of 2026-12-14). */

const i18n = i18next.createInstance();
void i18n.init({
  lng: "en",
  resources: { en: { translation: en } },
  initAsync: false,
  interpolation: { escapeValue: false },
});
const t = i18n.t;
const NOW = Date.parse("2026-12-14T10:00:00.000Z");

const meter = (over: Partial<QuotaMeter> = {}): QuotaMeter => ({
  what: "requests",
  window: "day",
  used: 4_210,
  limit: 5_000,
  limited: false,
  resetsAt: null,
  ...over,
});

test("a meter says its name, its amount and when it resets", () => {
  const soon = new Date(NOW + 23_400).toISOString();
  expect(quotaMeterText(t, "en", meter({ resetsAt: soon }), NOW)).toEqual({
    name: "Requests per day",
    amount: "4,210 of 5,000",
    resets: "Resets in 24 seconds",
  });
  expect(quotaMeterText(t, "en", meter({ what: "posts", window: "minute", used: 1, limit: 30 }), NOW).name).toBe(
    "Messages per minute",
  );
  expect(quotaResetText(t, "en", new Date(NOW + 500).toISOString(), NOW)).toBe("Resets in 1 second");
  expect(quotaResetText(t, "en", new Date(NOW + 3 * 3600_000).toISOString(), NOW)).toMatch(/^Resets at \d/);
  expect(quotaResetText(t, "en", null, NOW)).toBe("Nothing used in this window");
});

test("sources are named by what they are; any spent limit marks the caller limited", () => {
  expect(quotaSourceTitle(t, { kind: "agent", id: null, name: null, meters: [] })).toBe("Its own token and messages");
  expect(quotaSourceTitle(t, { kind: "connection", id: "g1", name: "ChatGPT", meters: [] })).toBe(
    "Connected as it: ChatGPT",
  );
  expect(quotaSourceTitle(t, { kind: "app", id: "a1", name: null, meters: [] })).toBeNull();
  const ok = { kind: "app" as const, id: "a1", name: null, meters: [meter()] };
  expect(quotaLimited([ok])).toBe(false);
  expect(quotaLimited([ok, { ...ok, meters: [meter({ limited: true })] }])).toBe(true);
});

test("the API reads and resets an agent's and an app's quota at their routes", async () => {
  const calls: { url: string; method: string }[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    calls.push({ url, method: String(init.method) });
    return new Response(JSON.stringify(url.includes("external") ? { sources: [] } : { meters: [] }), { status: 200 });
  };
  const api = createHttpApi({ fetch });
  await api.externalAgents.quota("o1", "a1");
  await api.externalAgents.resetQuota("o1", "a1");
  await api.integrationApps.quota("o1", "p1");
  await api.integrationApps.resetQuota("o1", "p1");
  expect(calls.map((c) => `${c.method} ${new URL(c.url, "https://x.example").pathname}`)).toEqual([
    "GET /api/app/organizations/o1/external-agents/a1/quota",
    "POST /api/app/organizations/o1/external-agents/a1/quota/reset",
    "GET /api/app/organizations/o1/integration-apps/p1/quota",
    "POST /api/app/organizations/o1/integration-apps/p1/quota/reset",
  ]);
});
