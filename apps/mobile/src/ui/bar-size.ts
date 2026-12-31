import type { OS } from "./type-scale";

/** The navigation bar in numbers: pure, so what stands in it, under it, and the tests share them. */

/**
 * Material 3's small app bar: 64 tall; its icon buttons, 48 wide side by side (`button`: the finger's target `IconButton`
 * lays them out in there, `TOUCH_OF.android`, kept as a number so this module stays pure, and a test holds the two
 * together), 4 from the bar's edges (`edge`), and 4 of room around its title (`titleGap`).
 */
export const MATERIAL_BAR = { height: 64, edge: 4, titleGap: 4, button: 48 } as const;
/** The iPhone's, under the status bar: a conversation's 44-point pill with 4 points over and under it. */
const IOS_BAR = 52;

/**
 * An iPhone Duo's ends here however it is held (ADR 0212), and the top inset doesn't say it: closed or on its side there
 * is none, its clock being at the window's side, and upright the clock is on the bar's own line.
 */
const DUO_BAR = 82;

/** Where the bar ends on `os` under a top inset this tall, for what stands over the whole app, with no stack to ask. */
export function barEnd(os: OS, inset: number): number {
  if (os === "android") return inset + MATERIAL_BAR.height;
  return inset === 0 || inset >= DUO_BAR ? DUO_BAR : inset + IOS_BAR;
}
