import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Easing, type SharedValue, useSharedValue, withDelay, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useReducedMotion } from "@/ui/theme";
import type { ColumnsShape } from "./logic";
import { columns } from "./store";

/** How the list and the page come to stand another way by themselves: in the time and on the curve of a page's slide. */
const MOVES = { duration: 380, easing: Easing.bezier(0.32, 0.72, 0, 1) } as const;
const AT_ONCE = { duration: 0 } as const;

/** Where the list and the page stand in the window, on the UI thread, and who takes them where. */
export interface Stand {
  /** The divider's line. */
  edge: SharedValue<number>;
  /** Where the list ends, and where the page starts. */
  end: SharedValue<number>;
  at: SharedValue<number>;
  /**
   * Where the page is laid out from. One that gets narrower keeps its width until it is there, and one that gets wider
   * has it at once: what it holds is laid out again one time, and never on the way.
   */
  laid: number;
  /** The divider is under a finger: the list is a column, whatever it was. */
  dragged: boolean;
  takes: () => void;
  /** It was let go of: the list stands that wide from now on, or away (0), or the page goes (null). */
  lands: (to: number | null) => void;
  /** And they are there. */
  there: () => void;
  /** Gone with a finger on it. */
  drops: () => void;
}

export function useStand({
  shape,
  width,
  start,
  list,
  open,
  whole,
  taken,
  still,
}: {
  shape: ColumnsShape;
  width: number;
  /** Where the page starts at rest, and how wide the list is. */
  start: number;
  list: number;
  /** A page is open, and stays. */
  open: boolean;
  whole: boolean;
  /** The divider is taking the page away: it says itself where they go. */
  taken: boolean;
  /** What is open came in place, with no slide. */
  still: boolean;
}): Stand {
  const reduced = useReducedMotion();
  const edge = useSharedValue(start);
  const end = useSharedValue(list);
  const at = useSharedValue(start);
  // Where each is, or is on its way to, whoever sent it there.
  const goes = useRef({ at: start, end: list });
  const was = useRef({ shape, width, whole });
  const [dragged, setDragged] = useState(false);
  const [held, setHeld] = useState<number | null>(null);
  const there = useCallback(() => setHeld(null), []);

  useLayoutEffect(() => {
    const before = was.current;
    was.current = { shape, width, whole };
    const from = goes.current;
    if (dragged || taken || (from.at === start && from.end === list)) return;
    goes.current = { at: start, end: list };
    // Another window, or one thing shown whole in it, is there at once.
    const glides = !reduced && !still && before.shape === shape && before.width === width && before.whole === whole;
    const pageGlides = glides && open;
    if (from.at !== start) {
      setHeld(pageGlides ? from.at : null);
      edge.set(pageGlides ? withTiming(start, MOVES) : start);
      at.set(
        pageGlides
          ? withTiming(start, MOVES, () => {
              "worklet";
              scheduleOnRN(there);
            })
          : start,
      );
    }
    if (from.end !== list) {
      // Under the page, out of sight, it has its new width before the page leaves it or once it is covered.
      if (glides && start === 0) end.set(withDelay(MOVES.duration, withTiming(list, AT_ONCE)));
      else end.set(glides && from.at !== 0 ? withTiming(list, MOVES) : list);
    }
  });

  const takes = useCallback(() => setDragged(true), []);
  const drops = useCallback(() => setDragged(false), []);
  const lands = useCallback(
    (to: number | null) => {
      setDragged(false);
      const rest = shape.kind === "parts" ? width : Math.min(list, width);
      if (to === null) {
        goes.current = { at: width, end: rest };
        columns.takesAway();
        return;
      }
      goes.current = { at: to, end: to === 0 ? rest : to };
      setHeld(start);
      columns.keep(to === 0 ? { away: true } : { size: to, away: false });
    },
    [shape, width, start, list],
  );
  const laid = held === null ? start : Math.min(held, start);
  return { edge, end, at, laid, dragged, takes, lands, there, drops };
}
