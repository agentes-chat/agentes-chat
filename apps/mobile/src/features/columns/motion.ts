import { Easing } from "react-native-reanimated";

/** How the list comes and goes with a tap, and the page beside it with the list. */
export const MOVES = { duration: 280, easing: Easing.bezier(0.32, 0.72, 0, 1) } as const;

/** What darkens the page while the list stands over it. */
export const SCRIM = { light: "rgba(13, 13, 15, 0.22)", dark: "rgba(0, 0, 0, 0.55)" } as const;

/** How much of the list is in sight (0 to 1) with the finger `moved` points from where it took it at `from`. */
export function travels(from: number, moved: number, size: number): number {
  "worklet";
  return size > 0 ? Math.max(0, Math.min(1, from + moved / size)) : 0;
}

/** Let go there at that speed, whether it goes on: called in sight, or put away. A flick carries it a little further. */
export function reaches(at: number, speed: number, size: number, calls: boolean): boolean {
  "worklet";
  const lands = at + (speed * 0.12) / Math.max(1, size);
  return calls ? lands > 0.35 : lands < 0.65;
}
