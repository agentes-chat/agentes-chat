import { expect, test } from "bun:test";
import { type CityLight, cityPicture, cityRoom, FACE, MARGIN } from "../src/home-team/city";

/**
 * The city on a phone's Home Screen (ADR 0307, addendum of 2026-12-30), at the sizes phones and tablets give a widget:
 * from one row of an Android's grid to a tablet's, with bare heads and with the tallest hat there is.
 */

const SIZES = [
  [148, 148],
  [158, 158],
  [170, 170],
  [180, 96],
  [180, 200],
  [280, 180],
  [305, 141],
  [321, 148],
  [338, 158],
  [364, 170],
  [392, 96],
  [392, 200],
  [392, 300],
  [420, 140],
  [720, 340],
] as const;
const LIGHTS: CityLight[] = ["dawn", "day", "dusk", "night"];

/** Every size with nobody up, one, three or as many as there may be, in as many lines as it has. */
function* cities(light: CityLight, counts = [0, 1, 3, 7], hats = [0, 8]) {
  for (const [width, height] of SIZES)
    for (const count of counts)
      for (const hat of hats) {
        const team = Array.from({ length: count }, (_, i) => ({ id: `${i}`, color: "violet" as const, hat }));
        const { roofs, lines: most } = cityRoom(width, height, team);
        const up = team.slice(0, roofs);
        for (const lines of [1, 2] as const) {
          if (lines > most) continue;
          const city = cityPicture({ width, height, light, up, lines });
          // Where the phones write: 17 points at 15 from the top, then lines of 13.
          const words = { right: MARGIN + city.room, bottom: lines === 2 ? 73 : 55 };
          yield { city, hat, up, words, name: `${width}x${height}, ${count} up, hat ${hat}, ${lines} lines, ${light}` };
        }
      }
}

test("an agent is whole, hat included, and never behind the words", () => {
  const wrong: string[] = [];
  for (const { city, hat, up, words, name } of cities("night")) {
    const { cell, cols, faces } = city;
    if (faces.length !== up.length) wrong.push(`${name}: ${faces.length} of ${up.length} drawn`);
    for (const { x, y } of faces) {
      if (x < 0 || x + FACE > cols || y - hat < 0) wrong.push(`${name}: cut by the edge`);
      if (x * cell < words.right && (y - hat) * cell < words.bottom) wrong.push(`${name}: behind the words`);
    }
  }
  expect(wrong).toEqual([]);
});

test("a widget of two rows or more shows who works", () => {
  for (const [width, height] of SIZES) {
    if (height < 140) continue;
    const up = [0, 1, 2].map((i) => ({ id: `${i}`, color: "violet" as const, hat: 3 }));
    expect([width, height, cityRoom(width, height, up).roofs]).toEqual([width, height, 3]);
  }
});

test("the words can be read in every light", () => {
  const channel = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const luminance = ([r = 0, g = 0, b = 0]: number[]) =>
    0.2126 * channel(r / 255) + 0.7152 * channel(g / 255) + 0.0722 * channel(b / 255);
  const wrong: string[] = [];
  // With every building at rest and every one at work, each as high as it gets.
  for (const light of LIGHTS)
    for (const { city, words, name } of cities(light, [0, 7], [0])) {
      const ink = [1, 3, 5].map((i) => Number.parseInt(city.ink.slice(i, i + 2), 16));
      const bytes = new Uint8Array(city.cells.buffer);
      let worst = 21;
      for (let y = Math.ceil(16 / city.cell); (y + 1) * city.cell <= words.bottom; y++)
        for (let x = Math.ceil(MARGIN / city.cell); (x + 1) * city.cell <= words.right; x++) {
          const behind = [...bytes.subarray((y * city.cols + x) * 4, (y * city.cols + x) * 4 + 3)];
          // The line under the title is written at 82%.
          const seen = y * city.cell < 36 ? ink : ink.map((c, i) => c * 0.82 + (behind[i] ?? 0) * 0.18);
          const [a, b] = [luminance(seen), luminance(behind)];
          worst = Math.min(worst, (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05));
        }
      if (worst < 4.5) wrong.push(`${name}: ${worst.toFixed(1)}`);
    }
  expect(wrong).toEqual([]);
});
