import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { AMONG_OTHERS } from "./entrances";
import { PressScale } from "./PressScale";
import { PAGE_X } from "./page";
import { solidOver } from "./palette";
import { useReadableSide } from "./pane";
import { SPACE, TOUCH } from "./rhythm";
import { SideScroll } from "./SideScroll";
import { Text } from "./Text";
import { useTheme } from "./theme";
import { CHROME_MAX_SCALE } from "./type-scale";

/** A chip's height, and that of the one thing to do among them, a step taller. */
const CHIP = 36;
const STRONG = 40;

export interface PageChipProps {
  label: string;
  /** Before its words: a face or a mark, 22 to 24 tall. In the chip's own color when it is given as a function. */
  leading?: ReactNode | ((color: string) => ReactNode);
  /** What the page is for ("Present"), in ink: at most one of them. */
  strong?: boolean;
  /** Where it leads. With none it is a fact, and answers no finger. */
  onPress?: (() => void) | undefined;
  /** What a screen reader says, when it is more than its words. */
  said?: string | undefined;
}

/**
 * A fact under a page's title, or the one thing to do with what the page shows (ADR 0339): who is writing it now, when
 * it is for, "Present". They stand in a strip of one line (`PageChips`).
 */
export function PageChip({ label, leading, strong = false, onPress, said }: PageChipProps) {
  const { colors, reducedMotion } = useTheme();
  const color = strong ? colors.bg : colors.ink;
  const height = strong ? STRONG : CHIP;
  const look = [
    styles.chip,
    strong ? styles.strong : null,
    { height, borderRadius: height / 2, backgroundColor: strong ? colors.ink : colors.tonal },
  ];
  const inside = (
    <>
      {typeof leading === "function" ? leading(color) : leading}
      <Text
        variant="cardTitle"
        numberOfLines={1}
        maxFontSizeMultiplier={CHROME_MAX_SCALE}
        style={[styles.words, { color }]}
      >
        {label}
      </Text>
    </>
  );
  return (
    <Animated.View {...(reducedMotion ? null : AMONG_OTHERS)}>
      {onPress ? (
        <PressScale
          onPress={onPress}
          accessibilityRole="button"
          accessibilityLabel={said ?? label}
          hitSlop={{ top: (TOUCH - height) / 2, bottom: (TOUCH - height) / 2 }}
          {...(strong ? { ripple: { color: colors.bg } } : {})}
          style={{ borderRadius: height / 2 }}
          contentStyle={look}
        >
          {inside}
        </PressScale>
      ) : (
        <View accessible accessibilityRole="text" accessibilityLabel={said ?? label} style={look}>
          {inside}
        </View>
      )}
    </Animated.View>
  );
}

/** What a chip's fill reads as on its page, as one solid color: what parts faces that stand one over the other on it. */
export function useChipGround(): string {
  const { colors } = useTheme();
  return solidOver(colors.tonal, colors.bg);
}

/**
 * The chips under a page's title: one line whatever they hold, running to the page's edges, and as tall from the start
 * as with the tallest of them, so what stands under it keeps its place as people come and go. `wide`: from the page's
 * own edge on a large screen too.
 */
export function PageChips({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  const readable = useReadableSide();
  const side = wide ? PAGE_X : PAGE_X + readable;
  return (
    <SideScroll keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: side }}>
      <LayoutAnimationConfig skipEntering>
        <View collapsable={false} style={styles.strip}>
          {children}
        </View>
      </LayoutAnimationConfig>
    </SideScroll>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: SPACE[2],
    paddingStart: SPACE[2],
    paddingEnd: SPACE[3],
    borderCurve: "continuous",
  },
  strong: { paddingHorizontal: SPACE[4] },
  words: { fontWeight: "500" },
  strip: { flexDirection: "row", minHeight: STRONG, alignItems: "center", gap: SPACE[2] },
});
