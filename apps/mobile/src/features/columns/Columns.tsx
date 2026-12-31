import { type ReactNode, useEffect, useLayoutEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { BackHandler, Keyboard, Platform, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { GestureDetector, type PanGestureConfig, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { AreaContext } from "@/ui/area";
import { activeWindowFold } from "@/ui/fold-room";
import { haptics } from "@/ui/haptics";
import { withAlpha } from "@/ui/palette";
import { useTheme } from "@/ui/theme";
import { useWide, useWindowFold } from "@/ui/WindowShape";
import { routesUp, type StackRoute } from "../links/landing";
import { PagesContext, ShapeContext } from "./context";
import { type ColumnsShape, columnsOf, routeAddress, takesWindow } from "./logic";
import { MOVES, reaches, SCRIM, travels } from "./motion";
import { columns, useListInSight } from "./store";

/** What the main stack hands whoever lays it out (its `layout`): its screens, and the stack drawn as on a phone. */
interface StackLayout {
  state: { index: number; routes: readonly StackRoute[] };
  descriptors: Readonly<Record<string, { render: () => ReactNode } | undefined>>;
  navigation: {
    dispatch: (action: { type: string; payload: object }) => void;
    isFocused: () => boolean;
    getState: () => { routeNames: readonly string[] };
  };
  children: ReactNode;
}

const TABS = "(tabs)";
const ANDROID = Platform.OS === "android";
/** Where a finger pulls the list back from: the page's own margin, clear of what stands in it. */
const EDGE = 16;

/**
 * The app's stack on a large window (ADR 0212: the iPhone Duo open, a tablet): the places in a column on the left, the
 * very screens a phone has under its pages, and the page opened from them beside it. Where there is no room for both,
 * the page has the whole window and the list comes over it. On a phone the stack is drawn as it is.
 *
 * The page's own stack keeps its place in the tree whatever the window does, so opening, folding or turning the device
 * leaves what is open there as it was: its scroll, what is being typed. The places are drawn again in the column.
 */
export function Columns({ state, descriptors, navigation, children }: StackLayout) {
  const wide = useWide();
  const { width } = useWindowDimensions();
  const { left, right } = useSafeAreaInsets();
  const fold = activeWindowFold(useWindowFold());
  const window = useMemo(() => columnsOf({ wide, width, left, right, fold }), [wide, width, left, right, fold]);
  const routes = routesUp(state);
  const tabs = routes[0]?.name === TABS ? routes[0] : undefined;
  // A stack with no places under it (a link's first moment) is a phone's.
  const shape = tabs ? window : ONE;
  const page = tabs ? routes[1] : undefined;
  const whole = takesWindow(routes.at(-1)?.name);
  const { kind } = shape;
  useLayoutEffect(() => columns.window(kind), [kind]);
  useLayoutEffect(() => {
    columns.opened({
      page: page ? { address: routeAddress(page), key: page.key } : null,
      above: routes.slice(2).map((r) => r.key),
      whole,
    });
  });
  useLayoutEffect(() => columns.stands(navigation), [navigation]);
  usePicked(routes, navigation);
  const list = kind === "one" ? null : (tabs && descriptors[tabs.key]?.render()) || null;
  return (
    <ShapeContext.Provider value={shape.kind === "one" ? null : shape}>
      <Pages shape={shape} open={page !== undefined}>
        {children}
      </Pages>
      {shape.kind === "one" ? null : (
        <List shape={shape} open={page !== undefined} pulls={routes.length === 2 && !whole}>
          {list}
        </List>
      )}
    </ShapeContext.Provider>
  );
}

const ONE: ColumnsShape = { kind: "one" };

/**
 * What was picked in the list takes the place of what was open: whatever stood between it and the places goes, with
 * nobody seeing it, and the list over the page leaves.
 */
function usePicked(routes: readonly StackRoute[], navigation: StackLayout["navigation"]) {
  const top = routes.at(-1)?.key;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each screen that comes to the top
  useLayoutEffect(() => {
    if (routes.length < 2 || !columns.fromList()) return;
    columns.leave();
    if (routes.length > 2)
      navigation.dispatch({ type: "RESET", payload: { index: 1, routes: [routes[0], routes.at(-1)] } });
  }, [top]);
}

/** Which side hears a press: the one a finger landed on, or TalkBack's, which no finger makes. */
const heard = (side: "list" | "page") => {
  const touched = () => columns.touched(side);
  return { onTouchStart: touched, onClickCapture: touched };
};
const IN_LIST = heard("list");
const IN_PAGE = heard("page");

/**
 * The page's side: the stack, over the whole window or what the list leaves of it. The list called or put away beside
 * it gives it its new width at once, under the list as it moves: nothing is laid out again on the way.
 */
function Pages({ shape, open, children }: { shape: ColumnsShape; open: boolean; children: ReactNode }) {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const inSight = useListInSight();
  const start = shape.kind === "beside" && inSight ? shape.list + shape.gap : 0;
  const area = useMemo(() => (start > 0 ? { width: width - start, list: false } : null), [start, width]);
  const around = useMemo(() => (start > 0 ? { ...insets, left: 0 } : insets), [start, insets]);
  // What stands under the list over it is out of reach, and of a screen reader's.
  const under = shape.kind === "over" && open && inSight;
  return (
    <View
      collapsable={false}
      style={[styles.side, styles.end, { left: start }]}
      {...(shape.kind === "one" ? null : IN_PAGE)}
      accessibilityElementsHidden={under}
      importantForAccessibility={under ? "no-hide-descendants" : "auto"}
    >
      <PagesContext.Provider value={shape.kind !== "one"}>
        <AreaContext.Provider value={area}>
          <SafeAreaInsetsContext.Provider value={around}>{children}</SafeAreaInsetsContext.Provider>
        </AreaContext.Provider>
      </PagesContext.Provider>
    </View>
  );
}

/** The places' column, what darkens the page under it where it stands over one, and the pull at the page's edge. */
function List({
  shape,
  open,
  pulls,
  children,
}: {
  shape: Exclude<ColumnsShape, { kind: "one" }>;
  open: boolean;
  /** The page has nothing over it: a finger from its edge calls the list. Over what it opened, that is the way back. */
  pulls: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { colors, scheme, reducedMotion } = useTheme();
  const insets = useSafeAreaInsets();
  const inSight = useListInSight();
  const size = shape.list;
  const over = shape.kind === "over" && open;
  const at = useSharedValue(inSight ? 1 : 0);
  useEffect(() => {
    const to = inSight ? 1 : 0;
    at.set(reducedMotion ? to : withTiming(to, MOVES));
  }, [inSight, reducedMotion, at]);
  // Called over what is being typed, the keyboard goes: it would stand over the list's own foot.
  useEffect(() => {
    if (!over || !inSight) return;
    Keyboard.dismiss();
    if (!ANDROID) return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      columns.show(false);
      return true;
    });
    return () => back.remove();
  }, [over, inSight]);
  const around = useMemo(() => ({ ...insets, right: 0 }), [insets]);
  const area = useMemo(() => ({ width: size, list: true }), [size]);
  const slides = useAnimatedStyle(() => ({ transform: [{ translateX: (at.get() - 1) * size }] }), [size]);
  const dims = useAnimatedStyle(() => ({ opacity: at.get() }));
  const closes = usePanGesture(usePull(at, size, false, over && inSight));
  const calls = usePanGesture(usePull(at, size, true, pulls && !inSight));
  const dark = scheme === "dark";
  // Parted at a fold, nothing else has to say where the list ends.
  const line = !over && !(shape.kind === "beside" && shape.gap > 0);
  return (
    <>
      {over ? (
        <GestureDetector gesture={closes}>
          <Animated.View
            style={[StyleSheet.absoluteFill, { backgroundColor: dark ? SCRIM.dark : SCRIM.light }, dims]}
            pointerEvents={inSight ? "auto" : "none"}
          >
            <Pressable
              style={styles.fill}
              onPress={() => {
                haptics.light();
                columns.show(false);
              }}
              accessibilityRole="button"
              accessibilityLabel={t("mobile.columns.hide")}
              accessibilityElementsHidden={!inSight}
              importantForAccessibility={inSight ? "auto" : "no-hide-descendants"}
            />
          </Animated.View>
        </GestureDetector>
      ) : null}
      {pulls && !inSight && !ANDROID ? (
        <GestureDetector gesture={calls}>
          <View style={[styles.side, { width: insets.left + EDGE, top: insets.top }]} />
        </GestureDetector>
      ) : null}
      <Animated.View
        style={[styles.side, { width: size }, slides]}
        pointerEvents={inSight ? "auto" : "none"}
        accessibilityElementsHidden={!inSight}
        importantForAccessibility={inSight ? "auto" : "no-hide-descendants"}
        onAccessibilityEscape={() => columns.leave()}
        {...IN_LIST}
      >
        <View collapsable={false} style={[styles.column, { backgroundColor: colors.bg }, over ? styles.floats : null]}>
          <AreaContext.Provider value={area}>
            <SafeAreaInsetsContext.Provider value={around}>{children}</SafeAreaInsetsContext.Provider>
          </AreaContext.Provider>
          {line ? <View pointerEvents="none" style={[styles.line, { backgroundColor: colors.separator }]} /> : null}
          {over ? (
            <View
              pointerEvents="none"
              style={[styles.floats, styles.edge, { borderColor: withAlpha(colors.ink, dark ? 0.22 : 0.1) }]}
            />
          ) : null}
        </View>
      </Animated.View>
    </>
  );
}

/** The finger that calls the list (from the page's edge) or puts it away (beside it), point for point under it. */
function usePull(at: SharedValue<number>, size: number, calls: boolean, enabled: boolean): PanGestureConfig {
  const from = useSharedValue(0);
  return useMemo(
    () => ({
      enabled,
      activeOffsetX: calls ? [-1e6, 8] : [-12, 1e6],
      failOffsetX: calls ? [-8, 1e6] : [-1e6, 12],
      failOffsetY: [-14, 14],
      onActivate: () => {
        "worklet";
        from.set(at.get());
      },
      onUpdate: (e) => {
        "worklet";
        at.set(travels(from.get(), e.translationX, size));
      },
      onDeactivate: (e) => {
        "worklet";
        const goes = !e.canceled && reaches(at.get(), e.velocityX, size, calls);
        const to = goes === calls ? 1 : 0;
        at.set(withSpring(to, { duration: 340, dampingRatio: 1, velocity: e.velocityX / size }));
        if (goes) scheduleOnRN(columns.show, calls);
      },
    }),
    [enabled, calls, size, at, from],
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  side: { position: "absolute", top: 0, bottom: 0, left: 0 },
  end: { right: 0 },
  column: { flex: 1, overflow: "hidden" },
  // Over what it holds, never a border: that took a third of a point, and two cards of half its width stood in one row
  // each.
  line: { position: "absolute", top: 0, bottom: 0, right: 0, width: StyleSheet.hairlineWidth },
  // Over a page, a panel of its own: its corners at the page are Material's largest container's, as the menu's home.
  floats: { borderTopRightRadius: 28, borderBottomRightRadius: 28, borderCurve: "continuous" },
  // Its edge, as the menu draws the home's: in the dark the page under it is as black as the list.
  edge: { position: "absolute", top: 0, bottom: 0, left: -1, right: 0, borderWidth: StyleSheet.hairlineWidth },
});
