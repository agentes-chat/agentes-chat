import { describe, expect, test } from "bun:test";
import { BAR_TABS, type BarTab } from "../src/features/tabs/bar";
import { TOUR } from "../src/lib/perf-tour";

describe("the measuring walk (`-perfTour <conversation id>`)", () => {
  test("the conversation twice, each place at the tabs' foot, then the conversation once more", () => {
    expect(TOUR.map((step) => step.name)).toEqual([
      "openChat1",
      "back1",
      "openChat2",
      "back2",
      "tab.agents",
      "tab.activity",
      "tab.drive",
      "tab.chats",
      "tab.agents2",
      "tab.chats2",
      "openChat3",
      "back3",
    ]);
  });

  test("every place of the bar is timed, and each conversation starts from Conversas", () => {
    const places = TOUR.flatMap((step) => (step.go === "tab" ? [step.place] : []));
    expect(new Set(places)).toEqual(new Set(BAR_TABS));
    let at: BarTab = "chats";
    for (const step of TOUR) {
      if (step.go === "tab") at = step.place;
      if (step.go === "chat") expect({ step: step.name, from: at }).toEqual({ step: step.name, from: "chats" });
    }
  });
});
