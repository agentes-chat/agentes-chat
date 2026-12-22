import { type NativeStackNavigationOptions, Stack, useIsFocused } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { type LayoutChangeEvent, Platform, type ScrollEvent, StyleSheet, View } from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, {
  type AnimatedRef,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { frameClock } from "@/agent/clock";
import { LivePause, useStillWhileScrolling } from "@/agent/live";
import { BarFade } from "./BarFade";
import { BAR_FADE } from "./bar-fade";
import { CoverBarBackdrop, CoverParallax, FadingHeaderTitle, useScrollFade } from "./cover";
import { chatScrollAnchor } from "./EdgeBlur";
import { type HeaderAction, useHeaderActionOptions } from "./headerActions";
import { InSectionSheet } from "./inSectionSheet";
import { LargeTitleHead, useLargeTitleScroll } from "./LargeTitleHead";
import { useScrollUnderPushedOptions } from "./navigation";
import { PULL_TINT, PullOrbit } from "./PullOrbit";
import { ReadableColumn, usePane, usePaneHeader } from "./pane";
import { RefreshControl } from "./RefreshControl";
import { SCREEN_X } from "./rhythm";
import { SearchSwap } from "./SearchSwap";
import { pullWhileSearching } from "./search-swap";
import { SearchSlot, type SearchSlotBar, type SearchSlotValue } from "./searchSlot";
import { closeWaitingRows } from "./swipe-open";
import { FootFollow, FootGround } from "./TabFoot";
import { os, Text } from "./Text";
import { ToolbarFade } from "./ToolbarFade";
import { TabFoot, useCovered } from "./tab-foot";
import { useTheme } from "./theme";
import { titleFold } from "./title-snap";

/** A pull to refresh: whether it is reloading, and what a pull does (`usePullRefresh`). */
export interface PullRefresh {
  refreshing: boolean;
  onRefresh: () => void;
}

export interface LargeTitleScreenProps {
  title: string;
  /** A line under the large title (it scrolls with the content). */
  subtitle?: string;
  /** Buttons in the bar (native bar buttons on iOS). */
  actions?: HeaderAction[];
  /** The bar's leading item (the X that ends a choice). */
  left?: ReactNode;
  /** The bar's last item, past `actions` (you, `useTabHeader`). */
  tail?: ReactNode;
  /** Native buttons on the bar's leading side (iOS). */
  leftActions?: HeaderAction[];
  /** Under the large title, scrolling with it (Conversas: the greeting and what changed). */
  below?: ReactNode;
  /**
   * The large title drawn in the content rather than the system's (iOS), for art standing behind the bar and the
   * title that scrolls along with them (`backdrop`: Conversas' sky). Android always draws it: its bar has none.
   */
  drawnTitle?: boolean;
  /**
   * What stands as the title in the bar itself, at its start, handed the list's scroll (Conversas: the workspace's name,
   * which folds as the list goes under it): no large title stands under the bar then, and `below` comes first. `title` is
   * still what the way back and a screen reader say. Used with `drawnTitle`, in place of `left`.
   */
  barTitle?: (y: SharedValue<number>) => ReactNode;
  /** Art behind the clear bar, the large title and `below`, with `drawnTitle` (Conversas: the sky). */
  backdrop?: ReactNode;
  children?: ReactNode;
  /**
   * Pull to refresh. Under the system's large title, the system's wheel (as on the pushed screens); where the title is
   * drawn, the pixel orbit in the gap a pull-down opens, the wheel hidden on iOS (`PullOrbit`). While a search at the
   * root's foot shows its content in the list, a pull asks for the search's results instead (`SearchSlot`). In a
   * section sheet there is none (`RefreshControl`): a drag down from the list's top moves the sheet.
   */
  pull?: PullRefresh;
  /** Room under the content (default 24; the system already keeps content clear of the tab bar). */
  bottomInset?: number;
  /** The person starts scrolling the list (Conversas closes its open "Esperando você" card). */
  onScrollBeginDrag?: () => void;
  /** The list came to rest after a scroll (let go without a glide, or at the glide's end): the Drive's cards look. */
  onScrollEnd?: () => void;
  /**
   * The end of what the list holds comes near (`NEAR_END`): told once for each length it has, so a list that grows by a
   * few rows there (Conversas) is asked again at its new end. Used with `drawnTitle`.
   */
  onNearEnd?: () => void;
  /**
   * Drawn fixed over the screen's foot, under the bar's band and the tab foot, never scrolling: what shows as the list
   * is pulled past its end (Conversas: the team peeking up from behind the tab bar), handed the list's scroll view to
   * read the pull from on the UI thread. Used with `drawnTitle`.
   */
  pastEnd?: (scroll: AnimatedRef<Animated.ScrollView>) => ReactNode;
  /**
   * The grouped gray background (settings-like screens) with white cards on it; the tabs, lists and chat
   * stay on the plain (white, in light) background.
   */
  grouped?: boolean;
  /**
   * The large title folded away and the bar's own title in its place (a search field under it took the focus, as
   * the system's search bar rises into the navigation); content that should slide up with it carries a
   * `LinearTransition` layout.
   */
  collapsed?: boolean;
  /**
   * Wraps the whole screen in views of the caller's (Conversas: the pull that uncovers the menu, `features/menu`). They
   * hold the screen as their first child, so the scroll view still leads the chain of first views the system follows.
   */
  frame?: ((screen: ReactNode) => ReactNode) | undefined;
}

/**
 * A tab's root screen (Conversas, Drive, Agentes, Caixa, Buscar). On iOS the large title is the system's, as on
 * the pushed screens (`PushedLargeTitle`): it folds into the bar as the list scrolls and the bar takes the system's
 * material over what passes under it, so the title and the buttons always read. Where art stands behind the bar
 * (`drawnTitle`), and on Android, the title is drawn in the content instead. Agents inside stop moving while the
 * screen is not showing.
 *
 * On both paths the scroll view is the screen's first view, and what stands at its foot comes after it: the system
 * finds the list there for the bar at the top. A root that carries the iPhone's bottom toolbar (`features/dock`) lays a
 * light fade over the list's foot under it (`ToolbarFade`), where iOS 26 drew no soft edge of its own.
 */
export function LargeTitleScreen(own: LargeTitleScreenProps) {
  // A pane has no navigation bar to hold the system's large title (ADR 0212): there it is always drawn.
  const pane = usePane();
  // A search on at a tab root's foot (`SearchSlot`) answers here, in the root's own list (`SearchSwap`).
  const slot = useContext(SearchSlot);
  // A frame draws the same screen inside it (`frame`).
  const { frame, ...bare } = own;
  if (frame) return frame(<LargeTitleScreen {...bare} />);
  const base = pane ? { ...own, drawnTitle: true } : own;
  // While the search's content is in view, a pull asks for the search's again and what the root draws past the list's
  // end steps aside. The list keeps its refresh control (`pullWhileSearching`): one taken away remounts its content.
  const props: ScreenProps = slot?.active
    ? { ...base, slot, pull: pullWhileSearching(base.pull, slot.pull), pastEnd: undefined }
    : { ...base, slot };
  return IOS && !props.drawnTitle ? <SystemTitleScreen {...props} /> : <DrawnTitleScreen {...props} />;
}

/** A tab root's props, and the search at its foot when it has one (the iPhone's toolbar, `SearchSlot`). */
type ScreenProps = LargeTitleScreenProps & { slot: SearchSlotValue | null };

/**
 * The bar's items while a search at the root's foot is on (`SearchSlotBar`): its close alone, at the leading side, in
 * place of the root's buttons and mark. Null: the screen's own.
 */
function searchItems(search: SearchSlotBar | null) {
  return search ? { leftActions: [search.close] } : null;
}

/**
 * The list's drag and glide handlers that hold the idle faces still while it moves, as a conversation's do
 * (`useStillWhileScrolling`: their frames share the thread that places the rows; an agent at work keeps moving): a
 * drag or a glide holds them, its end lets them go. Each also runs the screen's own handler for that event (`then`),
 * and either end the screen's `onScrollEnd`, as the pushed screens' large title does (`PushedLargeTitle`).
 */
function useStillList(then: {
  onScrollBeginDrag?: (() => void) | undefined;
  onScrollEndDrag?: ((e: ScrollEvent) => void) | undefined;
  onMomentumScrollEnd?: ((e: ScrollEvent) => void) | undefined;
  onScrollEnd?: (() => void) | undefined;
}) {
  const { hold, settle } = useStillWhileScrolling();
  const {
    onScrollBeginDrag: began,
    onScrollEndDrag: dragEnded,
    onMomentumScrollEnd: glideEnded,
    onScrollEnd: ended,
  } = then;
  const onScrollBeginDrag = useCallback(() => {
    hold();
    closeWaitingRows();
    began?.();
  }, [hold, began]);
  const onScrollEndDrag = useCallback(
    (e: ScrollEvent) => {
      settle();
      dragEnded?.(e);
      ended?.();
    },
    [settle, dragEnded, ended],
  );
  const onMomentumScrollEnd = useCallback(
    (e: ScrollEvent) => {
      settle();
      glideEnded?.(e);
      ended?.();
    },
    [settle, glideEnded, ended],
  );
  return { onScrollBeginDrag, onScrollEndDrag, onMomentumScrollBegin: hold, onMomentumScrollEnd };
}

/**
 * The system's large title over the tab's scroll view, set up as the pushed screens': the system's bar (the tab
 * stacks' clear one is for a drawn title, and under it the system's large title never folded while the list scrolled
 * inside the tabs) and the scroll view as the screen's first view, insets left to the system.
 */
function SystemTitleScreen({
  title,
  subtitle,
  actions,
  left,
  tail,
  leftActions,
  below,
  children,
  pull,
  bottomInset = 24,
  onScrollBeginDrag,
  onScrollEnd,
  grouped = false,
  collapsed: folded = false,
  slot,
}: ScreenProps) {
  const { colors } = useTheme();
  const focused = useIsFocused();
  const inSheet = useContext(InSectionSheet);
  const safe = useSafeAreaInsets();
  const foot = useContext(TabFoot);
  const ownBar = foot?.bar;
  const covered = useCovered(ownBar);
  const barLook = useScrollUnderPushedOptions();
  const searching = slot?.active ?? false;
  const search = slot?.bar ?? null;
  // The large title folds away while the search's content is in view, as for a field under it: the bar keeps one
  // height while the search's results scroll, and never grows back over them.
  const collapsed = folded || searching;
  const actionOptions = useHeaderActionOptions(searchItems(search) ?? { right: actions, tail, left, leftActions });
  const still = useStillList({ onScrollBeginDrag, onScrollEnd });
  const headerHeight = useHeaderHeight();
  const list = useAnimatedRef<Animated.ScrollView>();
  const barTitle = search?.title ?? title;
  // Stable options: `setOptions` runs when the title or the actions change, not on every render.
  const options = useMemo<NativeStackNavigationOptions>(
    () => ({
      ...actionOptions,
      ...barLook,
      title: barTitle,
      headerTitle: barTitle,
      // Folded away for a search, the bar's own title stands.
      headerLargeTitleEnabled: !collapsed,
      headerLargeTitleShadowVisible: false,
      headerLargeTitleStyle: { color: colors.ink },
    }),
    [actionOptions, barLook, barTitle, collapsed, colors.ink],
  );
  const content = () => (
    <>
      {subtitle ? (
        <Text variant="small" tone="muted" style={styles.subtitle}>
          {subtitle}
        </Text>
      ) : null}
      {below}
      {/* On a large screen the content keeps to the readable column (ADR 0212). */}
      <ReadableColumn>{children}</ReadableColumn>
    </>
  );
  const ground = grouped ? colors.grouped : colors.bg;
  return (
    <>
      <Stack.Screen options={options} />
      <LivePause paused={!focused || covered}>
        <Animated.ScrollView
          ref={list}
          contentInsetAdjustmentBehavior="automatic"
          style={[styles.screen, { backgroundColor: ground }]}
          // The search over it takes the tap on the status bar while it is open: with two lists it goes to neither.
          scrollsToTop={!covered}
          onScrollBeginDrag={still.onScrollBeginDrag}
          onScrollEndDrag={still.onScrollEndDrag}
          onMomentumScrollBegin={still.onMomentumScrollBegin}
          onMomentumScrollEnd={still.onMomentumScrollEnd}
          refreshControl={pull ? <RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} /> : undefined}
          keyboardDismissMode="on-drag"
          // Inside a section sheet the stack and sheet both deliver the touch. With "handled" the
          // scroll view can take it back from the button just to blur the field. A drag still dismisses.
          keyboardShouldPersistTaps={inSheet ? "always" : "handled"}
          automaticallyAdjustKeyboardInsets={inSheet}
          // The search's way back takes the list to where the root was, past what the search's content holds then
          // (React Native measures a scroll against the content it has; the root's own comes back in the same frame).
          // And the bar takes it to its top, which the insets left to the system put over what React Native counts.
          scrollToOverflowEnabled={slot !== null || ownBar !== undefined}
          contentContainerStyle={{ paddingBottom: bottomInset + (foot?.height ?? 0) }}
        >
          {slot ? (
            // Its top under the bar's foot, which the insets left to the system put there.
            <SearchSwap active={searching} body={slot.body} scroll={list} rest={-headerHeight}>
              {content}
            </SearchSwap>
          ) : (
            content()
          )}
        </Animated.ScrollView>
      </LivePause>
      {slot ? <ToolbarFade color={ground} /> : null}
      {ownBar ? (
        <>
          <FootFollow bar={ownBar} list={list} header={headerHeight} under={safe.bottom} />
          <FootGround bar={ownBar} color={ground} />
        </>
      ) : null}
      {searching ? null : foot?.node}
    </>
  );
}

/**
 * The large title in Funnel Display drawn as part of the content: it scrolls away with it, the bar's own title fades
 * in as it goes (like Mail's) and a scroll never rests with the title half gone (`useLargeTitleScroll`). The bar is
 * clear over the large title and takes its ground once content passes under it: on iOS the page's own color, which the
 * rows dissolve into (`BarGround`), on Android the bars' solid tone, Material 3's scrolled app bar. On Android the list
 * keeps room for the keyboard at its end (`KeyboardRoom`), so what a search finds stays within reach while it is typed.
 */
function DrawnTitleScreen({
  title,
  subtitle,
  actions,
  left,
  tail,
  leftActions,
  barTitle,
  below,
  backdrop,
  children,
  pull,
  bottomInset = 24,
  onScrollBeginDrag,
  onScrollEnd,
  grouped = false,
  collapsed = false,
  onNearEnd,
  pastEnd,
  slot,
}: ScreenProps) {
  const { colors } = useTheme();
  const headerHeight = useHeaderHeight();
  const safe = useSafeAreaInsets();
  const foot = useContext(TabFoot);
  const footRoom = foot?.height ?? 0;
  const ownBar = foot?.bar;
  const covered = useCovered(ownBar);
  // The system tab bar's room, unless our bar stands in its place: then the foot's height is all of it.
  const endInset = IOS ? safe.bottom + (ownBar ? 0 : TAB_BAR) + footRoom : 0;
  const searching = slot?.active ?? false;
  const search = slot?.bar ?? null;
  // On iOS the scroll view is inset by the clear bar ourselves (contentInset, resting at minus the header
  // height): the automatic adjustment didn't apply under the tab stacks' clear bar inside the system tabs, so the
  // list rested under the bar with the large title hidden, shown only while pulled. Android lays it out from the top,
  // under the bar. Folded away for a search, set aside for the search's content or standing in the bar itself, there is
  // no title to settle.
  const inBar = barTitle !== undefined;
  const titled = useLargeTitleScroll(IOS ? headerHeight : 0, { snap: !collapsed && !searching && !inBar });
  // The title's settling once the list stops, and the faces held still while it moves.
  const still = useStillList({
    onScrollBeginDrag,
    onScrollEndDrag: titled.onScrollEndDrag,
    onMomentumScrollEnd: titled.onMomentumScrollEnd,
    onScrollEnd,
  });
  const scroll = { ...titled, ...still };
  const { y } = scroll;
  const nearEnd = useNearEnd(y, onNearEnd);
  const lead = barTitle ? barTitle(y) : left;
  const actionOptions = useHeaderActionOptions(
    searchItems(search) ?? { right: actions, tail, left: lead, leftActions },
  );
  // The bar's plain title: the search's while it is on; the screen's, folded or under the search's content.
  const plainTitle = search?.title ?? (collapsed || searching ? title : null);
  // Stable options: `setOptions` runs when the title or the actions change, not on every render.
  const options = useMemo<NativeStackNavigationOptions>(
    () => ({
      ...actionOptions,
      title: plainTitle ?? title,
      // Folded, the bar's plain title stands (no fade to drive; set, not left out, as options merge); else it fades
      // in as the large one leaves; none beside one that stands in the bar itself.
      headerTitle:
        plainTitle ??
        (inBar ? NO_TITLE : () => <FadingHeaderTitle y={y} from={FOLD.barFrom} to={FOLD.barTo} text={title} />),
    }),
    [actionOptions, plainTitle, title, inBar, y],
  );
  // In a pane (ADR 0212) the same bar is the pane's own, clear over the art: the title that fades in, the mark at its
  // start, the buttons at its end. Outside one this sets nothing.
  const pane = usePane();
  const paneTitle = useMemo(
    () =>
      collapsed ? title : inBar ? null : <FadingHeaderTitle y={y} from={FOLD.barFrom} to={FOLD.barTo} text={title} />,
    [collapsed, title, inBar, y],
  );
  usePaneHeader({
    title: paneTitle,
    left: lead,
    leftActions,
    actions,
    tail,
    over: true,
    // Its material comes in as its title does, as the system's bar outside a pane.
    scroll: { y, from: FOLD.barFrom, to: FOLD.barTo },
  });
  // The root's own content, handed its scroll: the list's, or while the search's content is in view, where the root
  // was (`SearchSwap`), so its title and art stay as they were as it fades.
  const root = (at: SharedValue<number>) => (
    <>
      {/* The art reaches up behind the clear bar and the status bar on both platforms (no band above it). */}
      <View style={backdrop ? { marginTop: -headerHeight, paddingTop: headerHeight } : undefined}>
        {/* As the agent's cover: it lags behind the list, and stretches into the gap a pull-down opens. */}
        {backdrop ? (
          <CoverParallax y={at} style={StyleSheet.absoluteFill}>
            {backdrop}
          </CoverParallax>
        ) : null}
        {inBar ? null : (
          <LargeTitleHead y={at} title={title} subtitle={subtitle} collapsed={collapsed} tight={Boolean(below)} />
        )}
        {below}
      </View>
      <ReadableColumn>{children}</ReadableColumn>
    </>
  );
  const ground = grouped ? colors.grouped : colors.bg;
  return (
    <View style={[styles.screen, { backgroundColor: ground }]}>
      {pane ? null : <Stack.Screen options={options} />}
      <TitleFocus covered={covered}>
        <Animated.ScrollView
          ref={scroll.ref}
          // The search over it takes the tap on the status bar while it is open: with two lists it goes to neither.
          scrollsToTop={!covered}
          onScroll={scroll.onScroll}
          onScrollBeginDrag={scroll.onScrollBeginDrag}
          onScrollEndDrag={scroll.onScrollEndDrag}
          onMomentumScrollBegin={scroll.onMomentumScrollBegin}
          onMomentumScrollEnd={scroll.onMomentumScrollEnd}
          onLayout={nearEnd.onLayout}
          onContentSizeChange={nearEnd.onContentSizeChange}
          scrollEventThrottle={16}
          // The pixel orbit stands in for the wheel, hidden on iOS (Android keeps its own over the content). Android's
          // comes down under the clear bar (the list starts under it, at the top of the screen: from there it stopped
          // under the status bar, behind the bar's buttons), in the theme's colors (its white disc stayed in dark).
          refreshControl={
            pull ? (
              <RefreshControl
                refreshing={pull.refreshing}
                onRefresh={pull.onRefresh}
                tintColor={PULL_TINT}
                {...(IOS
                  ? {}
                  : { progressViewOffset: headerHeight, colors: [colors.ink], progressBackgroundColor: colors.raised })}
              />
            ) : undefined
          }
          contentInsetAdjustmentBehavior="never"
          {...(IOS
            ? {
                contentInset: { top: headerHeight, bottom: endInset },
                scrollIndicatorInsets: { top: headerHeight, bottom: endInset },
                contentOffset: { x: 0, y: -headerHeight },
              }
            : {})}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          // The search's way back takes the list to where the root was, past what the search's content holds then
          // (React Native measures a scroll against the content it has; the root's own comes back in the same frame).
          scrollToOverflowEnabled={slot !== null}
          contentContainerStyle={{
            paddingTop: IOS ? 0 : headerHeight,
            paddingBottom: bottomInset + (IOS ? 0 : footRoom),
          }}
        >
          {/* The bar's ground is ours (`BarGround`): the system's own edge under it is off while this list shows. */}
          {pane ? null : chatScrollAnchor}
          {slot ? (
            // Its top under the clear bar, where the inset of the bar's height rests it (only the iPhone's toolbar has a
            // slot, so only iOS).
            <SearchSwap active={searching} body={slot.body} scroll={scroll.ref} rest={-headerHeight} y={y}>
              {root}
            </SearchSwap>
          ) : (
            root(y)
          )}
          {/* Under the bar's search the keyboard is the search's, whose own list keeps the room. */}
          {IOS || covered ? null : <KeyboardRoom under={ownBar ? footRoom : NAV_BAR + safe.bottom} />}
          {pull ? (
            // On iOS the content starts under the bar's inset: the gap opens above that.
            <View pointerEvents="none" style={[styles.pullMark, { top: -PULL_MARK - (IOS ? headerHeight : 0) }]}>
              <PullOrbit refreshing={pull.refreshing} />
            </View>
          ) : null}
        </Animated.ScrollView>
      </TitleFocus>
      {/* Over the list's rows, under the team standing past its end: the rows soften under the toolbar, the agents
          standing at the foot stay whole. */}
      {slot ? <ToolbarFade color={ground} /> : null}
      {ownBar ? (
        <>
          <FootFollow bar={ownBar} list={scroll.ref} header={IOS ? headerHeight : 0} under={endInset} />
          <FootGround bar={ownBar} color={ground} />
        </>
      ) : null}
      {pastEnd?.(scroll.ref)}
      {IOS && !pane ? (
        <BarGround y={y} bar={headerHeight} color={ground} />
      ) : (
        <CoverBarBackdrop y={y} from={0} to={12} height={headerHeight} />
      )}
      {searching ? null : foot?.node}
    </View>
  );
}

/** The scroll over which the bar's ground comes in on iOS: whole before what stands first reaches the bar. */
const GROUND_IN = 16;

/**
 * iOS: what a bar over a drawn title stands on once the list goes under it, as a conversation's does (`BarFade`). The
 * system's own ended in a hairline that cut the rows, and on a black page it was a gray box.
 */
function BarGround({ y, bar, color }: { y: SharedValue<number>; bar: number; color: string }) {
  const seen = useScrollFade(y, 0, GROUND_IN, true);
  return (
    <Animated.View pointerEvents="none" style={[styles.ground, { height: bar + BAR_FADE }, seen]}>
      <BarFade color={color} bar={bar} />
    </Animated.View>
  );
}

/** How much of the list is left under the screen when its end counts as near, in screens: read ahead of a fling. */
const NEAR_END = 1.5;

/**
 * Tells when the end of what a list holds comes within reach (`onNearEnd`), read from its scroll on the UI thread and
 * told once for each length its content has.
 */
function useNearEnd(y: SharedValue<number>, onNearEnd: (() => void) | undefined) {
  const screen = useSharedValue(0);
  const content = useSharedValue(0);
  const told = useSharedValue(0);
  const latest = useRef(onNearEnd);
  latest.current = onNearEnd;
  const [tell] = useState(() => () => latest.current?.());
  useAnimatedReaction(
    () => {
      const length = content.get();
      const tall = screen.get();
      const near = length > 0 && tall > 0 && length - y.get() - tall < tall * NEAR_END;
      return near && length !== told.get() ? length : 0;
    },
    (length) => {
      if (length === 0) return;
      told.set(length);
      scheduleOnRN(tell);
    },
  );
  return {
    onLayout: (e: LayoutChangeEvent) => screen.set(e.nativeEvent.layout.height),
    onContentSizeChange: (_width: number, height: number) => content.set(height),
  };
}

/** Keep the outgoing title, cover and scroll view out of a focus change. The clock already holds the
 * whole screen still during a push. Switch its faces to their off-screen state once that hold ends. Under the bar's
 * search (`covered`) they stop at once: nothing of them is in view. */
function TitleFocus({ covered, children }: { covered: boolean; children: ReactNode }) {
  const focused = useIsFocused();
  const [away, setAway] = useState(!focused);
  useEffect(() => {
    if (focused) setAway(false);
    else if (!away)
      return frameClock.watchStill((still) => {
        if (!still) setAway(true);
      });
  }, [focused, away]);
  return <LivePause paused={covered || (!focused && away)}>{children}</LivePause>;
}

/**
 * Android: room at the list's end for the keyboard while it is up. The window doesn't shrink for it (the keyboard
 * library keeps the app edge to edge) and it rises over the tab bar, so without this the results under its top edge
 * stayed out of reach until a drag put it away. As tall as the keyboard stands over the list's foot, whatever bar is
 * under it (`under`) and the system's navigation, following the keyboard as it moves.
 */
function KeyboardRoom({ under }: { under: number }) {
  const { height } = useReanimatedKeyboardAnimation();
  const room = useAnimatedStyle(() => ({ height: Math.max(0, -height.value - under) }), [under]);
  return <Animated.View style={room} />;
}

const IOS = Platform.OS === "ios";
/**
 * The bar's own title where its leading item is the title: a view with nothing in it. Never null: the iPhone's bar then
 * draws the screen's `title` beside it, which stays set for the way back's menu and VoiceOver.
 */
const NO_TITLE = () => <View />;
/** How the large title folds into the bar on this system. */
const FOLD = titleFold(os);
/** Room for the system tab bar over the list's end (iOS; the floating bar and its margin), so the last row clears it. */
const TAB_BAR = 76;
/** Android's navigation bar under a tab's root: Material Components' bottom navigation, 80 over the system's inset. */
const NAV_BAR = 80;

/** The pull-down's gap, where the orbit sits (the system's wheel takes about as much). */
const PULL_MARK = 56;

const styles = StyleSheet.create({
  screen: { flex: 1 },
  ground: { position: "absolute", top: 0, left: 0, right: 0 },
  // Under the system's large title, at the screen's sides as the lists and cards under it.
  subtitle: { paddingHorizontal: SCREEN_X, paddingBottom: 10 },
  // Above the content's top edge: only a pull-down brings it into view (the system's wheel sits there too).
  pullMark: {
    position: "absolute",
    left: 0,
    right: 0,
    height: PULL_MARK,
    alignItems: "center",
    justifyContent: "center",
  },
});
