import { expect, test } from "bun:test";
import { workAuraWidth } from "@agenteschat/ui/agent/aura";
import { groupAir, groupBlocks } from "@agenteschat/ui/agent/group";
import { auraLayout, blockAura } from "../src/agent/aura-layout";

test("a custom aura on a framed face stays centred", () => {
  const aura = auraLayout(40, 36);
  expect(aura.width).toBe(workAuraWidth(36));
  expect(aura.left + aura.box / 2).toBe(20);
  expect(aura.top + aura.box / 2).toBe(20);
});

test("a group's agent at work wears its aura round its own block, never over its neighbour", () => {
  for (const [side, px] of [
    [30, 3],
    [32, 2.625],
    [50, 3],
    [88, 3],
  ] as const) {
    const air = groupAir(side, px);
    for (const n of [1, 2, 3, 4]) {
      const blocks = groupBlocks(n, side, px);
      for (const [i, block] of blocks.entries()) {
        const { width, inner, outer } = blockAura(block, air);
        // It starts on the block's edge, corners and all, and grows by its line on every side.
        expect(inner).toEqual({
          x: block.left,
          y: block.top,
          width: block.width,
          height: block.height,
          corners: block.corners,
        });
        expect(outer.width - inner.width).toBeCloseTo(width * 2);
        for (const c of [0, 1, 2, 3] as const) expect(outer.corners[c]).toBeCloseTo((block.corners[c] ?? 0) + width);
        expect(width).toBeGreaterThan(0);
        for (const [j, other] of blocks.entries()) {
          if (i === j) continue;
          const over =
            Math.min(outer.x + outer.width, other.left + other.width) - Math.max(outer.x, other.left) > 1e-6 &&
            Math.min(outer.y + outer.height, other.top + other.height) - Math.max(outer.y, other.top) > 1e-6;
          expect(over).toBe(false);
        }
      }
    }
  }
});
