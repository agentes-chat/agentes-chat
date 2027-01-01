import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Easing, type SharedValue, useSharedValue, withDelay, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useReducedMotion } from "@/ui/theme";
import type { ColumnsShape } from "./logic";
import { columns } from "./store";

/** How the list and the page come to stand another way: in the time and on the curve of a page's slide. */
export const MOVES = { duration: 380, easing: Easing.bezier(0.32, 0.72, 0, 1) } as const;
/** The list as the page leaves it, by the system's own slide, which starts before the app hears of it: soon under it. */
const OPENS = { ...MOVES, duration: 240 } as const;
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
  /** The least the list is wide until it is there, or where it last came to rest: what the system's bar holds fits in it. */
  tight: number;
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
  // Where each is, or is on its way to, whoever sent it there; under a finger, nowhere yet.
  const goes = useRef<Partial<Record<"at" | "end", number>>>({ at: start, end: list });
  const was = useRef({ shape, width, whole });
  const [dragged, setDragged] = useState(false);
  const [held, setHeld] = useState<number | null>(null);
  const [tight, setTight] = useState(list);
  const there = useCallback(() => {
    const { end } = goes.current;
    if (end === undefined) return;
    setHeld(null);
    setTight(end);
  }, []);

  useLayoutEffect(() => {
    const before = was.current;
    was.current = { shape, width, whole };
    const from = goes.current;
    if (dragged || taken || (from.at === start && from.end === list)) return;
    goes.current = { at: start, end: list };
    // Another window, or one thing shown whole in it, is there at once.
    const glides = !reduced && !still && before.shape === shape && before.width === width && before.whole === whole;
    const pageGlides = glides && open;
    // One sent elsewhere on its way never gets there: who sent it says where it ends.
    const arrives = (done: boolean | undefined) => {
      "worklet";
      if (done) scheduleOnRN(there);
    };
    if (from.at !== start) {
      setHeld(pageGlides ? (from.at ?? null) : null);
      edge.set(pageGlides ? withTiming(start, MOVES) : start);
      at.set(pageGlides ? withTiming(start, MOVES, arrives) : start);
    }
    if (from.end !== list) {
      // Under the page, out of sight, it has its new width before the page leaves it or once it is covered.
      const covered = glides && start === 0;
      const moves = glides && !covered && from.at !== 0;
      if (covered) end.set(withDelay(MOVES.duration, withTiming(list, AT_ONCE, arrives)));
      else end.set(moves ? withTiming(list, open ? MOVES : OPENS, arrives) : list);
      if (!covered && !moves) setTight(list);
    }
  });

  const least = shape.kind === "one" ? list : shape.least;
  const takes = useCallback(() => {
    goes.current = {};
    setDragged(true);
    setTight(least);
  }, [least]);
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
  return { edge, end, at, laid, tight: Math.min(tight, list), dragged, takes, lands, there, drops };
}
