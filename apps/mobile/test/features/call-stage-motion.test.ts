import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ripplesMove } from "@agenteschat/ui/sky/ripples";
import { onSheetUp, setSheetUp, sheetUpNow } from "../../src/features/shared/sheet-up";

test("a call tile's sky moves only while its agent speaks or thinks, as on the web", () => {
  expect(ripplesMove("speaking")).toBe(true);
  expect(ripplesMove("thinking")).toBe(true);
  expect(ripplesMove("listening")).toBe(false);
  expect(ripplesMove("quiet")).toBe(false);
});

test("a sheet coming up or going tells what moves under it, once per change", () => {
  const seen: boolean[] = [];
  const stop = onSheetUp(() => seen.push(sheetUpNow()));
  setSheetUp(true);
  setSheetUp(true);
  setSheetUp(false);
  stop();
  setSheetUp(true);
  expect(seen).toEqual([true, false]);
  setSheetUp(false);
});

test("the captions' box has its whole room from the first line, the newest at its foot: the stage never moves as it fills", () => {
  const screen = readFileSync(join(import.meta.dir, "../../src/features/calls/CallScreen.tsx"), "utf8");
  const style = (name: string) => new RegExp(`\\b${name}: \\{([^}]*)\\}`).exec(screen)?.[1];
  expect(style("captions")).toMatch(/ height: /);
  expect(style("captions")).not.toContain("maxHeight");
  expect(style("captionsInner")).toMatch(/flexGrow: 1, justifyContent: "flex-end"/);
});
