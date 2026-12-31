/**
 * Where a page's own parts stand by the system's bar: where the page starts, the line of the small title it draws there,
 * and how much of its top the bar covers. Pure: `usePageBar` reads the measures.
 */

/** The bar's buttons are this tall, and a small title's line with them. */
const LINE = 44;
/** An iPhone Duo's bar (iOS 27): that line starts this far under the bar's own top, and the bar goes on for so much. */
const DUO = { over: 2, under: 12 } as const;

export interface PageBarLines {
  /** Where the page starts, its own large title first. */
  bar: number;
  /** How much of its top the bar covers with a title in it: what stays right under the bar starts after that. */
  covers: number;
  /** The small title's line. */
  row: { top: number; height: number };
  /** The clock is on that line too, past the buttons at its end. */
  clock: boolean;
}

/**
 * From what the stack says of its bar (`measured`: where it ends, 0 where no stack has one), the window's top inset and
 * how far the bar goes on under its buttons.
 *
 * An iPhone Duo's isn't the line right under the clock (ADR 0212). Closed or on its side it keeps its buttons at the
 * window's side, and a bar with no title of the system's is told to end where it starts: the page's large title has that
 * line, then the small one. Upright, the clock is on the bar's own line, and the top inset is as tall as the bar.
 */
export function pageBarLines(measured: number, top: number, under: number): PageBarLines {
  if (!measured) return { bar: top + LINE, covers: top + LINE, row: { top, height: LINE }, clock: false };
  if (measured < LINE) {
    const line = measured + DUO.over;
    return { bar: measured, covers: line + LINE + DUO.under, row: { top: line, height: LINE }, clock: false };
  }
  // No bar ends this soon under the inset: it is within it.
  if (measured - top < LINE / 2) {
    return { bar: measured, covers: measured, row: { top: measured - DUO.under - LINE, height: LINE }, clock: true };
  }
  return { bar: measured, covers: measured, row: { top, height: measured - top - under }, clock: false };
}
