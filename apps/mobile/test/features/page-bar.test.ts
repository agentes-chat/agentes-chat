import { describe, expect, test } from "bun:test";
import { pageBarLines } from "../../src/features/shared/page-bar";

/** What each screen tells of its bar: where it ends, the window's top inset, how far it goes on under its buttons. */
const SCREENS: Record<string, [measured: number, top: number, under: number]> = {
  "an iPhone": [116, 62, 10],
  "an iPhone before iOS 26": [91, 47, 0],
  "an Android phone": [88, 24, 0],
  "a preview, which has no bar": [0, 62, 10],
  "an iPhone Duo closed or on its side": [24, 0, 10],
  "an iPhone Duo upright": [82, 82, 10],
};
const middle = ({ row }: ReturnType<typeof pageBarLines>) => row.top + row.height / 2;

describe("a page's own small title in the bar", () => {
  for (const [screen, told] of Object.entries(SCREENS)) {
    test(`${screen}: whole, in what the bar covers`, () => {
      const { covers, row } = pageBarLines(...told);
      expect(row.top).toBeGreaterThanOrEqual(0);
      expect(row.height).toBeGreaterThanOrEqual(44);
      expect(row.top + row.height).toBeLessThanOrEqual(covers);
    });
  }

  test("under the clock, or on an iPhone Duo upright beside it, on the line of the bar's buttons", () => {
    expect(middle(pageBarLines(116, 62, 10))).toBe(62 + 22);
    // The buttons of that one stand from 26 to 70 in any way it is held.
    expect(middle(pageBarLines(82, 82, 10))).toBe(48);
    expect(middle(pageBarLines(24, 0, 10))).toBe(48);
    expect(pageBarLines(82, 82, 10).clock).toBe(true);
  });

  test("a page starts under the bar, and on its line where an iPhone Duo has nothing else there", () => {
    expect(pageBarLines(116, 62, 10).bar).toBe(116);
    const duo = pageBarLines(24, 0, 10);
    expect(duo.bar).toBeLessThan(duo.row.top);
  });
});
