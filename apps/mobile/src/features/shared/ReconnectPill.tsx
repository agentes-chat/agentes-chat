import { type ReconnectCause, reconnectCause, useApi, useReconnectCause } from "@agenteschat/client";
import { useNetworkState } from "expo-network";
import { useFocusEffect } from "expo-router/react-navigation";
import { useCallback, useEffect, useId } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, useWindowDimensions, View, type ViewStyle } from "react-native";
import Animated from "react-native-reanimated";
import { useRealtime } from "@/providers/realtime";
import { CHROME_MAX_SCALE, FADE_IN, LineIcon, motion, Pressable, Text, TextCap, useTheme, weights } from "@/ui";
import { router } from "@/ui/navigation";
import { SCREEN_X, SPACE, TOOL_H, TOUCH } from "@/ui/rhythm";
import { createValueStore, useValueOf } from "../chat/screen/hooks";

const ICON = { device: "wifi", server: "cloud", signedOut: "lock" } as const;

/** Why the live connection is down and what reads it again; null while there is nothing to say. */
const said = createValueStore<{ cause: ReconnectCause; retry: () => void } | null>(null);
export const useReconnecting = () => useValueOf(said);
/** The height of the line over the pages; 0 while there is none. */
export const reconnectRoom = createValueStore(0);
/** What is open over the page in sight with a line of its own, the one in front last. */
const over = createValueStore<readonly string[]>([]);

/**
 * A dropped live connection, said small and late: nothing for its first two minutes (it retries by itself), then
 * `ReconnectLine` at the top of the pages (`CallTop`), of an open sheet (its head) and of a call's page. Draws nothing.
 */
export function ReconnectPill() {
  const api = useApi();
  const { connection, status } = useRealtime();
  const network = useNetworkState();
  const offline = network.isConnected === false || network.isInternetReachable === false;
  const { cause, recheck } = useReconnectCause(status, () => reconnectCause(offline, () => api.account.me()));
  // biome-ignore lint/correctness/useExhaustiveDependencies: `recheck` is new at each render and always does the same
  useEffect(() => {
    if (!cause) return;
    const retry = () => {
      connection?.checkAlive();
      recheck();
    };
    said.set({ cause, retry });
    return () => said.set(null);
  }, [cause, connection]);
  return null;
}

/**
 * Why the connection is down, and one way out: one line on the ground it is put on, which makes room for it. Said once:
 * under an open sheet or a call's page, the one behind (`page`: the pages') keeps its room without its words. `tone`:
 * theirs, for a ground the quiet one doesn't read on.
 */
export function ReconnectLine({
  page = false,
  tone = "muted",
  style,
}: {
  page?: boolean;
  tone?: "muted" | "ink2";
  style?: ViewStyle;
}) {
  const { t } = useTranslation();
  const { colors, reducedMotion: reduced } = useTheme();
  const { width } = useWindowDimensions();
  const id = useId();
  // A sheet of a screen with a page pushed over it is still mounted, only hidden: it takes no words from that page.
  useFocusEffect(
    useCallback(() => {
      if (page) return;
      over.set([...over.get(), id]);
      return () => over.set(over.get().filter((other) => other !== id));
    }, [page, id]),
  );
  const front = useValueOf(over).at(-1);
  const behind = front !== undefined && front !== id;
  const now = useReconnecting();
  if (!now) return null;
  const { cause, retry } = now;
  return (
    <Animated.View
      entering={reduced ? undefined : FADE_IN}
      accessibilityRole="alert"
      accessibilityElementsHidden={behind}
      importantForAccessibility={behind ? "no-hide-descendants" : "auto"}
      pointerEvents={behind ? "none" : "auto"}
      style={[styles.line, style, reduced ? null : FADES, behind && styles.behind]}
    >
      <TextCap max={CHROME_MAX_SCALE}>
        <View style={styles.why}>
          {width < ROOM ? null : <LineIcon variant="footnote" name={ICON[cause]} size={16} color={colors[tone]} />}
          <Text variant="footnote" tone={tone} style={styles.words}>
            {t(`reconnect.${cause}`)}
          </Text>
        </View>
        {/* No `Button`: its words are a size over the line's. */}
        <Pressable
          accessibilityRole="button"
          hitSlop={SLOP}
          onPress={cause === "signedOut" ? () => router.replace("/sign-in") : retry}
          style={({ pressed }) => [styles.act, pressed && styles.pressed]}
        >
          <Text variant="footnote" tone="ink" style={styles.word}>
            {t(cause === "signedOut" ? "reconnect.signIn" : "reconnect.retry")}
          </Text>
        </Pressable>
      </TextCap>
    </Animated.View>
  );
}

/** Its words, as a sheet opens over them and as it goes. */
const FADES = { transitionProperty: "opacity" as const, transitionDuration: motion.base };

const LINE = TOOL_H;
/** On a narrower phone the longest languages need the icon's room to stay on one line, most of all in a short sheet. */
const ROOM = 390;
/** A finger's target, past the line. */
const SLOP = { top: (TOUCH - LINE) / 2, bottom: (TOUCH - LINE) / 2, left: SPACE[2], right: SCREEN_X };

const styles = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "center", gap: SPACE[2], paddingHorizontal: SCREEN_X },
  behind: { opacity: 0 },
  why: { flex: 1, flexDirection: "row", gap: SPACE[2] },
  words: { flex: 1 },
  act: { minHeight: LINE, justifyContent: "center" },
  pressed: { opacity: 0.7 },
  word: { fontWeight: weights.semibold },
});
