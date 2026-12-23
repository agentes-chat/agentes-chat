import { useRef } from "react";
import type { GestureResponderEvent } from "react-native";

/** How far up or down a finger goes and still taps (points). Farther, it was moving the list. */
const TAP_SLOP = 16;

/**
 * Tells a tap from a finger that moved the list. A list ends the press it takes over, but that reaches us a moment after
 * the finger's own events: on a busy phone a short flick lifted first, and the row it began on opened. So the finger
 * says it: where it landed (`landed`, as the touch starts) against where it lifts (`slid`, on the press). A press with
 * no finger (a screen reader's) has no place, and is always a tap.
 */
export function useTap() {
  const from = useRef<number | null>(null);
  return {
    landed: (e: GestureResponderEvent) => {
      from.current = e.nativeEvent.pageY;
    },
    slid: (e: GestureResponderEvent) => {
      const to: unknown = e.nativeEvent.pageY;
      return from.current !== null && typeof to === "number" && Math.abs(to - from.current) > TAP_SLOP;
    },
  };
}
