import { TOAST_SIDE } from "../../ui/fold-room";
import { paneBarHeight } from "../../ui/pane-bar";
import type { OS } from "../../ui/type-scale";

/** On iPhones with a camera island, only the small reminder shares its line. */
export const CAMERA = { width: 126, height: 37, top: 11 };
export const PILL_HEIGHT = 48;
/** From this top inset an iPhone has the camera's island (14 Pro and later); below it, a notch or nothing. */
const CAMERA_INSET = 59;
/** The small reminder shares the camera's line; not with a call on, whose green the system puts there. */
export const besideCamera = (os: OS, inset: number, call: number) =>
  os === "ios" && inset >= CAMERA_INSET && call === 0;

export type IslandShape = "pill" | "small" | "open";

/** A lasting reminder leaves the whole navigation bar visible, including the title and member faces. */
export function islandTop(shape: IslandShape, inset: number, camera: boolean, os: OS) {
  if (shape === "small") return camera ? CAMERA.top : inset + paneBarHeight(os);
  return inset + 4;
}

/** Both reading states use the same edges, including on a fold. Only the waiting reminder shrinks. */
export function islandSize(
  shape: IslandShape,
  {
    width,
    camera,
    openHeight,
    openMax,
    touch,
  }: {
    width: number;
    camera: boolean;
    openHeight: number;
    openMax: number;
    touch: number;
  },
) {
  const w = Math.max(1, Math.min(width - 2 * TOAST_SIDE, 480));
  switch (shape) {
    case "small":
      // Leave a full touch target on each side for navigation.
      return { w: Math.max(1, Math.min(width - 2 * touch, camera ? 250 : 200)), h: camera ? CAMERA.height : touch };
    case "pill":
      return { w, h: Math.max(PILL_HEIGHT, touch) };
    case "open":
      return { w, h: Math.max(1, Math.min(openHeight, openMax)) };
  }
}
