import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { MAP_FILE, settingsMap, settingsMapJson } from "../../../scripts/settings-map";

describe("the settings map agents answer from (product_help)", () => {
  const { entries, unread } = settingsMap();

  test("every settings row's words are read from its source", () => {
    // A row titled by a variable or a prop the map can't follow: title it with t("…"), or list it in DATA_ROWS.
    expect(unread).toEqual([]);
  });

  test("is current: run `bun run settings:map` after changing a settings screen", () => {
    expect(readFileSync(MAP_FILE, "utf8")).toBe(settingsMapJson(entries));
  });

  test("holds every settings section, and a control's path, choices and help line", () => {
    const screens = new Set(entries.map((e) => e.screen));
    for (const s of ["account", "appearance", "notifications", "general", "connectors", "usage", "agent:settings"])
      expect(screens).toContain(s);
    expect(entries).toContainEqual({
      screen: "appearance",
      path: ["settings.section.appearance"],
      page: "appearance",
      card: "settings.account.chat.sidebar",
      title: "settings.account.chat.agents",
      hint: "settings.account.chat.agentsHelp",
      choices: ["settings.account.chat.agents_dms", "settings.account.chat.agents_sections"],
    });
    const notifications = entries.find((e) => e.screen === "notifications");
    expect(notifications?.path).toEqual(["settings.section.account", "settings.section.notifications"]);
    expect(entries.find((e) => e.screen === "general")?.may).toEqual(["configure"]);
    expect(entries.find((e) => e.screen === "voice")?.edition).toBe("selfhost");
  });

  test("a row's card is the heading it sits under: a card's own head, never a section closed before it", () => {
    const costly = entries.find((e) => e.screen === "agent:settings" && e.title === "brakes.costly");
    expect(costly?.card).toBe("brakes.title");
  });

  test("a templated title is one row per value its variable takes, never every key under its prefix", () => {
    const usage = entries.filter((e) => e.screen === "usage" && e.title?.startsWith("aiHub.detail."));
    expect(usage.map((e) => e.title)).toEqual([
      "aiHub.detail.agents",
      "aiHub.detail.usage",
      "aiHub.detail.manage",
      "aiHub.detail.use",
      "aiHub.detail.reply",
    ]);
    // A list only the server knows reads its own family of keys: one with words after the variable.
    expect(entries.some((e) => e.title?.startsWith("noticePrefs.category.") && e.title.endsWith(".title"))).toBe(true);
  });
});
