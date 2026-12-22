/**
 * The two drawings of ours in the iPhone's toolbar (`SectionBar`), as SVG documents on the icons' 24-point grid, with
 * their stroke and round ends. Pure: `rasterize` turns them into the images the system's bar takes.
 */
const STROKE = 2;
const svg = (shapes: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">${shapes}</svg>`;
const line = (d: string, color: string) =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="${STROKE}" stroke-linecap="round"/>`;

/**
 * The menu: two lines, the second shorter. With something waiting on you the first gives its end to a dot, in place of
 * the badge the system's bottom toolbar has none of. One color, which the bar tints.
 */
export function menuGlyph(waiting: boolean): string {
  const second = line("M4 15.5H13.5", "#000000");
  return svg(
    waiting
      ? `${line("M4 8.5H13.5", "#000000")}<circle cx="19" cy="8.5" r="2.5" fill="#000000"/>${second}`
      : `${line("M4 8.5H20", "#000000")}${second}`,
  );
}

/** "New" on its own button, in the color that reads on it. */
export const plusGlyph = (color: string): string => svg(line("M12 4.5V19.5M4.5 12H19.5", color));
