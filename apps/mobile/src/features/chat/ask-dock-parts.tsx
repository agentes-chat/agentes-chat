import { askKindWords } from "@agenteschat/client/lib/approval-words";
import { createContext, useContext, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { type LayoutChangeEvent, StyleSheet, View } from "react-native";
import { ACT_LINE, Icon, type IconName, PressScale, Text } from "@/ui";
import { BUBBLE_X, SPACE, TOUCH } from "@/ui/rhythm";
import { os } from "@/ui/Text";
import { typeStyle, weightOn, weights } from "@/ui/type-scale";
import { useBubblePart } from "../shared/bubble-part";
import { useColors } from "../shared/hooks";
import { tapHaptic } from "../shared/parts";
import type { AskKind, AskStore, DockState } from "./ask-store";

/**
 * The parts of the request dock (ADR 0273's cards over the composer, the web's `RequestDock`) that the request card
 * itself draws: whether it is drawn in the dock, where it stands among the ones waiting there, and the stub it leaves
 * in its message. The dock (`AskDock`) draws the cards; these import none, so every card can read them.
 */

/** What a card drawn in the dock (`AskDock`), not in its message, is told there. */
export interface InDock {
  /** The agent this conversation is with (a DM's), whose request needs no face; null in a room of several. */
  own: string | null;
  /** How tall its words are and how much of them shows: the dock leaves a drag on them to their scroll. */
  scroll: { onLayout: (e: LayoutChangeEvent) => void; onContentSizeChange: (width: number, height: number) => void };
}
export const InDockContext = createContext<InDock | null>(null);

export const useInDock = () => useContext(InDockContext) !== null;

const NO_DOCK: DockState = { entries: [], front: null, folded: false, flash: 0 };
const none = () => () => {};

/** The dock's entries, its front and its fold, redrawn when they change. */
export function useDockState(store: AskStore | null): DockState {
  return useSyncExternalStore(store ? store.subscribeDock : none, store ? store.getDock : () => NO_DOCK);
}

/**
 * Whether any of the requests `ids` is drawn in the dock, so their message keeps a stub: one waiting, or one just
 * decided there whose card still says so. Redrawn only when that changes, so every card of a conversation may ask.
 */
export function useDockedHere(store: AskStore | null, ids: readonly string[], on: boolean): boolean {
  return useSyncExternalStore(store && on ? store.subscribeDock : none, () => Boolean(on && store?.docked(ids)));
}

/**
 * Where the front request stands among the ones waiting ("1 de 3"), on its title's line: a touch brings the next one
 * forward, round.
 */
export function AskDockStep({ store }: { store: AskStore }) {
  const { t } = useTranslation();
  const dock = useDockState(store);
  const at = dock.entries.findIndex((e) => e.messageId === dock.front) + 1;
  const words = t("ask.dock.count", { at, count: dock.entries.length });
  return (
    <PressScale
      onPress={() => store.step(1)}
      accessibilityRole="button"
      accessibilityLabel={[words, t("ask.dock.next")].join(". ")}
      fill={false}
      hitSlop={{ left: SPACE[2] }}
      contentStyle={styles.step}
    >
      <Text variant="footnote" tone="muted" style={styles.count} accessibilityLiveRegion="polite">
        {words}
      </Text>
    </PressScale>
  );
}

/** What each docked kind is, as a picture at the start of its stub (the web's `STUB_ICONS`). */
const STUB_ICONS: Partial<Record<AskKind, IconName>> = {
  approval: "shield",
  secret: "key",
  question: "help",
  location: "pin",
  browser: "globe",
  desktop: "laptop",
  proposal: "bulb",
  agent: "agent",
  code: "code",
};

/**
 * A docked request's place in its message: its kind's icon, what it asks and "View". Pressed, its
 * card comes to the front of the dock, open. Among bubbles its icon starts where their words do (the web's `rq-stub`).
 */
export function AskStub({ store, ids }: { store: AskStore; ids: readonly string[] }) {
  const { t } = useTranslation();
  const c = useColors();
  const bubbled = useBubblePart() !== null;
  const ask = store.waitingOf(ids);
  if (!ask) return null;
  const kind = askKindWords(t, ask.kind, true);
  return (
    <PressScale
      onPress={() => {
        tapHaptic();
        store.show(ask.messageId);
      }}
      accessibilityRole="button"
      accessibilityLabel={[kind, ask.what, t("ask.dock.below")].filter(Boolean).join(" · ")}
      fill={false}
      style={styles.stub}
      contentStyle={[styles.stubRow, bubbled ? styles.stubInBubbles : null]}
    >
      <View style={styles.stubIcon}>
        <Icon name={STUB_ICONS[ask.kind] ?? "clock"} size={16} color={c.muted} />
      </View>
      <View style={styles.stubWords}>
        <View style={[ACT_LINE.row, styles.line]}>
          <Text variant="footnote" tone="ink2" style={styles.strong}>
            {kind}
          </Text>
          <Text variant="footnote" tone="muted" style={styles.strong}>
            {`${t("ask.dock.below")} ↓`}
          </Text>
        </View>
        {ask.what ? (
          <Text variant="footnote" tone="muted" numberOfLines={2}>
            {ask.what}
          </Text>
        ) : null}
      </View>
    </PressScale>
  );
}

const styles = StyleSheet.create({
  // A finger's height around a line of small words, their room before the ⋯ its own.
  step: { minHeight: TOUCH, justifyContent: "center", paddingLeft: SPACE[2] },
  count: { fontVariant: ["tabular-nums"] },
  // The whole row is a target of at least 44, including when "View" moves below the words.
  stub: {
    alignSelf: "flex-start",
    maxWidth: "100%",
  },
  stubRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: SPACE[2],
    minHeight: 44,
    paddingVertical: SPACE[3],
  },
  // Among bubbles: from their edge, the icon on their words' edge.
  stubInBubbles: { paddingHorizontal: BUBBLE_X },
  // The icon on the words' first line: a line's height, centred in it.
  stubIcon: { height: typeStyle(os, "footnote").lineHeight, justifyContent: "center" },
  // Give the preview the whole column. Beside "View", larger text could leave it just one word per line.
  stubWords: { flexShrink: 1, minWidth: 0, gap: SPACE[1] },
  // Let the action move below the title before either word would break in the middle.
  line: { justifyContent: "space-between", rowGap: SPACE[1], columnGap: SPACE[2] },
  strong: { maxWidth: "100%", fontWeight: weightOn(os, weights.semibold) },
});
