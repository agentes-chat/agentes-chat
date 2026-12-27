import {
  type ArrowEnd,
  type Box,
  boundsOf,
  type CanvasView,
  hitShape,
  type Point,
  type ShapeView,
  wholeOf,
} from "@agenteschat/live/canvas";
import type { TalkPin } from "../talk/logic";
import { type Cam, type Frame, inside, type Pt, toWorld, viewBox } from "./camera";
import { holdsWords } from "./logic";

/*
 * What a finger takes on a canvas (ADR 0196 §2, ADR 0339): the comment, the section's name or the thing it taps or rests
 * on, what a tap does there, and what an arrow it draws is tied to. Pure: the plane and its page ask, the tests read it.
 */

/** A comment's plate, in points: its cut corner is on the place it speaks of, and it stands over it and to its right. */
export const PIN = 36;
/** How tall a section's name is, over its top edge, in points. */
export const NAME_H = 26;
/** A section narrower than this on the screen (points) has no room for its name. */
const LEAST_NAMED = 44;

/** Whether a section's name is drawn at that zoom. */
export const isNamed = ({ name, w }: Pick<ShapeView, "name" | "w">, s: number) => !!name && w * s >= LEAST_NAMED;

/** How far off a line or an edge a finger still takes it, and the least side of what it takes, in points. */
const NEAR = 12;
const LEAST = 28;
const reach = (s: number) => ({ slop: NEAR / s, least: LEAST / s });

/** About how wide a letter of a section's name is, in points. */
const LETTER = 8;
/** A finger this near a comment takes it. */
const AROUND = 4;

const onPin = ({ at }: TalkPin, p: Point, s: number) => {
  const across = (p.x - at.x) * s;
  const up = (at.y - p.y) * s;
  const on = (v: number) => v >= -AROUND && v <= PIN + AROUND;
  return on(across) && on(up);
};

const onName = (section: ShapeView, p: Point, s: number) => {
  const { x, y, w, name = "" } = section;
  const across = (p.x - x) * s;
  const up = (y - p.y) * s;
  return (
    isNamed(section, s) && up > 0 && up <= NAME_H && across >= 0 && across <= Math.min(w * s, name.length * LETTER)
  );
};

/** What is under a finger: a comment, by its message, a thing, or the plane itself. */
export type Under = { pin: string } | { id: string } | null;

/** What a finger that taps or rests at `p` (points) has under it. The inside of a section larger than the screen is plane. */
export function underTap(
  p: Pt,
  cam: Cam,
  frame: Frame,
  view: Pick<CanvasView, "list" | "byId">,
  pins: readonly TalkPin[],
): Under {
  const at = toWorld(p, cam);
  const { s } = cam;
  const pin = pins.findLast((one) => onPin(one, at, s));
  if (pin) return { pin: pin.messageId };
  const shown = view.list.filter(({ hidden }) => !hidden);
  const named = shown.findLast((one) => one.type === "frame" && onName(one, at, s));
  if (named) return { id: named.id };
  const hit = hitShape(shown, view.byId, at, reach(s));
  const section = hit?.part === "frameInside" ? view.byId.get(hit.id) : undefined;
  return !hit || (section && !inside(section, viewBox(cam, frame))) ? null : { id: hit.id };
}

/** What a tap on a thing does: it is chosen (alone, or among others), or, chosen already, one goes into it. */
export type Tapped = { chooses: string[] } | { writes: string } | { opens: string } | { nears: string };

interface Chosen {
  /** What is chosen. */
  chosen: readonly string[];
  view: CanvasView;
}

/** What goes into a thing one taps once more: its words, the file it stands for, or else all of it from close. */
function into(shape: ShapeView, edits: boolean): Tapped {
  const { id, type, artifact } = shape;
  if ((type === "html" || type === "file") && artifact) return { opens: id };
  return edits && holdsWords(shape) ? { writes: id } : { nears: id };
}

/** `several`: the person is choosing one thing after another. */
export function tapOn(
  id: string,
  { chosen, view, several, edits }: Chosen & { several: boolean; edits: boolean },
): Tapped {
  const whole = wholeOf(id, view);
  const all = whole.every((one) => chosen.includes(one));
  if (several)
    return {
      chooses: all ? chosen.filter((one) => !whole.includes(one)) : [...new Set([...chosen, ...whole])],
    };
  const shape = view.byId.get(id);
  if (shape && chosen.length === 1 && chosen[0] === id) return into(shape, edits);
  // Within what holds together: all of it is chosen, or another piece of it.
  if (whole.length > 1 && chosen.length > 0 && chosen.every((one) => whole.includes(one))) return { chooses: [id] };
  return { chooses: whole };
}

/** What a hold on a thing is about: all that is chosen, when it is among it. */
export const heldBy = (id: string, { chosen, view }: Chosen): string[] =>
  chosen.includes(id) ? [...chosen] : wholeOf(id, view);

/** The box around all there is to see on the canvas, null while there is nothing. */
export const boxOfAll = ({ list, byId }: Pick<CanvasView, "list" | "byId">): Box | null =>
  boundsOf(
    list.filter(({ hidden }) => !hidden).map(({ id }) => id),
    byId,
  );

/** The shortest arrow a finger draws, in points: a shorter one was never meant. */
const LEAST_ARROW = 12;

/** What one end of an arrow is tied to: the thing there, a section only by its edge; or it stays where it is. */
function endAt(p: Point, s: number, { list, byId }: Pick<CanvasView, "list" | "byId">): ArrowEnd {
  const things = list.filter(({ hidden, type }) => !hidden && type !== "arrow");
  const hit = hitShape(things, byId, p, reach(s));
  return hit && hit.part !== "frameInside" ? { shape: hit.id } : p;
}

/** The ends of the arrow a finger drew (its two ends as x, y pairs, world units); null while it is too short for one. */
export function arrowEnds(
  [x1 = 0, y1 = 0, x2 = 0, y2 = 0]: readonly number[],
  s: number,
  view: Pick<CanvasView, "list" | "byId">,
): { from: ArrowEnd; to: ArrowEnd } | null {
  if (Math.hypot(x2 - x1, y2 - y1) * s < LEAST_ARROW) return null;
  const [a, b] = [
    { x: x1, y: y1 },
    { x: x2, y: y2 },
  ];
  const from = endAt(a, s, view);
  const to = endAt(b, s, view);
  // Drawn within one thing, it points at something on it.
  return "shape" in from && "shape" in to && from.shape === to.shape ? { from: a, to: b } : { from, to };
}
