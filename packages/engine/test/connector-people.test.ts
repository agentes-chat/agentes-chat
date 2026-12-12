import { expect, test } from "bun:test";
import { CONNECTOR_CATALOG, connectionKeepsPeople, keepsPeople, MCP_PRESETS } from "../src";

// Which apps keep other people's records (ADR 0294): runs outside text started read those only with a person's yes.
// A new connector changes one of these lists, so whoever adds it decides, here, which side it is on.

test("the catalog's and the presets' apps that keep other people's records", () => {
  expect(
    Object.values(CONNECTOR_CATALOG)
      .filter(keepsPeople)
      .map((d) => d.id),
  ).toEqual(["sentry", "meta-ads", "telegram"]);
  expect(MCP_PRESETS.filter(keepsPeople).map((p) => p.id)).toEqual([
    "sentry",
    "google-sheets",
    "atlassian",
    "google-calendar",
    "slack",
    "microsoft-teams",
    "stripe",
    "cloudflare-observability",
    "supabase",
    "supabase-readonly",
    "intercom",
    "intercom-eu",
    "zendesk",
    "paypal",
    "square",
    "webflow",
    "zapier",
    "tiktok-ads",
    "neon",
    "prisma",
    "planetscale",
    "datadog",
    "datadog-us3",
    "datadog-us5",
    "datadog-eu",
    "datadog-ap1",
    "datadog-ap2",
    "grafana",
    "jam",
    "resend",
    "airtable",
    "granola",
    "fireflies",
    "mercadopago",
    "revenuecat",
    "superwall",
    "paddle",
    "abacatepay",
    "hubspot",
    "salesforce",
    "attio",
    "close",
    "calendly",
    "posthog",
    "mixpanel",
    "amplitude",
    "himetrica",
    "meta-ads",
    "klaviyo",
    "millionsend",
    "wix",
    "sanity",
    "contentful",
    "jotform",
    "tally",
    "instagram",
    "whatsapp",
  ]);
});

test("a server by address nobody described keeps them; a preset's address says what its preset does", () => {
  expect(connectionKeepsPeople({ connector: "custom:x", serverUrl: "https://mcp.example.com/mcp" })).toBe(true);
  expect(connectionKeepsPeople({ connector: "custom:x", serverUrl: "https://mcp.linear.app/mcp" })).toBe(false);
  expect(connectionKeepsPeople({ connector: "github", serverUrl: "https://api.githubcopilot.com/mcp/" })).toBe(false);
});
