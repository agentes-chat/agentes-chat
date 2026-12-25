import { HeaderHeightContext } from "expo-router/react-navigation";
import { type ReactNode, useContext, useMemo } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { progress } from "@/lib/parallax";
import { type HeaderAction, PAGE_X, PageChips, Text, useReducedMotion } from "@/ui";
import { CoverBarBackdrop, useCoverScroll } from "@/ui/cover";
import { useReadableSide } from "@/ui/pane";
import { SPACE } from "@/ui/rhythm";
import { PushedHeader } from "./parts";

const IOS = Platform.OS === "ios";
/** The bar's height where no stack measures one (a peek, which has no bar): the iPhone's. */
const PEEK_BAR = 44;
/** Under the bar, over the title. */
const TOP = SPACE[2];
/** Over how many points the bar takes the title, and how far under its place it comes from. */
const TAKES = 24;
const FROM_UNDER = 6;
/** Over how many points the bar takes its ground, once something is under it. */
const GROUND = 12;

/** What the parts of a page share: the title among its words, and the bar that says it once that one is gone. */
export interface Paper {
  /** How far the page is scrolled, in points from its top. */
  y: SharedValue<number>;
  /** Where the bar ends: the content starts at the screen's own top, under it. */
  bar: number;
  /** How far the page goes for its title to be under the bar whole. 0 until it is laid out. */
  gone: SharedValue<number>;
}

/**
 * A page (ADR 0339): the way back and at most two buttons over it, its title large among its own words with its facts
 * under it (`PaperHead`), said small in the bar once it went under it (`PaperBar`), and one glass at its foot (`Dock`).
 * What it holds scrolls its own way (a page's words, a list, a grid), so these are its parts: the scroll view takes
 * `onScroll` and starts with the head, the bar and the glass stand after it.
 */
export function usePaper() {
  const insets = useSafeAreaInsets();
  // The stack's own measure (Android's toolbar is taller than iOS's bar, a pane's bar is its own), read without
  // `useHeaderHeight`, which throws where no stack's header is.
  const bar = useContext(HeaderHeightContext) || insets.top + PEEK_BAR;
  const { y, onScroll } = useCoverScroll();
  const gone = useSharedValue(0);
  const paper = useMemo<Paper>(() => ({ y, bar, gone }), [y, bar, gone]);
  return { paper, onScroll };
}

/** The page's title and its facts (`PageChip`), at the top of what scrolls. */
export function PaperHead({ paper, title, chips }: { paper: Paper; title: string; chips?: ReactNode }) {
  const side = PAGE_X + useReadableSide();
  const { bar, gone } = paper;
  return (
    <View style={{ paddingTop: bar + TOP }}>
      <View
        style={{ paddingHorizontal: side }}
        onLayout={({ nativeEvent: { layout } }) => gone.set(layout.y + layout.height - bar)}
      >
        <Text variant="display2" accessibilityRole="header">
          {title}
        </Text>
      </View>
      {chips ? (
        <View style={styles.chips}>
          <PageChips>{chips}</PageChips>
        </View>
      ) : null}
    </View>
  );
}

/**
 * The page's bar: the way back, its buttons, its title once the large one is under it, and the ground it takes when
 * something scrolls there (the system's own on iOS 26). `always`: a page whose content has no title of its own (a
 * drawing that runs to the screen's edges) says it here from the start.
 */
export function PaperBar({
  paper,
  title,
  actions,
  always = false,
}: {
  paper: Paper;
  title: string;
  actions?: HeaderAction[] | undefined;
  always?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const { y, bar, gone } = paper;
  // The system centres its own words, and gives them all the room between its buttons.
  const system = always && IOS;
  const said = useAnimatedStyle(() => {
    const end = gone.get();
    const k = always ? 1 : end > 0 ? progress(y.get(), end - TAKES, end) : 0;
    return { opacity: k, transform: [{ translateY: reduced ? 0 : (1 - k) * FROM_UNDER }] };
  }, [y, gone, always, reduced]);
  const end = endRoom(actions?.length ?? 0);
  return (
    <>
      {always ? null : <CoverBarBackdrop y={y} from={0} to={GROUND} height={bar} />}
      {system ? null : (
        <Animated.View
          pointerEvents="none"
          // Said once, by the large title. On a page with none, here.
          accessibilityElementsHidden={!always}
          importantForAccessibility={always ? "auto" : "no-hide-descendants"}
          style={[styles.small, { top: insets.top, height: bar - insets.top }, said]}
        >
          <View style={[styles.before, IOS ? { flexBasis: end, flexGrow: 1 } : null]} />
          <Text
            variant="title"
            numberOfLines={1}
            maxFontSizeMultiplier={1.2}
            {...(always ? { accessibilityRole: "header" as const } : {})}
            style={styles.words}
          >
            {title}
          </Text>
          <View style={{ flexBasis: end, flexGrow: 1, flexShrink: 0 }} />
        </Animated.View>
      )}
      <PushedHeader title={system ? title : ""} plate solid={false} {...(actions ? { actions } : {})} />
    </>
  );
}

/** What the bar's buttons take at its end, with the air before them. */
const endRoom = (buttons: number) => (IOS ? 24 + 44 * Math.max(1, buttons) : 12 + 48 * buttons);
/** What the way back takes at its start. */
const BACK_ROOM = IOS ? 72 : 64;

const styles = StyleSheet.create({
  chips: { marginTop: SPACE[4] },
  small: { position: "absolute", left: 0, right: 0, flexDirection: "row", alignItems: "center" },
  // On the iPhone the title stands in the bar's middle while it fits there, then gives up the room before it first.
  before: { flexBasis: BACK_ROOM, minWidth: BACK_ROOM, flexShrink: 1000 },
  words: { flexShrink: 1 },
});
