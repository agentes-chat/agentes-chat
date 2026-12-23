import { type Span, scrollToReveal, unreadOutOfView } from "@agenteschat/client/lib/unread";
import {
  type ComponentRef,
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import Animated, {
  type AnimatedRef,
  cubicBezier,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import {
  CHROME_MAX_SCALE,
  FADE_IN,
  Icon,
  type ListSight,
  motion,
  PressScale,
  TabFoot,
  Text,
  TOUCH,
  useReducedMotion,
} from "@/ui";
import { SPACE, TOOL_H } from "@/ui/rhythm";
import { OnGlass, Rises, useFieldGlass, useFieldSurface } from "@/ui/useFieldSurface";
import { useLeaving } from "@/ui/useLeaving";
import { useColors } from "../shared/hooks";
import { PAST, pastEdges, sightNow } from "./unread-hint";

type Edge = "above" | "below";
type Spot = ComponentRef<typeof View>;

/**
 * Conversas' rows with an unread or a mention mark, by key, the words over them, and who to tell when one comes, goes
 * or moves.
 */
interface UnreadRegistry {
  rows: Map<string, Spot>;
  words: Spot | null;
  heard: Set<() => void>;
}
const Registry = createContext<UnreadRegistry | null>(null);

export function UnreadRows({ children }: { children: ReactNode }) {
  const [registry] = useState<UnreadRegistry>(() => ({ rows: new Map(), words: null, heard: new Set() }));
  return <Registry.Provider value={registry}>{children}</Registry.Provider>;
}

/** Holds the words over the list, which count what is unread in it: the hint at its foot waits for them to go. */
export function UnreadWords({ children }: { children: ReactNode }) {
  const registry = useContext(Registry);
  const ref = useRef<Spot>(null);
  useEffect(() => {
    if (!registry) return;
    registry.words = ref.current;
    for (const tell of registry.heard) tell();
    return () => {
      registry.words = null;
      for (const tell of registry.heard) tell();
    };
  }, [registry]);
  return (
    <View ref={ref} collapsable={false}>
      {children}
    </View>
  );
}

/**
 * A row's own box, for the hint to find while the row carries an unread mark (`hasUnreadMark`): its key then, null
 * otherwise. `at`: its place in the list, so the hint looks again when it moves.
 */
export function useUnreadSpot(id: string | null, at: number): RefObject<Spot | null> {
  const registry = useContext(Registry);
  const ref = useRef<Spot>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a row that moved is told again, with nothing else new
  useEffect(() => {
    const view = ref.current;
    if (!registry || id === null || !view) return;
    registry.rows.set(id, view);
    for (const tell of registry.heard) tell();
    return () => {
      if (registry.rows.get(id) === view) registry.rows.delete(id);
      for (const tell of registry.heard) tell();
    };
  }, [registry, id, at]);
  return ref;
}

/**
 * "Não lidas ↓" over the list's foot while an unread conversation is wholly out of sight below and the words that count
 * them are gone (`UnreadWords`), "Não lidas ↑" under the bar for one above, as the web's sidebar: a press scrolls the
 * list to the closest one, a row's height in from the edge; it opens nothing and counts nothing. The rows are placed
 * when they change, never while the list scrolls: then the UI thread only compares. `off`: a list of nothing but unread
 * ones, which needs no telling.
 */
export function UnreadHint({
  scroll,
  sight,
  off = false,
}: {
  scroll: AnimatedRef<Animated.ScrollView>;
  sight: ListSight;
  off?: boolean;
}) {
  const reduced = useReducedMotion();
  const registry = useContext(Registry);
  const lift = useContext(TabFoot)?.bar?.lift;
  const { y, screen, content, top, bottom, lead } = sight;
  const rows = useSharedValue<readonly Span[]>([]);
  const words = useSharedValue<Span | null>(null);
  const [past, setPast] = useState<number>(PAST.none);

  /** Where these stand now, in the points the list has gone (`y`). */
  const place = useCallback(
    (spots: Iterable<Spot>): Span[] => {
      const inner = scroll.current?.getInnerViewRef();
      if (!inner) return [];
      const found: Span[] = [];
      for (const spot of spots)
        spot.measureLayout(inner, (_x, from, _width, height) => {
          // A row a closed section folds away has no height.
          if (height > 0) found.push({ top: from - lead, bottom: from - lead + height });
        });
      return found;
    },
    [scroll, lead],
  );

  // Many rows change at once: looked at together, once they all have.
  const due = useRef(false);
  const look = useCallback(() => {
    if (due.current || !registry) return;
    due.current = true;
    queueMicrotask(() => {
      due.current = false;
      words.set((registry.words && place([registry.words])[0]) ?? null);
      rows.set(place(registry.rows.values()));
    });
  }, [registry, place, rows, words]);
  useEffect(() => {
    if (!registry) return;
    registry.heard.add(look);
    look();
    return () => {
      registry.heard.delete(look);
    };
  }, [registry, look]);
  // Something over them opened or closed.
  useAnimatedReaction(
    () => content.get(),
    (now, before) => {
      if (now !== before) scheduleOnRN(look);
    },
    [look],
  );
  useAnimatedReaction(
    () => pastEdges(rows.get(), words.get(), sightNow(y.get(), screen.get(), { top, bottom }, lift?.get() ?? 0)),
    (now, before) => {
      if (now !== before) scheduleOnRN(setPast, now);
    },
    [top, bottom, lift],
  );

  const go = (edge: Edge) => {
    const from = y.get();
    const now = sightNow(from, screen.get(), sight, lift?.get() ?? 0);
    const row = unreadOutOfView(place(registry?.rows.values() ?? []), now)[edge];
    // The list's own zero is `top - lead` over the first point in sight of a list at rest.
    if (row) scroll.current?.scrollTo({ y: from - (top - lead) + scrollToReveal(row, now), animated: !reduced });
  };
  const below = !off && (past & PAST.below) !== 0;
  const above = !off && (past & PAST.above) !== 0;
  return (
    <>
      <Hint edge="above" on={above} at={top} onPress={go} />
      <Hint edge="below" on={below} at={bottom} lift={lift} onPress={go} />
    </>
  );
}

/** One edge's pill, in the middle, on the field's own surface; the one at the foot goes where the bar goes. */
function Hint({
  edge,
  on,
  at,
  lift,
  onPress,
}: {
  edge: Edge;
  on: boolean;
  at: number;
  lift?: SharedValue<number> | undefined;
  onPress: (edge: Edge) => void;
}) {
  const reduced = useReducedMotion();
  const { shown, leaving } = useLeaving(on ? edge : null, reduced ? 0 : motion.fast);
  const moved = useAnimatedStyle(() => ({ transform: [{ translateY: -(lift?.get() ?? 0) }] }), [lift]);
  if (!shown) return null;
  return (
    <Animated.View
      pointerEvents={leaving ? "none" : "box-none"}
      style={[styles.place, edge === "below" ? { bottom: at + SPACE[2] } : { top: at + SPACE[2] }, moved]}
    >
      <Pill edge={edge} stays={!leaving} onPress={() => onPress(edge)} />
    </Animated.View>
  );
}

function Pill({ edge, stays, onPress }: { edge: Edge; stays: boolean; onPress: () => void }) {
  const { t } = useTranslation();
  const c = useColors();
  const glass = useFieldGlass();
  const { surface, back } = useFieldSurface(TOOL_H / 2, stays);
  const words = (
    <>
      <Icon name={edge === "below" ? "down" : "up"} size={14} color={c.muted} />
      <Text variant="footnote" style={styles.semibold} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
        {t("shell.unreadHint")}
      </Text>
    </>
  );
  return (
    <Animated.View style={glass ? null : [LEAVE, { opacity: stays ? 1 : 0 }]}>
      {/* The one at the top fades in where it stands: it would rise away from the list. */}
      <Rises glass={glass} {...(edge === "above" ? { entering: FADE_IN, from: 0 } : {})}>
        <PressScale
          onPress={onPress}
          haptic={false}
          fill={false}
          accessibilityRole="button"
          accessibilityLabel={t(edge === "below" ? "shell.unreadHintNext" : "shell.unreadHintPrevious")}
          hitSlop={(TOUCH - TOOL_H) / 2}
          style={[styles.pill, surface]}
          contentStyle={styles.main}
        >
          {back}
          {glass ? (
            <OnGlass on={stays} style={styles.line}>
              {words}
            </OnGlass>
          ) : (
            <View style={styles.line}>{words}</View>
          )}
        </PressScale>
      </Rises>
    </Animated.View>
  );
}

const LEAVE = {
  transitionProperty: "opacity" as const,
  transitionDuration: motion.fast,
  transitionTimingFunction: cubicBezier(0.23, 1, 0.32, 1),
};

const styles = StyleSheet.create({
  place: { position: "absolute", alignSelf: "center" },
  pill: { height: TOOL_H, borderRadius: TOOL_H / 2, borderCurve: "continuous" },
  main: {
    height: TOOL_H,
    borderRadius: TOOL_H / 2,
    justifyContent: "center",
    paddingLeft: SPACE[2],
    paddingRight: SPACE[3],
  },
  line: { flexDirection: "row", alignItems: "center", gap: SPACE[1] },
  semibold: { fontWeight: "600" },
});
