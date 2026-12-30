import { type AgentColorName, bodyTones, gradientOf, inBody, type SkyPair, toneAt } from "../agent/engine.js";
import { bayerAt } from "../sky/bayer";
import { mix, pixelOf } from "../sky/math";
import { CLOUDS, cellHash } from "../sky/workspace";
import { fineBayer } from "../usage/city";

/*
 * The team's city, on a phone's Home Screen (ADR 0307, addendum of 2026-12-30): each agent has its building, and stands
 * on the roof with the windows lit while it works. Whole pixels of `cell` points, for a widget of any size: what works
 * stands on the right, clear of the two lines of words at the top left.
 */

export type CityLight = "dawn" | "day" | "dusk" | "night";

export interface CityAgent {
  id: string;
  color: AgentColorName | SkyPair;
  /** How far what it wears reaches over its head, in the picture's pixels: its roof is that much lower where it matters. */
  hat?: number;
}

export interface CityPicture {
  /** A pixel's side, in points. */
  cell: number;
  cols: number;
  rows: number;
  /** One per pixel, as `ImageData` reads them. */
  cells: Uint32Array;
  /** Where each agent up there stands: the top left of its square, `FACE` pixels a side. */
  faces: { id: string; x: number; y: number }[];
  /** The words' ink, and how wide they may be from `MARGIN` on, in points. */
  ink: string;
  room: number;
}

/** An agent's side, in the picture's pixels: its own body is as many. */
export const FACE = 16;
/** Where the words start, in points from the left edge. */
export const MARGIN = 16;

interface Tones {
  /**
   * The sky, from the top to the horizon, how fast it goes from one to the other, and the last of its tones that words
   * are read on: it goes no further behind them.
   */
  sky: string[];
  ease: number;
  read: number;
  /** A building at work, one at rest, and the two rows far behind. */
  wall: string;
  rest: string;
  far: [string, string];
  /** A dark window of each, and a lit one of a building at rest. */
  pane: string;
  restPane: string;
  restLit: string;
  /** The water's edge, and the water. */
  shore: string;
  water: string;
  stars: number;
}

const TONES: Record<CityLight, Tones> = {
  night: {
    sky: ["#060a18", "#080e23", "#0b1535", "#10204d", "#162c68", "#1d3a86", "#274ea6", "#376bc9"],
    ease: 1.25,
    read: 5,
    wall: "#060913",
    rest: "#080c1c",
    far: ["#0d183c", "#152658"],
    pane: "#141c36",
    restPane: "#111936",
    restLit: "#d2a85a",
    shore: "#5b86dc",
    water: "#070c1e",
    stars: 0.015,
  },
  dusk: {
    sky: ["#231d57", "#33276e", "#4b3286", "#6d3f98", "#9a4f9f", "#c9659a", "#ee8687", "#ffb478"],
    ease: 1.35,
    read: 3,
    wall: "#150f33",
    rest: "#1b1440",
    far: ["#3a2768", "#59388a"],
    pane: "#2a2052",
    restPane: "#291d55",
    restLit: "#f0b46a",
    shore: "#ffc9a0",
    water: "#231d57",
    stars: 0.004,
  },
  dawn: {
    sky: ["#26336f", "#2f3f86", "#3d4f9a", "#5666b2", "#7e83c9", "#a99fd9", "#d3b6df", "#f3c9d3", "#ffe0c6"],
    ease: 1.5,
    read: 2,
    wall: "#1d2856",
    rest: "#27346a",
    far: ["#3f4c92", "#5261a8"],
    pane: "#334079",
    restPane: "#36447e",
    restLit: "#ffd48c",
    shore: "#ffe9d4",
    water: "#2f3f86",
    stars: 0.003,
  },
  day: {
    sky: ["#8fc2ff", "#9fcbff", "#b0d4ff", "#c1ddff", "#d2e7ff", "#e1efff", "#edf6ff"],
    ease: 1,
    read: 6,
    wall: "#ffffff",
    rest: "#f3f8ff",
    far: ["#b9d8fb", "#cfe4fd"],
    pane: "#dcebfe",
    restPane: "#cfe2fb",
    restLit: "#cfe2fb",
    shore: "#ffffff",
    water: "#9fcbff",
    stars: 0,
  },
};

/** A building: its left edge, its width, and its height over the water. */
type Lot = readonly [x: number, w: number, high: number];

/** A widget four columns wide, drawn 182 pixels by 85: the first ones to fill are the tall ones on the right. */
const WIDE = {
  cols: 182,
  lots: [
    [131, 24, 41],
    [105, 24, 32],
    [157, 22, 28],
    [81, 22, 22],
    [55, 24, 16],
    [29, 24, 19],
    [3, 24, 12],
  ] as Lot[],
  far: [
    [0, 9, 18],
    [13, 12, 24],
    [27, 8, 15],
    [40, 13, 23],
    [56, 9, 27],
    [70, 14, 32],
    [90, 11, 38],
    [100, 10, 44],
    [121, 13, 49],
    [150, 11, 46],
    [160, 12, 39],
    [173, 9, 33],
  ] as Lot[],
};
/** One two columns wide, 85 pixels square: three buildings, their agents under the words. */
const SMALL = {
  cols: 85,
  lots: [
    [31, 24, 27],
    [57, 24, 20],
    [5, 24, 16],
  ] as Lot[],
  far: [
    [0, 8, 22],
    [9, 9, 28],
    [21, 11, 33],
    [45, 12, 37],
    [58, 9, 30],
    [72, 13, 27],
  ] as Lot[],
};
/** Every proportion above is for a widget this many pixels down, twelve of them water. */
const ROWS = 85;
const WATER = 12;
/** Where the words end, in points: a title, and one line under it or two. */
const WORDS = { 1: 56, 2: 76 };
/** The lowest building there is. */
const LOW = 9;

const MOON = [
  "...###....",
  "..##......",
  ".##.......",
  "###.......",
  "###.......",
  "###.......",
  "####....#.",
  ".########.",
  "..######..",
  "....##....",
];

class Plate {
  readonly cells: Uint32Array;
  constructor(
    readonly w: number,
    readonly h: number,
  ) {
    this.cells = new Uint32Array(w * h);
  }
  put(x: number, y: number, color: string) {
    if (x >= 0 && y >= 0 && x < this.w && y < this.h) this.cells[y * this.w + x] = pixelOf(color);
  }
  rect(x: number, y: number, w: number, h: number, color: string) {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) this.put(i, j, color);
  }
}

/**
 * How wide the words over a city of this size (in points) may be, how many of `up` can stand in it, and how many lines go
 * under the title: two where whoever would stand there with one still does, clear of both.
 */
export function cityRoom(
  width: number,
  height: number,
  up: readonly CityAgent[] = [],
): { words: number; roofs: number; lines: 1 | 2 } {
  const [one, two] = [planOf(width, height, up, 1), planOf(width, height, up, 2)];
  return { words: one.words, roofs: one.clear, lines: two.open && two.clear >= one.clear ? 2 : 1 };
}

function planOf(width: number, height: number, up: readonly CityAgent[], lines: 1 | 2) {
  // Bigger widgets (a tablet's, one stretched on Android) get bigger pixels, never a city lost in its sky.
  const cell = Math.max(2, Math.round(Math.min(height / 85, width / 78)));
  const cols = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const base = rows - Math.round((rows * WATER) / ROWS);
  // Narrower than this, the words over the city have more room than beside it.
  const wide = cols >= 150;
  const from = wide ? WIDE : SMALL;
  // The wide one keeps to its right edge, the small one to its middle.
  const shift = wide ? cols - from.cols : Math.round((cols - from.cols) / 2);
  const foot = Math.ceil(WORDS[lines] / cell) + 1;
  /** How high a building may be for whoever stands on it to be whole, and clear of the words. */
  const room = (x: number, agent?: CityAgent) =>
    base - FACE - (agent?.hat ?? 0) - (wide && x >= shift + 105 ? 2 : foot);
  const tall = Math.min(1.25, rows / ROWS, wide ? 9 : room(0) / 27);
  const high = (h: number) => Math.max(LOW, Math.round(h * tall));

  // Where three buildings don't fit whole, they are narrower.
  const w = Math.min(24, Math.floor((cols - 8) / 3));
  const lots = from.lots.map(([x, own, h], i): Lot => {
    const [left, side] = wide ? [x + shift, own] : [Math.ceil((cols - w * 3 - 4) / 2) + ((i + 1) % 3) * (w + 2), w];
    return [left, side, Math.max(LOW, Math.min(high(h), room(left, up[i])))];
  });
  const far = from.far.map(([x, own, h]): Lot => [x + shift, own, high(h)]);
  // Wider than drawn: low streets go on to its edges.
  const streets: Lot[] = [];
  const [first, end] = [Math.min(...lots.map(([x]) => x)), Math.max(...lots.map(([x, side]) => x + side))];
  for (let x = first - 26, i = 0; x > -24; x -= 26, i++) streets.push([x, 24, high(i % 2 ? 19 : 14)]);
  for (let x = end + 2, i = 0; !wide && x < cols; x += 26, i++) streets.push([x, 24, high(i % 2 ? 12 : 17)]);
  for (let x = shift - 13, i = 0; x > -11; x -= 13, i++) far.push([x, 11, high(18 + ((i * 7) % 12))]);
  for (let x = shift + from.cols + 1, i = 0; x < cols; x += 13, i++) far.push([x, 11, high(24 - ((i * 5) % 9))]);
  // The moon goes between the words and the tallest building; where they need that room, over the last one.
  const beside = (shift + 99) * cell > 190;
  const stand = lots.filter(([x]) => x >= 0 && room(x) >= LOW);
  const behind = stand.findIndex(([x], i) => room(x, up[i]) < LOW);
  return {
    cell,
    cols,
    rows,
    base,
    wide,
    shift,
    beside,
    foot,
    words: (wide ? (shift + (beside ? 97 : 104)) * cell : width - 14) - MARGIN,
    lots: stand,
    /** How many of `up`, in their order, stand clear of the words, and whether the roofs do. */
    clear: Math.min(up.length, behind < 0 ? stand.length : behind),
    open: base - LOW >= foot,
    low: [...lots, ...streets],
    far,
  };
}

export function cityPicture(o: {
  width: number;
  height: number;
  light: CityLight;
  /** Who is at work, the ones the eye should find first at the front. */
  up: readonly CityAgent[];
  /** How many lines go under the words' title. */
  lines: 1 | 2;
}): CityPicture {
  const plan = planOf(o.width, o.height, o.up, o.lines);
  const { cell, cols, rows, base, wide, shift, beside, foot, words, lots, low, far } = plan;
  const t = TONES[o.light];
  const day = o.light === "day";
  const p = new Plate(cols, rows);
  const right = (x: number) => shift + x;

  const standing = lots.flatMap((lot, i) => {
    const agent = o.up[i];
    return agent ? [{ lot, agent, x: lot[0] + Math.floor((lot[1] - FACE) / 2), y: base - lot[2] - FACE }] : [];
  });
  /** Whether somebody stands before a pixel: over glass (a clear Home Screen) what shines behind them shows through. */
  const hidden = (x: number, y: number) =>
    standing.some((s) => x >= s.x && x < s.x + FACE && y >= s.y && y < s.y + FACE);

  // As high as whoever stands next to it leaves it.
  const near = lots[beside ? 1 : 2];
  const hung = near ? base - near[2] - FACE - (o.up[beside ? 1 : 2]?.hat ?? 0) - MOON.length - 4 : 0;
  const moon =
    wide && base > 50 && o.light === "night"
      ? { x: right(beside ? 99 : 163), y: Math.max(2, Math.min(beside ? 7 : 5, hung)) }
      : null;
  const tones = t.sky.map(pixelOf);
  const last = tones.length - 1;
  const ease = Math.max(t.ease, Math.log(t.read / last) / Math.log(Math.min(0.95, foot / base)));
  /** Whether a pixel is behind the words, where nothing shines. */
  const said = (x: number, y: number) => x * cell < MARGIN + words + 4 && y * cell > 8 && y <= foot;
  for (let y = 0; y < rows; y++) {
    const v = Math.min(1, y / base) ** ease;
    for (let x = 0; x < cols; x++) {
      const k = Math.min(last, Math.max(0, v * last + 0.22 * Math.sin((x / cols) * 5 + 0.6) * v));
      const i = Math.floor(k);
      p.cells[y * cols + x] = tones[Math.min(last, k - i > fineBayer(x, y) ? i + 1 : i)] ?? 0;
      if (y > base * 0.62 || cellHash(x + 3, y + 11) <= 1 - t.stars) continue;
      if (said(x, y) || hidden(x, y) || (moon && Math.hypot(x - moon.x - 5, y - moon.y - 5) < 9)) continue;
      p.put(x, y, cellHash(x + 7, y + 3) > 0.5 ? "#ffffff" : mix(t.sky[3] ?? "#fff", "#ffffff", 0.45));
    }
  }

  /** How high the roofs reach at each column, and no end to it where somebody stands. */
  const tops = Array.from({ length: cols }, (_, x) => {
    if (standing.some((s) => x >= s.x && x < s.x + FACE)) return Number.POSITIVE_INFINITY;
    return Math.max(...[...far, ...low].map(([left, w, high]) => (x >= left && x < left + w ? high : 0)));
  });
  const sun = (size: number, core: string, rim: string) => {
    // Over the lowest roofs, with nobody before it: a sliver of it beside a head reads as a fault.
    let [cx, high, lowest] = [0, 0, Number.POSITIVE_INFINITY];
    for (let x = size + 3; x < cols - size - 3; x++) {
      const under = tops.slice(x - size - 2, x + size + 3);
      const most = Math.max(...under);
      const score = most + under.reduce((sum, h) => sum + h, 0) / under.length / 100;
      if (score < lowest) [cx, high, lowest] = [x, most, score];
    }
    if (!cx) return;
    // Its glow ends under the words: a widget with no such room has only its light.
    const cy = base - high + 2;
    const r = Math.min(size, cy - foot - 4);
    if (r < 6) return;
    for (let y = -r - 5; y <= r + 5; y++)
      for (let x = -r - 5; x <= r + 5; x++) {
        const d = Math.hypot(x + 0.5, y + 0.5);
        if (d <= r) p.put(cx + x, cy + y, d > r - 2.2 && bayerAt(cx + x, cy + y) > 0.55 ? rim : core);
        else if (d <= r + 5 && (1 - (d - r) / 5) * 0.7 > fineBayer(cx + x, cy + y)) p.put(cx + x, cy + y, rim);
      }
  };
  const cloud = (kind: number, x: number, y: number) => {
    const { rows: runs = [], lit = 0 } = CLOUDS[kind] ?? {};
    runs.forEach(([a, b], j) => {
      for (let i = a; i < b; i++) p.put(x + i, y + j, j < lit ? "#ffffff" : "#e9f3ff");
    });
  };
  if (moon)
    MOON.forEach((row, j) => {
      for (let i = 0; i < row.length; i++)
        if (row[i] === "#") p.put(moon.x + i, moon.y + j, i + j < 7 ? "#fff9e6" : "#e6dfc9");
    });
  if (o.light === "dusk") sun(wide ? 15 : 12, "#ffd592", "#ffc07e");
  if (o.light === "dawn") sun(10, "#fff3d6", "#ffe4bd");
  if (day && wide) {
    cloud(0, right(112), 7);
    cloud(2, right(166), 15);
    if (base > 60) cloud(1, right(60), Math.round(base / 2));
  } else if (day) {
    cloud(1, cols - 11, foot + 3);
    cloud(2, 3, foot + 5);
  }

  far.forEach(([x, w, high], i) => {
    const tone = t.far[i % 2 ? 1 : 0] ?? "#000";
    const top = base - high;
    p.rect(x, top, w, high, tone);
    if (cellHash(i, 9) > 0.55) p.rect(x + Math.floor(w / 2), top - 3, 1, 3, tone);
    const lit = day ? "#e4f0ff" : mix(tone, t.restLit, 0.42);
    for (let y = top + 3; y < base - 2; y += 4)
      for (let c = 2; c < w - 2; c += 3)
        if (cellHash(c * 5 + i, y - top) > 0.82 && !said(x + c, y) && !hidden(x + c, y)) p.rect(x + c, y, 1, 2, lit);
  });

  low.forEach((lot, i) => {
    const [x, w, high] = lot;
    const agent = standing.find((s) => s.lot === lot)?.agent;
    const [top, bottom] = gradientOf(agent?.color);
    const roof = base - high;
    p.rect(x, roof, w, high, agent ? t.wall : t.rest);
    if (day) {
      p.rect(x + w - 2, roof, 2, high, agent ? "#d5e6fb" : "#dbe9fc");
      p.rect(x, roof, w, 1, agent ? mix(top, "#ffffff", 0.2) : "#cfe2fb");
    } else {
      // The roof's edge catches the light of whoever stands on it, and the far side is a step darker.
      p.rect(x, roof, w, 1, agent ? mix(bottom, top, 0.35) : mix(t.rest, t.sky[6] ?? "#fff", 0.28));
      p.rect(x + w - 2, roof + 1, 2, high - 1, mix(agent ? t.wall : t.rest, "#000000", 0.35));
    }
    const columns = Math.floor((w - 4) / 4);
    const left = x + Math.floor((w - columns * 4) / 2);
    for (let y = roof + 4, row = 0; y + 3 <= base - 1; y += 5, row++)
      for (let c = 0; c < columns; c++) {
        const r = cellHash(i * 31 + c * 3, row * 17 + 5);
        p.rect(left + c * 4, y, 2, 3, agent ? atWork(r, top, bottom) : r > 0.92 ? t.restLit : t.restPane);
      }
  });

  /** A window of a building at work: most are lit, in its agent's own colour. */
  function atWork(r: number, top: string, bottom: string): string {
    if (r <= 0.2) return day ? t.pane : mix(t.pane, bottom, 0.22);
    if (day) return r > 0.82 ? mix(top, bottom, 0.6) : r > 0.5 ? mix(top, bottom, 0.22) : top;
    if (r > 0.9) return mix(top, "#ffffff", 0.66);
    return r > 0.55 ? top : r > 0.36 ? mix(top, "#ffffff", 0.28) : mix(top, bottom, 0.4);
  }

  // The water: the same picture upside down, whoever stands in it too, frayed in rows and sinking into its own colour.
  const shore = p.cells.slice(0, base * cols);
  for (const { agent, x, y } of standing) {
    const body = bodyTones(agent.color).map(pixelOf);
    for (let j = 0; j < FACE; j++)
      for (let i = 0; i < FACE; i++)
        if (inBody((i + 0.5) / FACE, (j + 0.5) / FACE)) shore[(y + j) * cols + x + i] = body[toneAt(i, j, FACE)] ?? 0;
  }
  for (let r = 0; r < rows - base; r++) {
    const from = Math.max(0, base - 1 - Math.round((r + 0.5) * 2.4));
    const drift = Math.round(Math.sin(r * 1.7) * (0.4 + r / 7));
    const clear = (day ? 0.62 : 0.78) * (1 - r / ((rows - base) * 1.25)) * (r % 2 ? 0.62 : 1);
    for (let x = 0; x < cols; x++) {
      const at = shore[from * cols + Math.min(cols - 1, Math.max(0, x - drift))] ?? 0;
      p.cells[(base + r) * cols + x] = blend(pixelOf(t.water), at, clear);
    }
  }
  for (let x = 0; x < cols; x++) {
    const at = base * cols + x;
    p.cells[at] = blend(p.cells[at] ?? 0, pixelOf(t.shore), day ? 0.7 : 0.4);
  }

  return {
    cell,
    cols,
    rows,
    cells: p.cells,
    faces: standing.map(({ agent, x, y }) => ({ id: agent.id, x, y })),
    ink: day ? "#0b1a33" : "#ffffff",
    room: words,
  };
}

/** `a` with `k` of `b` over it, each a pixel as `pixelOf` writes it. */
function blend(a: number, b: number, k: number): number {
  let out = 0xff000000;
  for (const shift of [0, 8, 16]) {
    const from = (a >>> shift) & 255;
    out |= Math.round(from + (((b >>> shift) & 255) - from) * k) << shift;
  }
  return out >>> 0;
}
