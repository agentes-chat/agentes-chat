import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DOCK_FADE, dockFade, jumpRise } from "../../src/features/chat/dock-height";
import { BAR_FADE, barFade, barFadeStops } from "../../src/ui/bar-fade";
import { chatScreenSource } from "./chat-screen-source";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

test("the composer's box fades in in a short band at its top, solid under its first line", () => {
  const wall = src("features/chat/ChatWallpaper.tsx");
  expect(DOCK_FADE).toBe(16);
  // Over a background: clear to solid in the ground's first points from the box's top, never down a third of the box.
  expect(wall).toContain('const UNDER_ALPHA = ["rgba(0,0,0,0)", "rgba(0,0,0,1)"];');
  expect(wall).toContain("const UNDER_TO = vec(0, DOCK_FADE);");
  expect(wall).toContain("<LinearGradient start={UNDER_FROM} end={UNDER_TO} colors={UNDER_ALPHA} />");
  expect(wall).not.toContain("positions={[0, 0.3, 1]}");
});

test("the glass composer never paints over the conversation, including with a working line", () => {
  expect(dockFade({ lead: true, glass: true })).toBeNull();
  expect(dockFade({ lead: false, glass: true })).toBeNull();
});

test("solid fields keep their reach, and the working line stays clear", () => {
  expect(dockFade({ lead: true, glass: false })).toEqual({ top: -32, height: 48 });
  expect(dockFade({ lead: false, glass: false })).toEqual({ top: 0, height: 16 });
});

test("a pill over the field and the way back share a row: the circle never moves as the pill comes and goes", () => {
  // A finger's target on the iPhone and on Android (`TOUCH_OF`).
  for (const touch of [44, 48]) {
    const at = { touch, jump: 40, boxTop: 6, gap: 8 };
    // Its bottom edge over the field's top: the box's room under it, and with a pill the pill and its gap too.
    const alone = jumpRise({ ...at, pill: false }) + at.boxTop;
    const beside = jumpRise({ ...at, pill: true }) + at.boxTop + touch + at.gap;
    expect(beside).toBe(alone);
    // Its middle is the pill's.
    expect(beside + at.jump / 2).toBe(at.gap + touch / 2);
  }
});

test("what scrolls under the header is covered behind the whole of it and clear by the first row", () => {
  for (const bar of [32, 64, 103, 113, 116]) {
    const { band, hold } = barFade(bar);
    expect(hold * band).toBeCloseTo(bar);
    expect(band).toBe(bar + BAR_FADE);
    const { alphas, locations } = barFadeStops(hold);
    // Whole through the bar, nothing left at the end, and every step weaker than the one before it.
    expect(locations[1]).toBeCloseTo(hold);
    expect(alphas.slice(0, 2)).toEqual([1, 1]);
    expect(alphas.at(-1)).toBe(0);
    expect(locations.at(-1)).toBe(1);
    for (let i = 1; i < alphas.length; i++) {
      expect(alphas[i] as number).toBeLessThanOrEqual(alphas[i - 1] as number);
      expect(locations[i] as number).toBeGreaterThan(locations[i - 1] as number);
    }
  }
});

test("under a bar with a ground of its own only the way out is drawn", () => {
  const { band, hold } = barFade(0, 16);
  expect({ band, hold }).toEqual({ band: 16, hold: 0 });
  const { alphas, locations } = barFadeStops(hold);
  expect([alphas[0], alphas.at(-1)]).toEqual([1, 0]);
  expect([locations[0], locations.at(-1)]).toEqual([0, 1]);
});

test("the floating day stays above the ground under the header, which is blurred only over a background", () => {
  const chat = chatScreenSource();
  // Drawn by the list under its floating day, which stays sharp over it; by the screen while the list is away or its
  // skeleton stands over it.
  expect(chat).toMatch(/\{topEdge \?\? null\}\s*<DayPill /);
  expect(chat).toContain("const edgeInList = !loading && listUp && !skeleton;");
  expect(chat).toContain("topEdge={edgeInList && !hasPin ? topEdge : null}");
  expect(chat).toContain("<BarFade color={c.bg} bar={headerHeight} />");
  expect(chat.match(/<EdgeBlur edge="top"/g)).toHaveLength(1);
  expect(chat).toMatch(/isThread \? null : \(\s*<EdgeBlur edge="top" color=\{c\.bg\} hold=\{topHold\} wash=\{false\}/);
  // Only the wallpaper needs a separate blur at the bottom.
  expect(chat).toContain(
    '<EdgeBlur edge="bottom" color={c.bg} hold={0} wash={false} style={StyleSheet.absoluteFill} />',
  );
  const wall = src("features/chat/ChatWallpaper.tsx");
  expect(wall).toContain('const BAND_ALPHA = ["rgba(0,0,0,1)", "rgba(0,0,0,1)", "rgba(0,0,0,0)"];');
  expect(wall).toContain("positions={[0, from, 1]}");
});

test("the native Android stack reserves its header, only a pane draws a band over its messages", () => {
  const chat = chatScreenSource();
  expect(chat).toContain('const OPAQUE_BAR = Platform.OS === "android";');
  expect(src("features/chat/screen/ChatHeader.tsx")).toMatch(
    /<PushedHeader\s+title=\{pill \?\? title\}\s+plate=\{IOS\}\s+solid=\{!IOS\}/,
  );
  expect(chat).toContain("const headerHeight = peeking || (OPAQUE_BAR && pane === null) ? 0 : barHeight;");
  expect(chat).toMatch(
    /const barBand =\s*OPAQUE_BAR && pane !== null \? \(\s*<View pointerEvents="none" style=\{\[styles\.topFade, \{ height: headerHeight, backgroundColor: c\.bg \}\]\} \/>\s*\) : null;/,
  );
  // The bar is the page's own color, and the words fade into it; over a background the bar cuts the picture. iOS keeps
  // a background's band.
  expect(chat).toMatch(/OPAQUE_BAR \? \(\s*walled \? null : \(\s*<BarFade [^>]*ownGround \/>/);
  expect(chat).toContain("band={topBand}");
  // A pinned mission's card stands under the same band, the first thing in its box under the bar.
  expect(chat).toMatch(/paddingTop: headerHeight \}\}>\s*\{barBand\}/);
});
