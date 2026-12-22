import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { cubicBezier } from "react-native-reanimated";
import { CHROME_MAX_SCALE, Icon, motion, PressScale, RISE_IN, TextCap, TOUCH, useReducedMotion, useTheme } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { useFieldSurface } from "@/ui/useFieldSurface";
import { DOCK_PILL_END } from "./screen/constants";

/**
 * One line over the message field, for what waits out of view: a pill on the field's own surface, as tall as a finger's
 * target and only as wide as its words. The whole pill opens what it says. `end` is something else to do there, past a
 * thin rule.
 */
export function DockPill({
  mark,
  label,
  hint,
  role = "button",
  toward = "right",
  onPress,
  end,
  children,
}: {
  /** The agent's face or a glyph, in the pill's round end. */
  mark: ReactNode;
  label: string;
  hint?: string;
  role?: "button" | "link";
  /** Where it leads: on to what waits, or up, a card out of the pill (felt, as its folding was). */
  toward?: "right" | "up";
  onPress: () => void;
  end?: ReactNode;
  /** Its words, on one line: the first gives way ("…"), the others stay whole. */
  children: ReactNode;
}) {
  const { colors } = useTheme();
  const { surface, back } = useFieldSurface(TOUCH / 2);
  const up = toward === "up";
  const press = {
    onPress,
    // A place to go has none.
    ...(up ? {} : { haptic: false }),
    fill: false,
    accessibilityRole: role,
    accessibilityLabel: label,
    accessibilityHint: hint,
  } as const;
  const words = (
    <>
      <View style={styles.mark}>{mark}</View>
      <View style={styles.words}>{children}</View>
      <View style={up ? styles.up : null}>
        <Icon name={up ? "chev" : "right"} size={14} color={colors.muted} />
      </View>
    </>
  );
  return (
    <TextCap max={CHROME_MAX_SCALE}>
      {end ? (
        <View style={[styles.pill, styles.split, surface]}>
          {back}
          <PressScale {...press} style={styles.shrink} contentStyle={styles.main}>
            {words}
          </PressScale>
          <View style={[styles.rule, { backgroundColor: colors.line2 }]} />
          {end}
        </View>
      ) : (
        <PressScale {...press} style={[styles.pill, surface]} contentStyle={styles.main}>
          {back}
          {words}
        </PressScale>
      )}
    </TextCap>
  );
}

/**
 * The pill's row over the field, from the field's left edge: the other end is for the way back to the latest messages,
 * which its words never reach. It rises into place and leaves by fading where it stood (`useLeaving`).
 */
export function DockPillRow({ leaving, children }: { leaving: boolean; children: ReactNode }) {
  const reduced = useReducedMotion();
  return (
    <Animated.View
      pointerEvents={leaving ? "none" : "box-none"}
      style={[styles.row, LEAVE, { opacity: leaving ? 0 : 1 }]}
    >
      <Animated.View entering={reduced ? undefined : RISE_IN} style={styles.shrink} pointerEvents="box-none">
        {children}
      </Animated.View>
    </Animated.View>
  );
}

const LEAVE = {
  transitionProperty: "opacity" as const,
  transitionDuration: motion.fast,
  transitionTimingFunction: cubicBezier(0.23, 1, 0.32, 1),
};

/** What the pill leads with: as far from its left end as from its top. */
export const PILL_MARK = 24;
const ROOM = (TOUCH - PILL_MARK) / 2;

const styles = StyleSheet.create({
  // The way back's place at the row's end is never the pill's (`DOCK_PILL_END`).
  row: { flexDirection: "row", marginBottom: SPACE[2], paddingRight: DOCK_PILL_END },
  shrink: { flexShrink: 1 },
  pill: { height: TOUCH, borderRadius: TOUCH / 2, borderCurve: "continuous" },
  split: { flexDirection: "row", alignItems: "center" },
  main: {
    height: TOUCH,
    borderRadius: TOUCH / 2,
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[2],
    paddingLeft: ROOM,
    paddingRight: SPACE[3],
  },
  mark: { width: PILL_MARK, height: PILL_MARK, alignItems: "center", justifyContent: "center" },
  words: { flexShrink: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: SPACE[1] },
  up: { transform: [{ rotate: "180deg" }] },
  rule: { width: StyleSheet.hairlineWidth * 2, height: 16 },
});
