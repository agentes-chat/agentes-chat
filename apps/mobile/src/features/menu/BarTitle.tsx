import { type ReactNode, useContext } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle } from "react-native-reanimated";
import { FADE_OUT, Icon, PAGE_X, POP_IN, PressScale, useTheme } from "@/ui";
import { TightContext, useAreaNow, useAreaWidth, useBarEnd, useBarSides, useInList } from "@/ui/area";
import { photoRoom } from "@/ui/bar-size";
import { router } from "@/ui/navigation";
import { SPACE, TOUCH } from "@/ui/rhythm";
import { systemText } from "@/ui/Text";
import { scaleMetrics, weights } from "@/ui/type-scale";
import { useAfterLaunch } from "../launch/after-launch";
import { useWorkspacesAcross } from "../me/WorkspacesPages";
import { useMenu } from "./control";
import { TITLE, titleScale } from "./logic";

const ANDROID = Platform.OS === "android";
/** The menu's glyph: its box, and the air its drawing leaves at the box's side. */
export const GLYPH = 24;
const GLYPH_AIR = 4;
/** What waits past the menu's glyph, or past the title's arrow: a dot as the lists' own. */
const DOT = 8;
/**
 * The air before what ends the bar. An iPhone wants some 16 points between the box of what starts a bar and that of what
 * ends it, or it puts both away in a "…" of its own, which opens nothing.
 */
const AIR = ANDROID ? 4 : 18;
/** The hold that opens the workspaces as a sheet (ADR 0154). */
const HOLD_MS = 350;

const LARGE = systemText("title1", weights.bold);
/** A place's name in its bar: a step under a large title, as a mark beside it is a step under a row's picture. */
export const BAR_NAME = { ...LARGE, ...scaleMetrics(LARGE.fontSize ?? 28, LARGE.lineHeight ?? 34, TITLE.size) };

/** What leads the name: the glyph's box but the air at its side, and the gap after it. */
const LEAD = GLYPH - GLYPH_AIR + SPACE[3];

/**
 * How wide what names the bar may be (`bar`: from over the list's pictures to the air before what ends it, `end` wide,
 * you unless said) and the name in it after what leads it (`BarName`), laid out at its whole size and drawn as small as
 * a narrow list has it: it is given as many letters as fit then.
 */
export function useBarRoom({ end, led = true }: { end?: number; led?: boolean } = {}) {
  const width = useAreaWidth();
  const least = Math.min(width, useContext(TightContext) ?? width);
  const { at, kept } = useBarEnd();
  const bar = at - PAGE_X - AIR - (end ?? (ANDROID ? TOUCH : photoRoom(kept).width));
  return { bar, name: (bar - (led ? LEAD : 0)) / titleScale(0, useInList() ? least : undefined) };
}

/** What names the bar starts over the list's pictures, whatever the bar keeps at its side. */
export function useBarStart() {
  const sides = useBarSides();
  return useAnimatedStyle(() => ({ marginLeft: PAGE_X - sides.get().start }));
}

/** A place's name and what goes with it: they fold together, as the list goes under the bar and in a narrow list. */
export function BarName({ y, room, children }: { y: SharedValue<number>; room: number; children: ReactNode }) {
  const inList = useInList();
  const now = useAreaNow();
  const folds = useAnimatedStyle(
    () => ({ transform: [{ scale: titleScale(y.get(), inList ? now.get() : undefined) }] }),
    [inList],
  );
  return <Animated.View style={[barTitle.place, { maxWidth: room }, folds]}>{children}</Animated.View>;
}

const openWorkspaces = () => router.push("/workspaces-sheet");

/** Whether something is unread in a workspace the menu leads to; asked once the launch is over. */
export const useUnreadElsewhere = () => useWorkspacesAcross(useAfterLaunch()).elsewhere > 0;

/** The dot that says so, its middle on the upper right corner of the glyph's box, clear of the drawing. */
export function UnreadDot() {
  const { colors } = useTheme();
  return <Animated.View entering={POP_IN} exiting={FADE_OUT} style={[barTitle.dot, { backgroundColor: colors.ink }]} />;
}

/**
 * What names a place in its own bar, at its start (`LargeTitleScreen`'s `barTitle`): the glyph of the menu under the
 * app (ADR 0035, addendum of 2026-12-22), which the title opens, then the place's name. The menu is at the screen's
 * left, so its glyph stands there. Held, it opens the workspaces as a sheet. As the list goes under the bar the name
 * folds to about the size of a bar's own title; the glyph keeps its size and its place on every one of them. A dot over
 * the glyph says that something is unread in a workspace it leads to.
 */
export function BarTitle({
  y,
  said,
  children,
}: {
  y: SharedValue<number>;
  /** What a screen reader calls it. */
  said: string;
  /** The place's name, and what goes with it: they fold together. */
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const menu = useMenu();
  const elsewhere = useUnreadElsewhere();
  const room = useBarRoom({ led: menu !== null });
  const starts = useBarStart();
  const name = (
    <BarName y={y} room={room.name}>
      {children}
    </BarName>
  );
  // Outside the tabs there is no menu: it is only read.
  if (!menu)
    return (
      <Animated.View
        accessibilityRole="header"
        accessibilityLabel={said}
        style={[barTitle.press, barTitle.row, { maxWidth: room.bar }, starts]}
      >
        {name}
      </Animated.View>
    );
  return (
    <PressScale
      fill={false}
      onPress={menu.open}
      onLongPress={openWorkspaces}
      delayLongPress={HOLD_MS}
      accessibilityRole="button"
      accessibilityLabel={[said, t("mobile.menu.title"), ...(elsewhere ? [t("mobile.menu.unreadElsewhere")] : [])].join(
        ", ",
      )}
      accessibilityHint={t("mobile.me.workspacesHoldHint")}
      style={[barTitle.press, { maxWidth: room.bar }, starts]}
    >
      <View style={barTitle.row}>
        <View style={barTitle.glyph}>
          <Icon name="menu" size={GLYPH} color={colors.ink} />
          {elsewhere ? <UnreadDot /> : null}
        </View>
        {name}
      </View>
    </PressScale>
  );
}

/** Where the glyph and the name stand in the bar, the same whoever leads it. */
export const barTitle = StyleSheet.create({
  press: { borderRadius: SPACE[3] },
  row: { minHeight: TOUCH, flexDirection: "row", alignItems: "center", gap: SPACE[3] },
  // Its lines, not its box, stand over the list's pictures.
  glyph: { marginLeft: -GLYPH_AIR },
  place: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[3],
    // The dot's half past an arrow: Android's press cuts what stands out of it.
    paddingRight: DOT / 2,
    transformOrigin: "left center",
  },
  dot: { position: "absolute", top: 0, right: -DOT / 2, width: DOT, height: DOT, borderRadius: DOT / 2 },
});
