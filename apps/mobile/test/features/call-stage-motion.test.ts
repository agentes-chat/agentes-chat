import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ripplesMove } from "@agenteschat/ui/sky/ripples";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

test("a call tile's sky moves only while its agent speaks or thinks, as on the web", () => {
  expect(ripplesMove("speaking")).toBe(true);
  expect(ripplesMove("thinking")).toBe(true);
  expect(ripplesMove("listening")).toBe(false);
  expect(ripplesMove("quiet")).toBe(false);
  expect(src("sky/Sky.tsx")).toContain("animated={ripplesMove(mode)}");
});

test("a menu or list over the call holds the stage's faces and skies still while it is up", () => {
  const screen = src("features/calls/CallScreen.tsx");
  expect(screen).toContain("const sheetUp = usePickerShown();");
  expect(screen).toContain("<LivePause paused={sheetUp}>");
  // The pause wraps the stage, the tiles included.
  expect(screen).toMatch(/<LivePause paused=\{sheetUp\}>\s*<Stage /);
  expect(src("features/shared/PickerSheet.tsx")).toContain("export const usePickerShown");
});
