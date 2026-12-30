import { createHash } from "node:crypto";
import { normalizeAppearance } from "@agenteschat/tokens/look";
import {
  type AgentColorName,
  accessoryTop,
  drawAccessory,
  drawAgent,
  type EyeStyle,
  type SkyPair,
} from "@agenteschat/ui/agent/engine";
import { BoundedMap } from "@agenteschat/ui/bounded-map";
import { type CityAgent, cityPicture, cityRoom, FACE } from "@agenteschat/ui/home-team/city";
import { workspaceSky } from "@agenteschat/ui/sky/accent";
import { rasterOwnSvg } from "../live/svg";
import { rgbaPng } from "../site-icon-picture";
import { svgPen } from "../svg-pen";
import type { Light, TeamAgent } from "./moments";

/**
 * The picture behind the words of the widget on a phone's Home Screen: the team's city (`cityPicture`), one PNG pixel
 * per drawn pixel, which the phone enlarges whole, and each agent up there as a PNG of its own, which it lays over.
 * Both are named by what they show, so a phone asks for each once.
 */
export interface TeamScene {
  /** The city's PNG, base64. */
  cells: string;
  /** How large the phone draws it, in points from the top left; it may pass the widget's edges by less than a pixel. */
  width: number;
  height: number;
  ink: string;
  /** How wide the words may be, in points, from 16 points at the left. */
  room: number;
  /** Each agent's picture (`TeamFace.key`) and where it goes, in points. */
  faces: { face: string; x: number; y: number; width: number; height: number }[];
}

/** What an agent's picture holds around its body, in the body's cells: a cap's peak, a party hat, a scarf's end. */
const BOX = { left: 2, top: 9, width: 22, height: 29 };
/** Pixels to the point, on the sharpest phones. */
const DENSITY = 3;
/**
 * The largest city pixel an agent is drawn for, in points. Over it (a widget that fills a tablet) the phone enlarges the
 * agent as it does the city: drawing one takes this process as long as it has pixels.
 */
const LARGEST = 6;
/** Changes with the drawing: a phone keeps what it has under the same name. */
const DRAWN = 1;

const nameOf = (what: unknown) =>
  createHash("sha256")
    .update(JSON.stringify([DRAWN, what]))
    .digest("hex")
    .slice(0, 20);

/** The scenes and the faces drawn lately: people with the same team, and the same phone asking again, share them. */
const scenes = new BoundedMap<string, City>(200);
const faces = new BoundedMap<string, Promise<string | null>>(400);

interface City {
  scene: TeamScene;
  /** Who is up there, by its picture's name, and how many pixels that has to the city's one. */
  looks: Map<string, Look>;
  unit: number;
}

interface Look {
  color: AgentColorName | SkyPair;
  eyes?: EyeStyle;
  accessory: string;
}

/** An agent as drawn: `sky` is its workspace's own color (ADR 0193). */
function drawnAs(agent: TeamAgent): Look {
  const { color, eyes, accessory = "none" } = normalizeAppearance(agent.look);
  return { color: !color || color === "sky" ? workspaceSky(agent.accent) : color, eyes, accessory };
}

const onRoof = ({ color, accessory }: Look, i: number): CityAgent => ({
  id: `${i}`,
  color,
  hat: Math.ceil(accessoryTop(accessory) * FACE),
});

async function drawFace(look: Look, dark: boolean, unit: number): Promise<string | null> {
  const [width, height] = [BOX.width * unit, BOX.height * unit];
  const { ctx, svg } = svgPen();
  drawAgent(ctx, BOX.left * unit, BOX.top * unit, FACE * unit, {
    color: look.color,
    eyes: look.eyes,
    cells: FACE,
    after: (c, side, frame) => drawAccessory(c, side, look.accessory, frame, 0, false, dark),
  });
  const png = await rasterOwnSvg(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${svg()}</svg>`,
    { width },
  );
  return png && Buffer.from(png).toString("base64");
}

export interface TeamPictures {
  /** The scene's name, and the scene. */
  key: string;
  scene: TeamScene;
  /** Its agents' pictures by name, base64. One that couldn't be drawn is not here. */
  faces: Map<string, string>;
}

/**
 * How wide the words over a city this large may be, in points, and how many lines go under the title with `up` on its
 * roofs.
 */
export const teamRoom = (width: number, height: number, up: readonly TeamAgent[]) =>
  cityRoom(width, height, up.map(drawnAs).map(onRoof));

/**
 * The city `width` by `height` points large, in this light, with `up` on its roofs as far as it has them, clear of a
 * title and `lines` lines under it.
 */
export async function teamPictures(o: {
  width: number;
  height: number;
  light: Light;
  up: readonly TeamAgent[];
  lines: 1 | 2;
}): Promise<TeamPictures> {
  const { width, height, light, lines } = o;
  const dark = light !== "day";
  const up = o.up.slice(0, teamRoom(width, height, o.up).roofs).map(drawnAs);
  const key = nameOf([width, height, light, up, lines]);
  let city = scenes.get(key);
  if (!city) {
    city = drawCity({ width, height, light, up, lines, dark });
    scenes.set(key, city);
  }
  const { scene, looks, unit } = city;
  const drawn = new Map<string, string>();
  await Promise.all(
    [...looks].map(async ([face, look]) => {
      let png = faces.get(face);
      if (!png) {
        png = drawFace(look, dark, unit);
        faces.set(face, png);
      }
      const made = await png;
      if (made) drawn.set(face, made);
      else faces.delete(face);
    }),
  );
  return { key, scene, faces: drawn };
}

function drawCity(o: { width: number; height: number; light: Light; up: Look[]; lines: 1 | 2; dark: boolean }): City {
  const city = cityPicture({ ...o, up: o.up.map(onRoof) });
  const { cell, cols, rows } = city;
  const unit = Math.min(cell, LARGEST) * DENSITY;
  const looks = new Map<string, Look>();
  const placed = city.faces.flatMap(({ id, x, y }) => {
    const look = o.up[Number(id)];
    if (!look) return [];
    const face = nameOf([look, o.dark, unit]);
    looks.set(face, look);
    const [left, top] = [(x - BOX.left) * cell, (y - BOX.top) * cell];
    return [{ face, x: left, y: top, width: BOX.width * cell, height: BOX.height * cell }];
  });
  const cells = Buffer.from(rgbaPng(new Uint8Array(city.cells.buffer), cols, rows)).toString("base64");
  const { ink, room } = city;
  return { scene: { cells, width: cols * cell, height: rows * cell, ink, room, faces: placed }, looks, unit };
}
