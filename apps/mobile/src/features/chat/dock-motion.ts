import { TOUCH } from "@/ui/rhythm";

/**
 * How the request dock moves and how a finger folds it (`AskDock`), without React Native's views, so each is tested as
 * a value.
 */

/**
 * A card or the pill of the dock coming or going: the first request (`arrive`), the one behind the one that left
 * (`next`), the card out of its pill (`unfold`), the answered one (`leave`), the card into its pill (`fold`), the pill
 * itself (`pill`).
 */
export type DockMove = "arrive" | "next" | "unfold" | "leave" | "fold" | "pill";

/** Where it starts from (coming) or ends (going), away from its place, and how it gets there. */
export interface Move {
  /** Points under its place (over it, negative). */
  y: number;
  scale: number;
  opacity: number;
  /** Milliseconds. */
  duration: number;
  /** A cubic Bézier's two points. */
  curve: readonly [number, number, number, number];
}

/** Off at once and long to settle, a sheet's curve. */
const SETTLES = [0.32, 0.72, 0, 1] as const;
/** Going for good: it gathers speed. */
const GOES = [0.4, 0, 1, 1] as const;

const MOVES: Record<DockMove, Move> = {
  arrive: { y: 40, scale: 1, opacity: 0, duration: 420, curve: SETTLES },
  next: { y: -8, scale: 0.94, opacity: 0.5, duration: 420, curve: SETTLES },
  unfold: { y: 36, scale: 0.96, opacity: 0, duration: 360, curve: SETTLES },
  leave: { y: 56, scale: 0.96, opacity: 0, duration: 260, curve: GOES },
  fold: { y: 36, scale: 0.96, opacity: 0, duration: 180, curve: GOES },
  pill: { y: -30, scale: 0.9, opacity: 0, duration: 320, curve: SETTLES },
};

export const dockMove = (move: DockMove): Move => MOVES[move];

/** How far down a finger takes the card for it to fold when let go, and how far back up for it to stay. */
const FOLDS_AT = 50;
const STAYS_AT = 40;
/** Points a second: a flick down folds it from anywhere, one up keeps it. */
const FLICK = 500;

/** Where the card stands while a finger holds it `by` points from where it took it: almost with it down, barely up. */
export function dockPull(by: number): number {
  "worklet";
  return by > 0 ? by * 0.9 : by * 0.15;
}

/** Whether letting go here folds it: past the line, and still so until the finger is well back over it. */
export function dockArmed(by: number, armed: boolean): boolean {
  "worklet";
  return by > (armed ? STAYS_AT : FOLDS_AT);
}

/** Let go: past the line, or flicked down; never flicked back up. */
export function dockFolds(armed: boolean, speed: number): boolean {
  "worklet";
  return speed > FLICK || (armed && speed > -FLICK);
}

/**
 * How much of the card's top takes the pull: all its words while they fit, only a finger's height at its top once they
 * scroll. Never its keys: a finger holding one to approve may drift.
 */
export const dockGrip = ({ shown, full }: { shown: number; full: number }) =>
  full > shown + 1 ? TOUCH : Math.max(TOUCH, shown);

/**
 * The tallest the card gets: this share of what the keyboard leaves of the window, so the conversation's header stays
 * in sight over it, and never less than where its title and its decision still fit.
 */
const SHARE = 0.45;
const LEAST = 200;
export const dockRoom = (window: number, keyboard: number) => Math.max(LEAST, (window - keyboard) * SHARE);
