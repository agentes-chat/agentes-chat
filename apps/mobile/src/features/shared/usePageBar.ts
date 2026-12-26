import { HeaderHeightContext } from "expo-router/react-navigation";
import { useContext, useMemo } from "react";
import { Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { needsHeaderBlur } from "@/lib/nav";
import { usePane } from "@/ui/pane";

/** The bar's height where no stack measures one (a peek, which has no bar): the iPhone's. */
const PEEK_BAR = 44;
/** iOS 26's bar goes on for this much under its buttons. */
const UNDER_BUTTONS = Platform.OS === "ios" && !needsHeaderBlur(Platform.OS, Platform.Version) ? 10 : 0;

/**
 * The bar over a page that runs under it: where it ends (`bar`), and the line its buttons stand on (`row`), for a small
 * title the page draws there itself.
 */
export function usePageBar(): { bar: number; row: { top: number; height: number } } {
  const { top } = useSafeAreaInsets();
  // The stack's own measure (Android's toolbar is taller than iOS's bar, a pane's bar is its own), read without
  // `useHeaderHeight`, which throws where no stack's header is.
  const measured = useContext(HeaderHeightContext);
  const inPane = usePane() !== null;
  const bar = measured || top + PEEK_BAR;
  const under = measured && !inPane ? UNDER_BUTTONS : 0;
  return useMemo(() => ({ bar, row: { top, height: bar - top - under } }), [bar, top, under]);
}
