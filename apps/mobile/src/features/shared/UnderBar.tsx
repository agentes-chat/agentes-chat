import { StatusBar, type StatusBarProps } from "expo-status-bar";
import { type ReactNode, useContext, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
// Not among the library's exports: what tells its Android toolbars that the status bar's room is taken above them.
import { EdgeInsetApplicationContext } from "react-native-screens/src/components/contexts/EdgeInsetApplicationContext";
import { useTopRoom } from "../calls/bar";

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
  return (
    <View style={styles.fill}>
      {bar}
      <View style={styles.fill}>
        <EdgeInsetApplicationContext.Provider value={taken}>
          <SafeAreaInsetsContext.Provider value={under}>{children}</SafeAreaInsetsContext.Provider>
        </EdgeInsetApplicationContext.Provider>
      </View>
    </View>
  );
}

/** The status bar of a page with a ground of its own, while that ground lies behind it: under a bar, the bar's does. */
export function PageStatusBar(props: StatusBarProps) {
  const covered = useTopRoom() > 0;
  return covered ? null : <StatusBar {...props} />;
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
