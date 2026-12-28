import { describe, expect, test } from "bun:test";
import { listRowAccessories } from "../src/ui/list-row";
import { shiftOf } from "../src/ui/reorder";

describe("lists on each system", () => {
  test("a chevron is the iPhone's alone, and a hairline parts its rows only at the largest text", () => {
    const link = { fullWidth: false, chevron: true, divider: true };
    expect(listRowAccessories("ios", link)).toEqual({ showChevron: true, showDivider: false });
    expect(listRowAccessories("ios", { ...link, fullWidth: true })).toEqual({ showChevron: true, showDivider: true });
    for (const fullWidth of [false, true])
      expect(listRowAccessories("android", { ...link, fullWidth })).toEqual({ showChevron: false, showDivider: false });
  });

  test("while a row is dragged, the ones it passed step into its place, each place taken once", () => {
    const slots = (count: number, from: number, to: number) =>
      Array.from({ length: count }, (_, i) => (i === from ? to : i + shiftOf(i, from, to, 1)));
    expect(slots(4, -1, -1)).toEqual([0, 1, 2, 3]);
    expect(slots(4, 1, 1)).toEqual([0, 1, 2, 3]);
    expect(slots(4, 0, 2)).toEqual([2, 0, 1, 3]);
    expect(slots(4, 3, 1)).toEqual([0, 2, 3, 1]);
  });
});
