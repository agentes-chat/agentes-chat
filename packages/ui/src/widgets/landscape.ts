import { bayerAt, mix } from "../sky/math";
import { groundTones, type WidgetGround } from "./look";
import type { WidgetSpec } from "./spec";

/**
 * A small, still landscape at the free end of a reading (ADR 0323 §3). One drawing for canvas, Skia and the
 * phone's Home Screen. The first part must stand on its own. Charts and lists already have a shape of their own.
 */
export function hasLandscape(spec: WidgetSpec | null | undefined): boolean {
  if (spec?.kind === "kpi") return !spec.spark?.length;
  if (spec?.kind !== "custom") return false;
  const [first, ...rest] = spec.parts;
  return (first?.type === "countdown" || first?.type === "number") && rest.every((p) => p.type === "caption");
}

export const LANDSCAPE_W = 120;
export const LANDSCAPE_H = 100;

// Sky, afterglow, light on the water and the nearest bank. Everything else is mixed from these and the ground.
const NIGHT = ["#495ac4", "#ff9e94", "#fff1af", "#101738"] as const;
const DAWN = ["#ff9948", "#ffdb86", "#fff8dc", "#582644"] as const;
const LAKE = ["#2195ae", "#ffe288", "#fff5bb", "#082f3c"] as const;
const VIOLET = ["#9954c4", "#ffaaa8", "#fff4cd", "#261337"] as const;

function palette(ground: WidgetGround, dark: boolean) {
  const base = groundTones(ground, dark).ground;
  const [sky, glow, sun, shore] =
    ground === "leaf" || ground === "sea" || ground === "lime"
      ? LAKE
      : ground === "plum"
        ? VIOLET
        : ground === "night" || ground === "graphite" || (ground === "paper" && dark)
          ? NIGHT
          : DAWN;
  return [
    base,
    mix(base, sky, 0.3),
    mix(base, sky, 0.65),
    sky,
    mix(sky, glow, 0.43),
    mix(sky, glow, 0.78),
    glow,
    mix(glow, sun, 0.5),
    sun,
    mix(shore, sky, 0.75),
    mix(shore, sky, 0.42),
    mix(shore, sky, 0.18),
    shore,
  ] as const;
}

// Three banks descending to the lake. Each pair of points is joined in steps of whole pixels.
type Point = readonly [number, number];
const far: Point[] = [
  [0, 52],
  [32, 43],
  [44, 55],
  [53, 48],
  [55, 49],
  [61, 44],
  [76, 57],
  [83, 53],
  [88, 55],
  [102, 46],
  [105, 47],
  [119, 38],
];
const near: Point[] = [
  [0, 59],
  [40, 50],
  [49, 55],
  [55, 53],
  [66, 60],
  [85, 63],
  [96, 57],
  [99, 57],
  [109, 49],
  [112, 51],
  [119, 46],
];
const bank: Point[] = [
  [0, 72],
  [40, 81],
  [54, 84],
  [68, 89],
  [81, 90],
  [96, 83],
  [103, 82],
  [112, 76],
  [119, 74],
];

function height(points: Point[], x: number) {
  let a = 0;
  let y = 0;
  for (const [b, z] of points) {
    if (x === b) return z;
    if (x < b) return Math.round(y + ((z - y) * (x - a)) / (b - a));
    a = b;
    y = z;
  }
  return LANDSCAPE_H;
}

function draw() {
  const w = LANDSCAPE_W;
  const cells = new Uint8Array(w * LANDSCAPE_H);
  const run = (x: number, y: number, length: number, ink: number) =>
    cells.fill(ink, y * w + Math.max(0, x), y * w + Math.min(w, x + length));
  for (let x = 0; x < w; x++) {
    const ridge = height(far, x);
    const hill = height(near, x);
    const foot = height(bank, x);
    for (let y = 0; y < LANDSCAPE_H; y++) {
      const d = bayerAt(x, y);
      const r = Math.hypot(x - 82, y - 33);
      // Dither the bands of light, leaving the moon and the peaks edged in whole cells.
      let ink = Math.floor(Math.max(0, (y - 6) / 10 + Math.max(0, 1 - r / 32) * 1.7 + d));
      if (r < 13) ink = y > 39 ? 7 : 8;
      if (y >= ridge) ink = y === ridge && x < 80 ? 4 : 9;
      if (y >= hill) ink = 10;
      if (y >= 63) ink = y < 65 ? 5 : y < 72 ? 4 : y < 81 ? 3 : 9;
      if (y >= foot) ink = 12;
      cells[y * w + x] = ink;
    }
  }
  // Pinpricks and larger four-point stars.
  for (const [x, y] of [
    [46, 18],
    [55, 26],
    [62, 9],
    [70, 17],
    [75, 5],
    [90, 12],
    [103, 25],
    [110, 8],
    [116, 19],
    [98, 40],
    [44, 35],
  ] as const) {
    run(x, y, 1, 8);
  }
  for (const [x, y] of [
    [58, 17],
    [106, 15],
    [66, 31],
  ] as const) {
    run(x, y - 1, 1, 7);
    run(x - 1, y, 3, 8);
    run(x, y + 1, 1, 7);
  }
  // Wisps passing the light. Broken, narrowing reflections below it.
  for (const [x, y, n] of [
    [101, 33, 19],
    [94, 35, 21],
    [108, 31, 12],
    [46, 38, 18],
    [58, 40, 16],
    [40, 42, 13],
    [90, 44, 16],
    [86, 45, 12],
  ] as const)
    run(x, y, n, 5);
  for (const [x, y, n] of [
    [68, 63, 27],
    [73, 65, 19],
    [69, 66, 15],
    [78, 68, 11],
    [74, 70, 12],
    [83, 71, 7],
    [76, 73, 10],
    [80, 75, 6],
    [72, 77, 7],
    [79, 79, 6],
    [82, 82, 3],
    [78, 85, 4],
  ] as const)
    run(x, y, n, y < 71 ? 8 : 7);
  for (const [x, y, n] of [
    [50, 66, 9],
    [65, 70, 3],
    [95, 69, 6],
    [56, 75, 12],
    [90, 76, 7],
    [59, 81, 5],
    [87, 80, 6],
    [101, 73, 15],
  ] as const)
    run(x, y, n, 9);

  // Uneven tiers of pine branches in silhouette, from the distant waterline to the foreground.
  function pine(x: number, y: number, h: number, ink: number) {
    for (let i = 0; i < h; i++) {
      const tier = Math.max(2, Math.round(h / 5));
      const half = Math.max(0, Math.floor((i - (tier - 1 - (i % tier)) * 0.8) / 4));
      run(x - half, y - h + i, 2 * half + 1, ink);
    }
    run(x, y, 1, ink);
  }
  for (const [x, h] of [
    [49, 9],
    [54, 6],
    [58, 10],
    [62, 7],
    [95, 6],
    [99, 10],
    [104, 12],
    [108, 11],
    [114, 18],
    [119, 20],
  ] as const)
    pine(x, 63, h, 10);
  for (const [x, h] of [
    [40, 24],
    [47, 17],
    [52, 9],
    [57, 14],
    [64, 8],
    [94, 8],
    [101, 20],
    [107, 14],
    [114, 33],
    [119, 22],
  ] as const)
    pine(x, height(bank, x) + 2, h, 12);
  return cells;
}

// Fade into the card's own colour at the open edges, in eight levels per ink. The text side remains clear.
let drawing: Uint8Array | undefined;
export function landscape(ground: WidgetGround, dark: boolean) {
  drawing ??= draw();
  const inks = palette(ground, dark);
  const tones = inks.flatMap((ink) => Array.from({ length: 8 }, (_, i) => mix(inks[0], ink, (i + 1) / 8)));
  const cells = drawing.map((ink, i) => {
    const x = i % LANDSCAPE_W;
    const y = Math.floor(i / LANDSCAPE_W);
    const veil = Math.min(1, (x + y * 0.22 - 23) / 45, y / 14);
    const level = Math.floor(8 * veil + bayerAt(x, y));
    return level > 0 && ink ? ink * 8 + level - 1 : 0;
  });
  return { cells, tones: tones.map((t, i) => (i ? t : null)) };
}
