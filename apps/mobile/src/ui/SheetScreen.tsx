import { useNavigation } from "expo-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ScrollView, type ScrollViewInstance, StyleSheet, View } from "react-native";
import { SheetLists } from "./Grouped";
import { SHEET_X } from "./rhythm";
import { useRouteSheetScrollable, useSheetBody } from "./Sheet";
import { SheetSurface } from "./SheetSurface";

export interface SheetScreenProps {
  children?: ReactNode;
  /** For a sheet sized to its content (`"auto"`): the sheet ends where the content does on every screen size. */
  fit?: boolean;
  /** Its lists lie plain on the sheet on iOS too (`SheetLists`' `flat`): a sheet that reads as one page. */
  flat?: boolean;
}

/**
 * The content of a route sheet (`useRouteSheetOptions`): the system draws the sheet, its grabber, the drag to dismiss
 * and the dimmed screen behind. This is the scrolling body, the sheet's own scroll view (dragging at its top edge moves
 * the sheet, the keyboard insets it), filling a sheet of fixed heights, or sized to its rows with `fit`; its padding
 * and the room between its blocks are every sheet's (`useSheetBody`), and on Android its lists lie flat on the sheet
 * from edge to edge (`SheetLists`).
 */
export function SheetScreen({ children, fit, flat = false }: SheetScreenProps) {
  const body = useSheetBody();
  const scroll = useRef<ScrollViewInstance>(null);
  useRouteSheetScrollable(scroll);
  const up = useUpOnce(fit === true);
  return (
    <SheetSurface fit={fit}>
      <ScrollView
        ref={scroll}
        style={fit ? undefined : styles.fill}
        keyboardShouldPersistTaps="handled"
        // A sheet with a field (Novo canal, Nova página): a drag down the content puts the keyboard away, as every
        // screen's scroll does.
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={body}
      >
        <SheetLists inset={SHEET_X} flat={flat}>
          {children}
        </SheetLists>
        {up ? null : <View style={styles.nudge} />}
      </ScrollView>
    </SheetSurface>
  );
}

/**
 * Whether a sheet sized to its content has come all the way up. Its point of height until then gives the sheet one
 * more measure once it is up: content that changed while it came up (a request that arrived mid-way) had left it at
 * the first height, its foot (Approve) under the screen's edge.
 */
function useUpOnce(fit: boolean) {
  const navigation = useNavigation() as unknown as { addListener: (event: string, run: () => void) => () => void };
  const [up, setUp] = useState(!fit);
  useEffect(() => (up ? undefined : navigation.addListener("sheetDidPresent", () => setUp(true))), [navigation, up]);
  return up;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  nudge: { height: 1 },
});
