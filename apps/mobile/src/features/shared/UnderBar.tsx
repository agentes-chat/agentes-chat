import { HeaderHeightContext } from "expo-router/react-navigation";
import { StatusBar, type StatusBarProps } from "expo-status-bar";
import { createContext, type ReactNode, useContext, useMemo, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
// Not among the library's exports: what tells its Android toolbars that the status bar's room is taken above them.
import { EdgeInsetApplicationContext } from "react-native-screens/src/components/contexts/EdgeInsetApplicationContext";
import { needsHeaderBlur } from "@/lib/nav";
import { useTopRoom } from "../calls/bar";

/** Whether a bar is over the pages, and the status bar's room, which it takes from them. */
const Over = createContext({ up: false, status: 0 });

/** With no status bar over it, iOS 26 puts its own bar this much under the page's top. */
const LOWERED = Platform.OS === "ios" && !needsHeaderBlur(Platform.OS, Platform.Version) ? 10 : 0;

/**
 * The pages, under a bar of the app's own while there is one (a call's, the dropped connection's): they are laid out
 * below it, native bars too, as below a taller status bar. The bar itself takes the status bar's room.
 */
export function UnderBar({ bar, children }: { bar: ReactNode; children: ReactNode }) {
  const up = bar !== null;
  const insets = useSafeAreaInsets();
  const under = useMemo(() => (up ? { ...insets, top: 0 } : insets), [up, insets]);
  const edges = useContext(EdgeInsetApplicationContext);
  const taken = useMemo(() => (up ? { ...edges, topAlreadyApplied: true } : edges), [up, edges]);
  const out = useContext(Over);
  const status = out.up ? out.status : insets.top;
  const over = useMemo(() => ({ up: up || out.up, status }), [up, out.up, status]);
  return (
    <View style={styles.fill}>
      {bar}
      <View style={styles.fill}>
        <EdgeInsetApplicationContext.Provider value={taken}>
          <SafeAreaInsetsContext.Provider value={under}>
            <Over.Provider value={over}>{children}</Over.Provider>
          </SafeAreaInsetsContext.Provider>
        </EdgeInsetApplicationContext.Provider>
      </View>
    </View>
  );
}

/**
 * The height of the system's bar over a page, as the stack measures it (undefined with no stack). That comes a moment
 * after the page is laid out: with a bar of the app's arriving or leaving, the page stood that long with its top in the
 * wrong place. Here the status bar's room goes or comes back with it, and the next measure takes over. `lowered`: how
 * far under the page's top that bar starts, past the status bar's room.
 */
export function useSystemBar(): { height: number | undefined; lowered: number } {
  const measured = useContext(HeaderHeightContext);
  const { up, status } = useContext(Over);
  const [known, setKnown] = useState({ measured, up, moved: 0 });
  // A phone lying down has no status bar: nothing of its bar's place changes.
  const freed = status && status - LOWERED;
  let now = known;
  if (known.measured !== measured) now = { measured, up, moved: 0 };
  else if (known.up !== up) now = { measured, up, moved: known.moved + (up ? -freed : freed) };
  if (now !== known) setKnown(now);
  return { height: measured && measured + now.moved, lowered: up ? LOWERED : 0 };
}

/** The status bar of a page with a ground of its own, while that ground lies behind it: under a bar, the bar's does. */
export function PageStatusBar(props: StatusBarProps) {
  const covered = useTopRoom() > 0;
  return covered ? null : <StatusBar {...props} />;
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
