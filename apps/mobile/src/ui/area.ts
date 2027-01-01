import { createContext, useContext, useMemo } from "react";
import { useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { readableSide } from "./readable";

/** A column of a large window (ADR 0212, `features/columns`). */
export interface Area {
  width: number;
  /** As wide as it gets while it is there (the list, whole until something is opened beside it). */
  most?: number;
}

/**
 * The part of the window a screen lays out in: a column of a large one, or null where it has the whole window, as on a
 * phone. What a screen sizes by its width reads `useContentWidth`, never the window's.
 */
export const AreaContext = createContext<Area | null>(null);

/** Apart from its width, which every row of the list would be drawn again for. */
export const ListContext = createContext(false);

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
