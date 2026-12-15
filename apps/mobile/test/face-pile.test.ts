import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(import.meta.dir, "../src");
const read = (path: string) => readFileSync(join(SRC, path), "utf8");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [relative(SRC, path)] : [];
  });
}

/**
 * Overlaps that are not a group of faces, or whose faces carry a state ring of their own: the working line's and the
 * returns' plated tokens, tool logos, the plans on the AI scene, and who is in a live file (an editing ring each).
 */
const NOT_A_PILE = [
  "features/chat/Returns.tsx",
  "features/chat/LiveRows.tsx",
  "features/chat/ToolCalls.tsx",
  "features/ai/ConnectScene.tsx",
  "features/live-files/shared/HereFaces.tsx",
  "features/live-files/talk/TalkLine.tsx",
];

test("every row of faces overlaps through the kit's FacePile, never a negative margin of its own", () => {
  const own = sources(SRC).filter(
    (path) =>
      path !== "ui/FacePile.tsx" &&
      !NOT_A_PILE.includes(path) &&
      /^\s*(over|overlap|faceOver|faceRing)\s*:\s*\{[^}]*margin(Left)?:\s*-/m.test(read(path)),
  );
  expect(own).toEqual([]);
});

test("the call's faces, the recap's, the inbox's and the thread links' go through it", () => {
  for (const path of [
    "features/calls/entry.tsx",
    "features/calls/RecapCard.tsx",
    "features/activity/ActivityScreen.tsx",
    "features/chat/cards.tsx",
    "features/chat/AgentReceipts.tsx",
    "features/team/TeamScreen.tsx",
  ])
    expect(read(path)).toContain("<FacePile");
});

test("the pile: 6 over at 22 and up, 4 at 20 and under, each face ringed in what is under it", () => {
  const pile = read("ui/FacePile.tsx");
  expect(pile).toContain("const facePileOverlap = (size: number) => (size <= 20 ? 4 : 6);");
  expect(pile).toContain("borderColor: ground");
  expect(pile).toContain("marginLeft: -(over + ring)");
});
