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

/** The bar's height under the top inset on `os`. */
export const barHeight = (os: OS): number => (os === "android" ? MATERIAL_BAR.height : IOS_BAR);
