import { createContext, useContext, useLayoutEffect, useMemo } from "react";
import { Platform, useWindowDimensions } from "react-native";
import { type SharedValue, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { clockOnBar } from "./bar-size";
import { readableSide } from "./readable";

/** A column of a large window (ADR 0212, `features/columns`). */
export interface Area {
  width: number;
  /** As wide as it gets while it is there (the list, whole until something is opened beside it). */
  most?: number;
  /** As wide as it is on each frame, as it opens, closes and goes with a finger: `width` is where that ends. */
  now?: SharedValue<number>;
}

/**
 * The part of the window a screen lays out in: a column of a large one, or null where it has the whole window, as on a
 * phone. What a screen sizes by its width reads `useContentWidth`, never the window's.
 */
export const AreaContext = createContext<Area | null>(null);

/** Apart from its width, which every row of the list would be drawn again for. */
export const ListContext = createContext(false);

/**
 * The least the list is wide until it has come to rest, as it opens, closes and goes with a finger. Apart too: only what
 * stands in the system's own bar reads it (`useBarWidth`).
 */
export const TightContext = createContext<number | null>(null);

/** Whether the screen is in the list's column: what it opens comes beside it, and covers nothing of it. */
export const useInList = (): boolean => useContext(ListContext);

/**
 * How wide the screen's part of the window is, what the system keeps at its sides included (the iPhone Duo's clock and
 * the bar's buttons, on its right). What a screen holds lays out in `useContentWidth`.
 */
export function useAreaWidth(): number {
  const area = useContext(AreaContext);
  const { width } = useWindowDimensions();
  return area ? area.width : width;
}

/** The same width on the UI thread, on its way too: for what is placed by a number and goes with the middle of it. */
export function useAreaNow(): SharedValue<number> {
  const width = useAreaWidth();
  const still = useSharedValue(width);
  useLayoutEffect(() => still.set(width), [still, width]);
  return useContext(AreaContext)?.now ?? still;
}

/**
 * What a sky that runs from side to side is drawn by: as wide as its part of the window ever gets, so one that opens and
 * closes under a finger is not drawn again on the way.
 */
export function useGroundWidth(): number {
  const area = useContext(AreaContext);
  const { width } = useWindowDimensions();
  return area ? (area.most ?? area.width) : width;
}

/** The width the screen lays out in: its column's inside one, the window's elsewhere, clear of the system's sides. */
export function useContentWidth(): number {
  const { left, right } = useSafeAreaInsets();
  return useAreaWidth() - left - right;
}

/** What the clock takes of the end of the bar over the screen (`clockOnBar`): over a list beside a page there is none. */
export function useClockOnBar(): number {
  const { top } = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const part = useAreaWidth();
  return useInList() && part < width ? 0 : clockOnBar(Platform.OS === "android" ? "android" : "ios", top);
}

/**
 * The width the system's bar over the screen has for what is put in it. The system lays it out again on every frame, and
 * what it has no room for, were it for one, goes into a "…" of its own: it has to fit at its narrowest.
 */
export function useBarWidth(): number {
  const { left, right } = useSafeAreaInsets();
  const part = useAreaWidth();
  const tight = useContext(TightContext) ?? part;
  return Math.min(part - useClockOnBar(), tight) - left - right;
}

/**
 * For a page whose ground runs from side to side (a sky): every pushed screen is laid out clear of the system's sides
 * (`useSideInsets`), so what holds the ground takes `out`, over them again, and what is in it takes `in`.
 */
export function useBleed() {
  const { left, right } = useSafeAreaInsets();
  return useMemo(
    () => ({ out: { marginLeft: -left, marginRight: -right }, in: { paddingLeft: left, paddingRight: right } }),
    [left, right],
  );
}

/** The margin each side of a screen's content gets on a large screen (`readableSide` of its width): 0 on a phone. */
export function useReadableSide(): number {
  return readableSide(useContentWidth());
}
