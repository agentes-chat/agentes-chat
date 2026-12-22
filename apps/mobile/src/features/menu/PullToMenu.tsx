import { type ReactNode, useContext, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import { InSectionSheet } from "@/ui/inSectionSheet";
import { usePane } from "@/ui/pane";
import { SearchSlot } from "@/ui/searchSlot";
import { StartPullContext } from "@/ui/start-pull";
import { type MenuControl, useMenu } from "./control";
import { shelfPull, usePull } from "./usePull";

/**
 * Conversas' frame (`LargeTitleScreen`'s `frame`): the screen inside the pull that uncovers the menu. None where there
 * is no menu under it: a wide window, a pane, a section sheet.
 */
export function useMenuFrame(): ((screen: ReactNode) => ReactNode) | undefined {
  const menu = useMenu();
  const pane = usePane();
  const inSheet = useContext(InSectionSheet);
  const under = pane === null && !inSheet ? menu : null;
  return useMemo(() => (under ? (screen: ReactNode) => <Pull menu={under}>{screen}</Pull> : undefined), [under]);
}

function Pull({ menu, children }: { menu: MenuControl; children: ReactNode }) {
  // While the search at the root's foot is on, the list is the search's: a pull there is nobody's.
  const searching = useContext(SearchSlot)?.active ?? false;
  const pan = usePull(menu, { opening: true, enabled: !searching });
  const onShelves = useMemo(() => shelfPull(menu), [menu]);
  return (
    <GestureDetector gesture={pan}>
      <View collapsable={false} style={styles.fill}>
        <StartPullContext value={onShelves}>{children}</StartPullContext>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
