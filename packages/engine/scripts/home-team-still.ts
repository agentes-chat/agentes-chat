/**
 * The picture a phone's Home Screen widget shows until the server answered it once (ADR 0307, addendum of 2026-12-30),
 * drawn as the server draws every other one, with a team of nobody's:
 *
 *   bun packages/engine/scripts/home-team-still.ts
 *
 * writes `home_team_small.png` and `home_team_medium.png` for the phone app, three pixels to the point: resources of
 * the Android widget, which `apps/mobile/plugins/with-home-widgets.js` hands to the iPhone's.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { teamPictures } from "../src/home-team/picture";
import { rasterOwnSvg } from "../src/live/svg";
import { enableSvgRasterizer } from "../src/live/svg-raster";

const OUT = resolve(import.meta.dir, "../../../apps/mobile/modules/home-widgets/android/src/main/res/drawable-nodpi");
const DENSITY = 3;
const TEAM = [
  { color: "sky", eyes: "round", accessory: "headset" },
  { color: "violet", eyes: "round", accessory: "none" },
  { color: "amber", eyes: "wide", accessory: "cap" },
].map((look, i) => ({ id: `${i}`, name: "", look, accent: null }));

mkdirSync(OUT, { recursive: true });
if (!(await enableSvgRasterizer())) throw new Error("no SVG rasterizer here");
for (const [size, width, height] of [
  ["small", 170, 170],
  ["medium", 364, 170],
] as const) {
  const { scene, faces } = await teamPictures({ width, height, light: "night", up: TEAM });
  const picture = (png: string, x: number, y: number, w: number, h: number) =>
    `<image href="data:image/png;base64,${png}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="none" image-rendering="optimizeSpeed"/>`;
  const stand = scene.faces.map((f) => picture(faces.get(f.face) ?? "", f.x, f.y, f.width, f.height));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${picture(scene.cells, 0, 0, scene.width, scene.height)}${stand.join("")}</svg>`;
  const png = await rasterOwnSvg(svg, { width: width * DENSITY });
  if (!png) throw new Error(`could not draw ${size}`);
  writeFileSync(resolve(OUT, `home_team_${size}.png`), png);
  console.log(size, png.length, scene.room, scene.ink);
}
