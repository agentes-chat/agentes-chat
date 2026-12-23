import { formatInt } from "@agenteschat/client/lib/format";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, Text as RNText, StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { haptics } from "./haptics";
import { Pressable } from "./Pressable";
import { PAGE_X } from "./page";
import { SPACE, TOUCH } from "./rhythm";
import { rippleOf } from "./ripple";
import { SideScroll } from "./SideScroll";
import { systemText } from "./Text";
import { useTheme } from "./theme";
import { CHROME_MAX_SCALE, weights } from "./type-scale";

const ANDROID = Platform.OS === "android";
/** A word's plate, round at its ends. */
const TAB_H = 36;
/** A word's room to the plate's round ends. */
const TAB_X = SPACE[3] + SPACE[1] / 2;
/** What the plate lacks of a finger's target, above and below it. */
const SLOP = (TOUCH - TAB_H) / 2;
const WORDS = systemText("subhead", weights.medium);
const COUNT = systemText("subhead", weights.regular);

export interface QuietTab<K extends string = string> {
  key: K;
  label: string;
  /** How many it holds, after its word; nothing at zero. */
  count?: number;
}

export interface QuietTabsProps<K extends string = string> {
  /** What they choose, for screen readers ("Which chats to show"). */
  label: string;
  items: readonly QuietTab<K>[];
  value: K;
  onChange: (key: K) => void;
  /** Stays at the row's end while the words scroll under it (the list's view menu). */
  end?: ReactNode;
}

/**
 * Which part of a list shows, as words in a row over it: the words are quiet, and the one in effect stands in the ink on
 * a plate one step off the page, a single plate that slides from word to word. No outline and no check, so the row
 * reads as part of the list it heads (`Filters`' chips stand apart, as controls over a search or a screen of tools).
 */
export function QuietTabs<K extends string>({ label, items, value, onChange, end }: QuietTabsProps<K>) {
  const { colors } = useTheme();
  const { i18n } = useTranslation();
  const [boxes, setBoxes] = useState<Record<string, TabBox>>({});
  const at = boxes[value];
  return (
    <View style={styles.row}>
      <SideScroll style={styles.scroll} contentContainerStyle={styles.words}>
        <View style={styles.tabs} accessibilityRole="tablist" accessibilityLabel={label}>
          {at ? <Plate at={at} color={colors.chrome} /> : null}
          {items.map((item) => {
            const on = item.key === value;
            const count = item.count ? formatInt(i18n.language, item.count) : null;
            return (
              // The clip keeps a ripple inside the plate's round ends, the slop reaches a finger's target past it.
              <View
                key={item.key}
                hitSlop={VERTICAL_SLOP}
                style={styles.clip}
                onLayout={(e) => {
                  const { x, width } = e.nativeEvent.layout;
                  setBoxes((b) =>
                    b[item.key]?.x === x && b[item.key]?.width === width ? b : { ...b, [item.key]: { x, width } },
                  );
                }}
              >
                <Pressable
                  onPress={() => {
                    if (on) return;
                    haptics.selection();
                    onChange(item.key);
                  }}
                  accessibilityRole="tab"
                  accessibilityLabel={count ? `${item.label}, ${count}` : item.label}
                  accessibilityState={{ selected: on }}
                  hitSlop={VERTICAL_SLOP}
                  android_ripple={rippleOf(colors.ripple)}
                  style={({ pressed }) => [
                    styles.tab,
                    // Until its place is known, the word in effect holds the plate itself.
                    on && !at ? { backgroundColor: colors.chrome } : null,
                    pressed && !on && !ANDROID ? styles.pressed : null,
                  ]}
                >
                  <RNText
                    maxFontSizeMultiplier={CHROME_MAX_SCALE}
                    numberOfLines={1}
                    style={[WORDS, { color: on ? colors.ink : colors.muted }]}
                  >
                    {item.label}
                  </RNText>
                  {count ? (
                    <RNText maxFontSizeMultiplier={CHROME_MAX_SCALE} style={[COUNT, { color: colors.muted }]}>
                      {count}
                    </RNText>
                  ) : null}
                </Pressable>
              </View>
            );
          })}
        </View>
      </SideScroll>
      {end}
    </View>
  );
}

type TabBox = { x: number; width: number };

/** The one plate, under the words: it starts on its word and slides to the next one picked. */
function Plate({ at, color }: { at: TabBox; color: string }) {
  const { motion, reducedMotion } = useTheme();
  const x = useSharedValue(at.x);
  const width = useSharedValue(at.width);
  useEffect(() => {
    const timing = { duration: motion.base, easing: motion.easeOut };
    x.set(reducedMotion ? at.x : withTiming(at.x, timing));
    width.set(reducedMotion ? at.width : withTiming(at.width, timing));
  }, [at, x, width, reducedMotion, motion]);
  const place = useAnimatedStyle(() => ({ transform: [{ translateX: x.get() }], width: width.get() }));
  return <Animated.View pointerEvents="none" style={[styles.plate, { backgroundColor: color }, place]} />;
}

const VERTICAL_SLOP = { top: SLOP, bottom: SLOP };

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center" },
  // Said in full: the strip's own box says it doesn't grow (`SideScroll`), which wins over a plain `flex: 1`.
  scroll: { flexGrow: 1, flexShrink: 1, flexBasis: 0 },
  // A touch never reaches past its scroll view, so the strip holds the words' whole target.
  words: { paddingHorizontal: PAGE_X, paddingVertical: SLOP },
  tabs: { flexDirection: "row" },
  clip: { borderRadius: TAB_H / 2, overflow: "hidden" },
  tab: {
    minHeight: TAB_H,
    paddingHorizontal: TAB_X,
    borderRadius: TAB_H / 2,
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[1],
  },
  pressed: { opacity: 0.6 },
  plate: { position: "absolute", left: 0, top: 0, bottom: 0, borderRadius: TAB_H / 2 },
});
