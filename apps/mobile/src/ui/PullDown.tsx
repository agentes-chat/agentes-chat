import { type ReactNode, useEffect, useMemo, useState } from "react";
import { type GestureResponderEvent, useWindowDimensions } from "react-native";
import { GestureDetector, type PanGestureConfig, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  type AnimatedRef,
  cancelAnimation,
  type SharedValue,
  scrollTo,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { haptics } from "./haptics";
import { heldTouch } from "./held-touch";
import { PULL_ARMS, PULL_HOLDS, PULL_KEEPS, PULL_START, rubber, unrubber } from "./pull-down";
import { motion } from "./theme";

/** A page being pulled down, for the art that tells it (`LargeTitleScreen`'s `pullArt`). */
export interface PulledPage {
  /** How far down Android's list is pulled (`PullDown`); the iPhone's says it by its own scroll. */
  down: SharedValue<number>;
  /** Whether a finger has the list, and how far across the screen it is. */
  held: SharedValue<boolean>;
  finger: SharedValue<number>;
  /** Pulled as far as a refresh takes (Android; the iPhone's list refreshes right there, under the finger). */
  armed: SharedValue<boolean>;
}

export function usePulledPage(): PulledPage {
  const down = useSharedValue(0);
  const held = useSharedValue(false);
  const finger = useSharedValue(0);
  const armed = useSharedValue(false);
  return useMemo(() => ({ down, held, finger, armed }), [down, held, finger, armed]);
}

/**
 * Where across the screen the finger that pulls the iPhone's list is, from the list's own touches: told only while the
 * list is pulled (`y` under zero), so an ordinary scroll does nothing for it.
 */
export function useFinger(y: SharedValue<number>, { finger }: PulledPage) {
  const [touch] = useState(() => {
    let across = 0;
    let pulled = false;
    const at = (e: GestureResponderEvent) => {
      across = e.nativeEvent.pageX;
      if (pulled) finger.set(across);
    };
    const pull = (now: boolean) => {
      pulled = now;
      if (now) finger.set(across);
    };
    return { at, pull };
  });
  useAnimatedReaction(
    () => y.get() < 0,
    (now, before) => {
      if (now !== (before ?? false)) scheduleOnRN(touch.pull, now);
    },
  );
  return touch.at;
}

const FAR = 1e6;
/** A finger that went this far aside first swipes a row, or the home itself. */
const ASIDE = 12;
/** Let go, the page settles: at rest, or where it waits while it loads. */
const SETTLES = { duration: motion.morph, easing: motion.easeOut } as const;
/** How far on a finger that ended up scrolling the list sends it, in seconds of its speed. */
const GLIDE = 0.18;

/**
 * Android's list pulled down with the finger, for a screen with art that tells the pull: the system's own brings a disc
 * down over a list that stays. Only from the list's top, and only downward: any other move is the list's. The page goes
 * down less and less with the finger, a tick says that letting go refreshes, and a finger that goes back past where it
 * began scrolls the list. Let go, the page waits a little down for as long as it loads (`loading`), or until the list is
 * scrolled. A finger whose touch a held row took pulls nothing (`heldTouch`).
 */
export function PullDown({
  page,
  list,
  y,
  loading,
  onRefresh,
  onBegan,
  onEnded,
  children,
}: {
  page: PulledPage;
  list: AnimatedRef<Animated.ScrollView>;
  /** How far the list itself has gone from its top. */
  y: SharedValue<number>;
  loading: boolean;
  onRefresh: () => void;
  onBegan: () => void;
  onEnded: () => void;
  children: ReactNode;
}) {
  const { down, held, finger, armed } = page;
  const screen = useWindowDimensions().height;
  const busy = useSharedValue(loading);
  /** The finger's way where the gesture counts zero. */
  const from = useSharedValue(0);
  useEffect(() => busy.set(loading), [busy, loading]);
  // Loaded, the page goes back up, and so it does under a list that is scrolled meanwhile. Never from under a finger.
  useAnimatedReaction(
    () => busy.get(),
    (now, before) => {
      if (!before || now) return;
      armed.set(false);
      if (!held.get()) down.set(withTiming(0, SETTLES));
    },
  );
  useAnimatedReaction(
    () => y.get() > 4 && down.get() === PULL_HOLDS && !held.get(),
    (scrolled) => {
      if (scrolled) down.set(withTiming(0, SETTLES));
    },
  );
  // Held, it stays on whatever the finger scrolls: turned off it would let go.
  const enabled = useDerivedValue(() => held.get() || y.get() <= 0.5);
  // One config for as long as nothing of it changes: a new one sends every setting and callback over again.
  const config = useMemo(
    (): PanGestureConfig => ({
      enabled,
      activeOffsetY: [-FAR, PULL_START],
      failOffsetY: [-PULL_START, FAR],
      failOffsetX: [-ASIDE, ASIDE],
      onBegin: () => {
        "worklet";
        heldTouch.set(false);
      },
      onActivate: (e) => {
        "worklet";
        if (heldTouch.get()) return;
        cancelAnimation(down);
        held.set(true);
        armed.set(false);
        finger.set(e.absoluteX);
        from.set(unrubber(down.get(), screen) - e.translationY);
        scheduleOnRN(onBegan);
      },
      onUpdate: (e) => {
        "worklet";
        if (!held.get()) return;
        const way = from.get() + e.translationY;
        finger.set(e.absoluteX);
        down.set(rubber(way, screen));
        if (way < 0 || y.get() > 0) scrollTo(list, 0, Math.max(0, -way), false);
        const arms = !busy.get() && down.get() > PULL_ARMS - (armed.get() ? PULL_KEEPS : 0);
        if (arms === armed.get()) return;
        armed.set(arms);
        scheduleOnRN(haptics.selection);
      },
      onDeactivate: (e) => {
        "worklet";
        if (!held.get()) return;
        held.set(false);
        const goes = armed.get() && !e.canceled;
        // It stays armed until what it asked for came: the art flies from here on.
        if (goes) scheduleOnRN(onRefresh);
        else armed.set(false);
        if (down.get() > 0) down.set(withTiming(goes || busy.get() ? PULL_HOLDS : 0, SETTLES));
        const on = -(from.get() + e.translationY) - e.velocityY * GLIDE;
        if (y.get() > 0 && e.velocityY < 0) scrollTo(list, 0, on, true);
        scheduleOnRN(onEnded);
      },
    }),
    [enabled, down, held, finger, armed, from, busy, y, list, screen, onRefresh, onBegan, onEnded],
  );
  const pan = usePanGesture(config);
  return <GestureDetector gesture={pan}>{children}</GestureDetector>;
}

/** What `PullDown` moves: everything the list holds, `top` under its edge as the content's own room would be. */
export function PulledContent({ page, top, children }: { page: PulledPage; top: number; children: ReactNode }) {
  const { down } = page;
  const goes = useAnimatedStyle(() => ({ transform: [{ translateY: down.get() }] }));
  return <Animated.View style={[{ paddingTop: top }, goes]}>{children}</Animated.View>;
}
