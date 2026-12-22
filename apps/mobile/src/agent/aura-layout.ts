import { workAuraWidth } from "@agenteschat/ui/agent/aura";
import type { GroupBlock } from "@agenteschat/ui/agent/group";

/** Where a face's aura stands: a canvas centred on the face, for a tile of `side` in its frame of `size`. */
export function auraLayout(size: number, side: number) {
  const width = workAuraWidth(side);
  // A point past the line on each side for its smoothed edge.
  const box = Math.ceil(side + width * 2) + 2;
  const at = (size - box) / 2;
  return { width, box, left: at, top: at };
}

/**
 * The aura of one block of a group's picture (`groupBlocks`): the line right outside it, its corners with it, and never
 * wider than the air to the next block, so it reads round the one at work alone.
 */
export function blockAura(block: GroupBlock, air: number) {
  const width = Math.min(workAuraWidth(Math.min(block.width, block.height)), air);
  const grown = (by: number) => ({
    x: block.left - by,
    y: block.top - by,
    width: block.width + by * 2,
    height: block.height + by * 2,
    corners: block.corners.map((r) => r + by) as GroupBlock["corners"],
  });
  return { width, inner: grown(0), outer: grown(width) };
}
