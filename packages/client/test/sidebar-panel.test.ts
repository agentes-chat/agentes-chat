import { describe, expect, test } from "bun:test";
import {
  blocksOf,
  moveBlock,
  SIDEBAR_BLOCKS,
  SIDEBAR_TOOLS_MODES,
  SIDEBAR_VIEW_DEFAULT,
  toolsModeOf,
} from "../src/lib/sidebar-view";

// One sidebar panel (ADR 0310): how the tools show and the order of a team's blocks, each person's own.
describe("the tools' mode", () => {
  test("defaults to a row each, also for a view saved before it or an unknown word", () => {
    expect(toolsModeOf(SIDEBAR_VIEW_DEFAULT)).toBe("list");
    expect(toolsModeOf({})).toBe("list");
    expect(toolsModeOf({ toolsMode: "grid" as never })).toBe("list");
    expect(SIDEBAR_TOOLS_MODES[0]).toBe("list");
  });
  test("keeps a saved choice", () => {
    expect(toolsModeOf({ toolsMode: "compact" })).toBe("compact");
    expect(toolsModeOf({ toolsMode: "section" })).toBe("section");
  });
});

describe("the blocks' order", () => {
  test("defaults to the tools on top, then Favoritos, Canais, Alertas, Mensagens diretas and Outros canais", () => {
    expect(blocksOf(SIDEBAR_VIEW_DEFAULT)).toEqual(["tools", "favorites", "channels", "alerts", "dms", "others"]);
    expect(blocksOf({})).toEqual([...SIDEBAR_BLOCKS]);
    expect(blocksOf({ blocks: null })).toEqual([...SIDEBAR_BLOCKS]);
  });
  test("keeps a saved order, each block once, a missing one right after the block it follows by default", () => {
    expect(blocksOf({ blocks: ["dms", "tools", "dms", "nope" as never, "channels"] })).toEqual([
      "dms",
      "others",
      "tools",
      "favorites",
      "channels",
      "alerts",
    ]);
    const reversed = [...SIDEBAR_BLOCKS].reverse();
    expect(blocksOf({ blocks: reversed })).toEqual(reversed);
  });
  test("moves a block one step, and saves the default order as null", () => {
    expect(moveBlock({}, "tools", 1)).toEqual(["favorites", "tools", "channels", "alerts", "dms", "others"]);
    expect(moveBlock({}, "tools", -1)).toBeNull();
    expect(
      moveBlock({ blocks: ["favorites", "tools", "channels", "alerts", "dms", "others"] }, "tools", -1),
    ).toBeNull();
    expect(moveBlock({}, "others", -1)).toEqual(["tools", "favorites", "channels", "alerts", "others", "dms"]);
  });
});
