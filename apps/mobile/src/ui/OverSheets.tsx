import { TrueSheetOverlay } from "@lodev09/react-native-true-sheet";
import type { ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";

/**
 * What stands over every sheet: TrueSheet's overlay, a layer of its own that the library keeps above every sheet it
 * presents (the app's sheets are all TrueSheet). VoiceOver reaches it over a sheet that has buttons in its foot; over
 * one without, TrueSheet keeps VoiceOver in the sheet: what must be heard there is announced too, as a notice is.
 * Mounted only while there is something to show; touches that miss it go through to what is under it. Gestures need a
 * root of their own there (`style` places it), no larger than what it shows: on Android a touch passes through only
 * where no view of the layer is. The overlay fills the window.
 */
export function OverSheets({ children, style }: { children: ReactNode; style: StyleProp<ViewStyle> }) {
  return (
    <TrueSheetOverlay>
      <GestureHandlerRootView pointerEvents="box-none" style={style}>
        {children}
      </GestureHandlerRootView>
    </TrueSheetOverlay>
  );
}
