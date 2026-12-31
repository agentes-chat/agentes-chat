import { useMemo } from "react";
import { useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { activeWindowFold } from "@/ui/fold-room";
import { useWide, useWindowFold } from "@/ui/WindowShape";
import { type ColumnsShape, columnsOf, listInSight, pageStart } from "./logic";
import { useColumns } from "./store";

/** How the list and the page share the window (`columnsOf`), read outside both, where the window's own sides are. */
export function useWindowColumns(): ColumnsShape {
  const wide = useWide();
  const { width } = useWindowDimensions();
  const { left, right } = useSafeAreaInsets();
  const fold = activeWindowFold(useWindowFold());
  return useMemo(() => columnsOf({ wide, width, left, right, fold }), [wide, width, left, right, fold]);
}

/** Where the page starts in the window now, for what floats over the whole app and is the page's. */
export function usePageStart(): number {
  const window = useWindowColumns();
  const beside = useColumns((now) => now.kind === "beside" && listInSight(now));
  return beside ? pageStart(window) : 0;
}
