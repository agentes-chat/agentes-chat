import { createContext, useContext } from "react";
import { useWindowDimensions } from "react-native";
import { readableSide } from "./readable";

/** A column of a large window (ADR 0212, `features/columns`). `list`: the one the app's places stand in. */
export interface Area {
  width: number;
  list: boolean;
}

/**
 * The part of the window a screen lays out in: a column of a large one, or null where it has the whole window, as on a
 * phone. What a screen sizes by its width reads `useContentWidth`, never the window's.
 */
export const AreaContext = createContext<Area | null>(null);

/** Whether the screen is in the list's column: what it opens comes beside it, and covers nothing of it. */
export const useInList = (): boolean => useContext(AreaContext)?.list === true;

/** The width the screen lays out in: its column's inside one, the window's elsewhere. */
export function useContentWidth(): number {
  const area = useContext(AreaContext);
  const { width } = useWindowDimensions();
  return area ? area.width : width;
}

/** The margin each side of a screen's content gets on a large screen (`readableSide` of its width): 0 on a phone. */
export function useReadableSide(): number {
  return readableSide(useContentWidth());
}
