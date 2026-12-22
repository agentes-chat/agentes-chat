import type { ReactNode } from "react";
import { StyleSheet, type ViewStyle } from "react-native";
import { composerGlass, composerSurface } from "./field-surface";
import { Glass, liquidHere } from "./Glass";
import { os } from "./Text";
import { useTheme } from "./theme";

/**
 * The message field's own surface for what floats beside it over a conversation (a request waiting out of view, a
 * notice). Where the iPhone has Liquid Glass it is a layer behind the content (`back`, its first child), never clipped
 * to its box: the shadow the system draws around the glass is what lifts it. Elsewhere it is the raised fill with the
 * field's edge (`surface`, on the box itself).
 */
export function useFieldSurface(radius: number): { glass: boolean; surface: ViewStyle | null; back: ReactNode } {
  const theme = useTheme();
  if (!composerGlass(liquidHere, theme))
    return { glass: false, surface: composerSurface(theme.colors, theme.fieldEdges, os), back: null };
  return {
    glass: true,
    surface: null,
    back: <Glass liquid interactive={false} style={[styles.back, { borderRadius: radius }]} />,
  };
}

const styles = StyleSheet.create({
  back: { ...StyleSheet.absoluteFill, pointerEvents: "none", borderCurve: "continuous", overflow: "visible" },
});
