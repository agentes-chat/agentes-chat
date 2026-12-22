import type { ReactNode } from "react";
import { type StyleProp, StyleSheet, type ViewStyle } from "react-native";
import Animated, { cubicBezier } from "react-native-reanimated";
import { composerGlass, composerSurface } from "./field-surface";
import { Glass, liquidHere, useShown } from "./Glass";
import { os } from "./Text";
import { motion, useTheme } from "./theme";

/** Whether the message field is Liquid Glass here, and with it whatever floats beside it. */
export const useFieldGlass = () => composerGlass(liquidHere, useTheme());

/**
 * The message field's own surface for what floats beside it over a conversation (a request waiting out of view, a
 * notice). Where the iPhone has Liquid Glass it is a layer behind the content (`back`, its first child), never clipped
 * to its box: the shadow the system draws around the glass is what lifts it. Elsewhere it is the raised fill with the
 * field's edge (`surface`, on the box itself).
 *
 * What comes and goes says so (`on`): its glass comes in by itself, its words fade over it (`OnGlass`), and its box
 * only moves (`risesIn`), as the system draws no glass under an opacity.
 */
export function useFieldSurface(
  radius: number,
  on?: boolean,
): { glass: boolean; surface: ViewStyle | null; back: ReactNode } {
  const theme = useTheme();
  if (!composerGlass(liquidHere, theme))
    return { glass: false, surface: composerSurface(theme.colors, theme.fieldEdges, os), back: null };
  return {
    glass: true,
    surface: null,
    back: (
      <Glass
        liquid
        interactive={false}
        {...(on === undefined ? {} : { on })}
        style={[styles.back, { borderRadius: radius }]}
      />
    ),
  };
}

/** What stands on a glass that comes and goes (`Glass`'s `on`): it fades there by itself, on the glass's own time. */
export function OnGlass({
  on = true,
  style,
  children,
}: {
  on?: boolean;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const { reducedMotion } = useTheme();
  const shown = useShown(on);
  return (
    <Animated.View style={[style, reducedMotion ? null : FADES, { opacity: shown ? 1 : 0 }]}>{children}</Animated.View>
  );
}

const FADES = {
  transitionProperty: "opacity" as const,
  transitionDuration: motion.base,
  transitionTimingFunction: cubicBezier(0.23, 1, 0.32, 1),
};

const styles = StyleSheet.create({
  back: { ...StyleSheet.absoluteFill, pointerEvents: "none", borderCurve: "continuous", overflow: "visible" },
});
