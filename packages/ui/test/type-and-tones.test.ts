import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/*
 * The type and tone scale holds in code: every weight is one of three roles (400 text, 500 a name, a button or a tab,
 * 600 a title or an unread item), and every ink passes 4.5:1 on each plane it sits on, in both themes. A new rule that
 * reaches for 650 or a tone that drops under AA fails here instead of in a screenshot.
 */

const ROOT = new URL("../../../", import.meta.url).pathname;
const SHEETS = ["packages/ui/src", "apps/web/src"];

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return cssFiles(path);
    return name.endsWith(".css") && name !== "fonts.css" ? [path] : [];
  });
}

/** The innermost `selector { declarations }` blocks of a sheet (a rule inside @media or @supports is one too). */
function blocks(css: string): { selector: string; body: string }[] {
  const out: { selector: string; body: string }[] = [];
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    out.push({ selector: (m[1] ?? "").trim(), body: m[2] ?? "" });
  }
  return out;
}

/*
 * Faces with their own weights (the wordmark, code, the dot-matrix counters) keep them, and so does the drawing of
 * another system's own dialog (a SmartScreen warning and its shield badge, drawn as Windows draws them).
 */
const OWN_FACE = /font(-family)?:[^;]*(mono|brand|dot)/i;
const OWN_DRAWING = /smartscreen|isc-badge/i;

describe("type scale", () => {
  test("every font weight is 400, 500 or 600", () => {
    const offenders: string[] = [];
    for (const dir of SHEETS) {
      for (const file of cssFiles(join(ROOT, dir))) {
        for (const { selector, body } of blocks(readFileSync(file, "utf8"))) {
          if (OWN_FACE.test(body) || OWN_DRAWING.test(selector)) continue;
          const weights = [
            ...body.matchAll(/font-weight:\s*(\d+)/g),
            ...body.matchAll(/(?:^|[;\s])font:\s*(\d{3})\s/g),
          ].map((m) => Number(m[1]));
          for (const w of weights) {
            if (![400, 500, 600].includes(w)) offenders.push(`${file.slice(ROOT.length)}: ${selector} → ${w}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

/** WCAG 2.2 contrast between two #rrggbb colours. */
function contrast(a: string, b: string) {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (bl ?? 0);
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
}

const tokens = readFileSync(join(ROOT, "packages/ui/src/styles/tokens.css"), "utf8");

/** The hex tokens of one theme's block (light: `:root,\n[data-theme="light"]`, dark: `[data-theme="dark"]`). */
function theme(opening: string) {
  const start = tokens.indexOf(opening);
  const body = tokens.slice(start, tokens.indexOf("\n}", start));
  return Object.fromEntries([...body.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-f]{6});/gi)].map((m) => [m[1], m[2]]));
}

describe.each([
  ["light", theme(':root,\n[data-theme="light"] {')],
  ["dark", theme('[data-theme="dark"] {')],
])("%s tones", (_, t) => {
  const planes = ["--bg", "--pane", "--raised", "--side"];
  test.each(["--ink", "--ink2", "--muted", "--faint"])("%s passes 4.5:1 on every plane", (ink) => {
    for (const plane of planes) {
      expect({ ink, plane, ratio: contrast(t[ink] ?? "", t[plane] ?? "") >= 4.5 }).toEqual({ ink, plane, ratio: true });
    }
  });
  test("a count on the danger colour passes 4.5:1", () => {
    expect(contrast(t["--on-danger"] ?? "", t["--danger"] ?? "")).toBeGreaterThanOrEqual(4.5);
  });
  test("a card stands a step off the work area or carries its edge", () => {
    // Dark draws the card a step lighter than the pane; light keeps both white and draws the card's hairline.
    const step = contrast(t["--raised"] ?? "", t["--pane"] ?? "");
    expect(step === 1 || step >= 1.08).toBe(true);
  });
});
