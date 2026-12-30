/**
 * The picture a phone's Home Screen widget shows until the server answered it once (ADR 0307, addendum of 2026-12-30),
 * drawn as the server draws every other one, with a team of nobody's:
 *
 *   bun packages/engine/scripts/home-team-still.ts
 *
 * writes a `home_team_<size>.png` for each composition on each of the phone app's two halves, three pixels to the point:
 * `apps/mobile/widgets` for the iPhone, which `apps/mobile/plugins/with-home-widgets.js` hands to the extension, and the
 * Android widget's resources, which fill any size a launcher makes (`still`, HomeTeam.kt).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { teamPictures } from "../src/home-team/picture";
import { rasterOwnSvg } from "../src/live/svg";
import { enableSvgRasterizer } from "../src/live/svg-raster";

const PHONE = resolve(import.meta.dir, "../../../apps/mobile");
const IPHONE = resolve(PHONE, "widgets");
const ANDROID = resolve(PHONE, "modules/home-widgets/android/src/main/res/drawable-nodpi");
const DENSITY = 3;
const TEAM = [
  { color: "sky", eyes: "round", accessory: "headset" },
  { color: "violet", eyes: "round", accessory: "none" },
  { color: "amber", eyes: "wide", accessory: "cap" },
].map((look, i) => ({ id: `${i}`, name: "", look, accent: null }));

mkdirSync(ANDROID, { recursive: true });
if (!(await enableSvgRasterizer())) throw new Error("no SVG rasterizer here");
for (const [out, size, width, height] of [
  [IPHONE, "small", 170, 170],
  [IPHONE, "medium", 364, 170],
  [ANDROID, "narrow", 128, 200],
  [ANDROID, "small", 298, 200],
  [ANDROID, "medium", 372, 200],
] as const) {
  const { scene, faces } = await teamPictures({ width, height, light: "night", up: TEAM, lines: 2 });
  const picture = (png: string, x: number, y: number, w: number, h: number) =>
    `<image href="data:image/png;base64,${png}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="none" image-rendering="optimizeSpeed"/>`;
  const stand = scene.faces.map((f) => picture(faces.get(f.face) ?? "", f.x, f.y, f.width, f.height));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${picture(scene.cells, 0, 0, scene.width, scene.height)}${stand.join("")}</svg>`;
  const png = await rasterOwnSvg(svg, { width: width * DENSITY });
  if (!png) throw new Error(`could not draw ${size}`);
  writeFileSync(resolve(out, `home_team_${size}.png`), png);
  console.log(size, png.length, scene.room, scene.ink);
}
