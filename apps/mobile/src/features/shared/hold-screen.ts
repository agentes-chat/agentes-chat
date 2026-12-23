import { usePreventRemove } from "expo-router";
import { createContext, useContext, useLayoutEffect, useRef } from "react";

/** What a screen held does as it would go: it asks, or nothing. `repeat` lets it go. */
export type OnLeave = (leaving: { repeat: () => void }) => void;

/** Every screen held now, wherever it is. */
const held = new Set<OnLeave>();
/** Whether anything on this phone would be lost, or asked about, were its screens to go now. */
export const somethingHeld = () => held.size > 0;

/** The screens held in one place, the one in front last. `changed`: there is one, or none is left. */
export function createHolds(changed: (some: boolean) => void = () => {}) {
  let here: OnLeave[] = [];
  const letGo = (ask: OnLeave) => {
    if (!here.includes(ask)) return;
    here = here.filter((other) => other !== ask);
    held.delete(ask);
    if (here.length === 0) changed(false);
  };
  /** Runs `go` once each of them let go, asked in turn, the one in front first: one that stays drops it. */
  const leave = (go: () => void) => {
    const ask = here.at(-1);
    if (!ask) return go();
    ask({
      repeat: () => {
        letGo(ask);
        leave(go);
      },
    });
  };
  const hold = (ask: OnLeave) => {
    here.push(ask);
    held.add(ask);
    changed(true);
    return () => letGo(ask);
  };
  return { hold, leave };
}

/** The screens held out of a section's sheet, which holds its own (`HoldSheet`). */
const outside = createHolds();
export const leaveHeldScreens = outside.leave;

/**
 * Set by a section's sheet (`SectionSheetStack`): a screen in it holds the whole sheet up, and is asked when it is
 * flicked away. The function returned lets the sheet go.
 */
export const HoldSheet = createContext(outside.hold);

/**
 * While `on`, this screen doesn't go: back, the edge's swipe, or a flick on the section's sheet it stands in call
 * `onLeave` instead. The router alone holds a screen in its own stack: a flick takes the sheet away on the system's
 * side, and the router hears of it once nothing is left to keep.
 */
export function useHoldScreen(on: boolean, onLeave: OnLeave) {
  const hold = useContext(HoldSheet);
  const letGo = usePreventRemove(on, onLeave);
  const latest = useRef(onLeave);
  useLayoutEffect(() => {
    latest.current = onLeave;
  });
  useLayoutEffect(() => {
    if (!on) return;
    return hold(({ repeat }) =>
      latest.current({
        repeat: () => {
          letGo();
          repeat();
        },
      }),
    );
  }, [on, hold, letGo]);
}
