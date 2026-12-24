import { useNetworkState } from "expo-network";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { hasLaunched } from "@/lib/after-launch";
import { markFirstFrame } from "@/lib/perf";
import { SPACE } from "@/ui/rhythm";
import { Text } from "@/ui/Text";
import { useReducedMotion, useTheme } from "@/ui/theme";
import { foldClock, homeLanding, type Landing, NOWHERE, whenHomeDrawn } from "./fold";
import { markRevealed } from "./launched";
import { bankOf, FOLDED, groundLeft, LAUNCH, type Stage, waitLine } from "./logic";
import { AgentCloud, BANK, OpeningAgent, type OpeningClock, OpeningSky } from "./Opening";

const EASE_IN_OUT = Easing.bezier(0.77, 0, 0.175, 1);
/** Conversas' bar over the status bar, as it is taken to be until the home tells its own. */
const BAR = 56;
/** The longest the launch image waits for its stand-in's picture to be read. */
const SEEN_MS = 300;
/** The sky goes by for as long as this (ms); past it the agent just stands there. */
const LONG_MS = 30 * 60_000;
const LINEAR = { easing: Easing.linear } as const;

export interface LaunchSplashProps {
  /** The session and the organization are known: it may go. */
  ready: boolean;
  /** Conversas is what is under it: its sky folds into the home's once that is drawn. */
  home: boolean;
  /** Its first frame is up: the native launch image can go (they start the same). */
  onShown: () => void;
  /** It is gone. */
  onDone: () => void;
  /**
   * What it waits on when the person can act on it (a server that doesn't answer: the reason and its buttons). The
   * agent goes up with its sky and this comes in under them; the splash still leaves once ready.
   */
  waiting?: ReactNode;
}

/**
 * Opening the app (./logic.ts): it starts exactly on the native launch image, the sky opens out from the agent and a
 * cloud takes it. Once the app is ready that sky folds up into the home's and the agent leaps into the right hand's
 * field, or it lifts off whatever else is there. It never waits for its own sake past the moment the sky takes to come
 * in. Everything after the first frame runs off the JavaScript thread. Slow: one line says it's connecting. No network:
 * one line says so. Waiting on the person (`waiting`) the sky goes up and the panel comes in. Reduced motion: the launch
 * image on the bare page, which fades.
 */
export function LaunchSplash({ ready, home, onShown, onDone, waiting }: LaunchSplashProps) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const reduced = useReducedMotion();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const network = useNetworkState();
  const offline = network.isConnected === false || network.isInternetReachable === false;
  const stage = useMemo((): Stage => ({ width, height, bar: insets.top + BAR }), [width, height, insets.top]);

  // Over an app already open (a server that stopped answering) it comes in by itself: there is no launch image then.
  const [back] = useState(hasLaunched);
  const seen = useSharedValue(back ? 0 : 1);
  const since = useSharedValue(0);
  const fold = useSharedValue(-1);
  const up = useSharedValue(0);
  const clock = useMemo((): OpeningClock => ({ since, fold, up }), [since, fold, up]);

  // The native image goes once this first frame can stand in its place, and the sky comes in as it does, ahead of the
  // app React is often drawing at that moment.
  const [opened, open] = useAtOnce();
  const { onLayout, onSeen } = useFirstFrame(back, () => {
    onShown();
    open();
    since.set(withTiming(LONG_MS, { duration: LONG_MS, ...LINEAR }));
    if (back) seen.set(withTiming(1, { duration: LAUNCH.comesBack }));
  });

  const [stayed, setStayed] = useState(false);
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!opened) return;
    const stays = setTimeout(() => setStayed(true), reduced ? 0 : LAUNCH.least);
    const why = setTimeout(() => setLate(true), LAUNCH.lineAfter);
    return () => {
      clearTimeout(stays);
      clearTimeout(why);
    };
  }, [opened, reduced]);

  // Where it goes, once it goes: whatever happens next.
  const [landing, setLanding] = useState<Landing | null>(null);
  const may = ready && stayed && landing === null;
  useEffect(() => {
    if (!may) return;
    if (home && !reduced) return whenHomeDrawn(() => setLanding(homeLanding()), LAUNCH.drawn);
    setLanding(NOWHERE);
  }, [may, home, reduced]);
  const leaving = landing !== null;

  const done = useRef(onDone);
  done.current = onDone;
  const finish = useCallback(() => done.current(), []);
  useEffect(() => {
    if (!leaving) return;
    const end = (finished?: boolean) => {
      "worklet";
      if (finished) scheduleOnRN(finish);
    };
    // The app is in view from this moment.
    markRevealed();
    if (reduced) {
      seen.set(withTiming(0, { duration: LAUNCH.reducedExit }, end));
      return;
    }
    const plays = { duration: FOLDED, ...LINEAR };
    fold.set(0);
    fold.set(withTiming(FOLDED, plays, end));
    foldClock.set(0);
    foldClock.set(withTiming(FOLDED, plays));
  }, [leaving, reduced, seen, fold, finish]);

  const asking = Boolean(waiting) && !leaving;
  useEffect(() => {
    // It leaves from where it is.
    if (!leaving) up.set(withTiming(asking ? 1 : 0, { duration: reduced ? 0 : 450, easing: EASE_IN_OUT }));
  }, [asking, leaving, reduced, up]);
  const line = leaving || asking ? null : waitLine(late, offline);
  const words = line ? t(`mobile.splash.${line}`) : "";

  const overlay = useAnimatedStyle(() => ({ opacity: seen.value }));
  const ground = useAnimatedStyle(() => ({ opacity: groundLeft(fold.value, up.value) }));
  const panel = useAnimatedStyle(() => ({ opacity: up.value * groundLeft(fold.value, 1) }));
  const sky = opened && !reduced;
  return (
    <Animated.View
      style={[StyleSheet.absoluteFill, overlay]}
      pointerEvents={leaving ? "none" : "auto"}
      onLayout={onLayout}
      // One element for screen readers, except while it waits on the person: then its buttons are reachable.
      accessible={!asking}
      accessibilityLabel={words ? `agentes.chat. ${words}` : "agentes.chat"}
      accessibilityLiveRegion="polite"
    >
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: c.bg }, ground]} pointerEvents="none" />
      {sky ? <OpeningSky stage={stage} clock={clock} home={landing?.sky ?? null} /> : null}
      <OpeningAgent stage={stage} clock={clock} landing={landing} waits={late && !leaving} onSeen={onSeen} />
      {sky ? <AgentCloud stage={stage} clock={clock} home={landing?.sky ?? null} front /> : null}
      <WaitLine words={words} top={bankOf(stage) + BANK.height + SPACE[3]} />
      {waiting ? (
        <Animated.View
          style={[styles.panel, { paddingBottom: insets.bottom + SPACE[6] }, panel]}
          pointerEvents={asking ? "auto" : "none"}
        >
          <View>{waiting}</View>
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}

/** Why it is still here, under the agent's cloud. It fades in, and out with the words it had. */
function WaitLine({ words, top }: { words: string; top: number }) {
  const [said, setSaid] = useState(words);
  if (words && words !== said) setSaid(words);
  const shows = useSharedValue(0);
  useEffect(() => shows.set(withTiming(words ? 1 : 0, { duration: words ? 300 : 120 })), [words, shows]);
  const style = useAnimatedStyle(() => ({ opacity: shows.value }));
  return (
    <Animated.View style={[styles.line, { top }, style]} pointerEvents="none">
      <Text variant="callout" style={styles.center}>
        {said}
      </Text>
    </Animated.View>
  );
}

/**
 * Its first frame: laid out, and the picture of the agent in it on the screen (`onSeen`), or soon after when that never
 * says so. `run` once, on the frame after. Over an app that is already there it has nothing to wait for (`back`).
 */
function useFirstFrame(back: boolean, run: () => void) {
  const state = useRef({ laid: false, seen: back, begun: false });
  const late = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => () => clearTimeout(late.current), []);
  const begin = useCallback(() => {
    if (state.current.begun) return;
    state.current.begun = true;
    clearTimeout(late.current);
    requestAnimationFrame(() => {
      markFirstFrame();
      latest.current();
    });
  }, []);
  const onLayout = useCallback(() => {
    if (state.current.laid) return;
    state.current.laid = true;
    if (state.current.seen) begin();
    else late.current = setTimeout(begin, SEEN_MS);
  }, [begin]);
  const onSeen = useCallback(() => {
    state.current.seen = true;
    if (state.current.laid) begin();
  }, [begin]);
  return { onLayout, onSeen };
}

/** Turned on, it is drawn in the same task, ahead of what else React has to draw. */
function useAtOnce(): [on: boolean, turnOn: () => void] {
  const [store] = useState(() => {
    let on = false;
    let changed: (() => void) | null = null;
    return {
      is: () => on,
      watch: (told: () => void) => {
        changed = told;
        return () => {
          changed = null;
        };
      },
      turnOn: () => {
        on = true;
        changed?.();
      },
    };
  });
  return [useSyncExternalStore(store.watch, store.is), store.turnOn];
}

const styles = StyleSheet.create({
  line: { position: "absolute", left: 0, right: 0, alignItems: "center", paddingHorizontal: SPACE[6] },
  center: { textAlign: "center" },
  panel: { position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: SPACE[6] },
});
