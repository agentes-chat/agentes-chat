import type { WorkTone } from "@agenteschat/client/lib/long-work";
import { type ReactNode, useContext, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View, type ViewInstance } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { Button, Chip, type IconName, LineIcon, RowPressable, Text, useReducedMotion } from "@/ui";
import { CHAT_CARD_EDGES, SPACE, TOUCH } from "@/ui/rhythm";
import { AgentFace } from "../shared/Face";
import { useColors } from "../shared/hooks";
import { tapHaptic } from "../shared/parts";
import { OpenedMessagesContext } from "./ClippedMessage";
import { keepOpen, keptOpen } from "./kept-sizes";
import { CHAT_TEXT_MAX_SCALE, chatQuietOf, TASK_ROW, taskRowStacks } from "./logic";
import { useBodyWidth, useIsPage, useMessageCardFrame, useRowLook } from "./look";
import { useRowDirectory } from "./row-data";
import { useRowEnv } from "./row-env";

/** A state's mark, in front of its word once the row is open. At work it is the agent's face in its aura. */
const TONE_ICON: Record<Exclude<WorkTone, "working">, IconName> = {
  waiting: "clock",
  queued: "clock",
  done: "check",
  failed: "x",
  stopped: "pause",
};

/**
 * Work in a chat, whoever does it, as one row (the web's `TaskLineRow`, ADR 0335): its name, who has it when the message
 * around it isn't theirs, and how it stands. Pressed, it opens under itself with the rest. Closed at first, also when it
 * waits on the reader: several rows at once would bury the one word that matters.
 */
export function TaskRow({
  number,
  title,
  agentId,
  workerId,
  tone,
  icon,
  asks = false,
  state,
  children,
  way,
  stop,
  time,
  keep,
}: {
  number?: number | undefined;
  title: string;
  /** Who has it, said on the row. */
  agentId?: string | null;
  /** Who works on it, when the message around it already says so. */
  workerId?: string;
  tone: WorkTone;
  /** In place of the tone's own mark. */
  icon?: IconName;
  asks?: boolean;
  /** Null until it is known. */
  state: string | null;
  /** What it said, does or asks. */
  children?: ReactNode;
  /** The one way in. */
  way: { label: string; onPress: () => void } | null;
  stop?: { onPress: () => void; pending: boolean } | null;
  time?: string | null;
  /** Whether it is open is kept by this key (`keptOpen`): the list unmounts a row that leaves the screen. */
  keep: string;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const reduced = useReducedMotion();
  const screen = useContext(OpenedMessagesContext);
  const card = useMessageCardFrame();
  const quiet = useQuietText();
  // Its words stand on the edge of the message's own.
  const pad = CHAT_CARD_EDGES[card.bubble ? "bubbles" : "lines"].x;
  const room = Math.min(useBodyWidth(), TASK_ROW.max) - 2 * pad;
  const { fontScale } = useRowEnv();
  const agent = useRowDirectory().anyAgent(agentId ?? "");
  const [open, setOpen] = useState(() => keptOpen(keep));
  const pressed = useRef(false);
  const box = useRef<ViewInstance>(null);
  const working = tone === "working";
  const stacked = open || taskRowStacks({ room, fontScale, state: state ?? "", face: Boolean(agent) });
  const name = number ? `#${number} ${title}` : title;
  const toggle = () => {
    tapHaptic();
    pressed.current = true;
    keepOpen(keep, !open);
    setOpen(!open);
    screen?.grows(!open);
    if (!open) screen?.shows(() => box.current);
  };
  const who = agent ? (
    <View style={[styles.who, stacked && (open ? styles.whole : styles.cut)]}>
      <AgentFace
        agentId={agent.id}
        size={TASK_ROW.face}
        framed
        live={false}
        mode={working ? "run" : "idle"}
        auraSize={TASK_ROW.face}
      />
      {stacked ? (
        <Text
          variant="footnote"
          tone="muted"
          numberOfLines={open ? undefined : 1}
          style={styles.shrink}
          maxFontSizeMultiplier={CHAT_TEXT_MAX_SCALE}
        >
          {agent.name}
        </Text>
      ) : null}
    </View>
  ) : null;
  const chip = state ? (
    <View style={styles.state}>
      <Chip
        label={state}
        tone={asks ? "wait" : "neutral"}
        {...(!open || (working && !workerId)
          ? {}
          : working
            ? { leading: <AgentFace agentId={workerId} size={14} mode="run" live={false} /> }
            : { icon: icon ?? TONE_ICON[tone as Exclude<WorkTone, "working">] })}
      />
    </View>
  ) : null;
  return (
    <View style={styles.row}>
      {card.face}
      <View ref={box} collapsable={false} style={[styles.box, card.style]}>
        <RowPressable
          onPress={toggle}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={[name, agent?.name, state].filter(Boolean).join(", ")}
          style={[styles.head, { paddingHorizontal: pad }]}
        >
          <View style={[styles.line, open && styles.top]}>
            <Text
              variant="small"
              tone="ink"
              numberOfLines={open ? undefined : 1}
              style={[styles.title, quiet]}
              maxFontSizeMultiplier={CHAT_TEXT_MAX_SCALE}
            >
              {name}
            </Text>
            {stacked ? null : who}
            {stacked ? null : chip}
            {/* On the first line of an open title that wraps. */}
            <LineIcon
              variant="small"
              {...(quiet ? { text: quiet, grown: true } : {})}
              name={open ? "chev" : "right"}
              size={TASK_ROW.chevron}
              color={c.muted}
            />
          </View>
          {stacked && (who || chip) ? (
            <View style={[styles.line, open && styles.wraps]}>
              {who}
              {chip}
            </View>
          ) : null}
        </RowPressable>
        {open ? (
          <Animated.View
            entering={reduced || !pressed.current ? undefined : FadeIn.duration(200)}
            style={[styles.body, { paddingHorizontal: pad }]}
          >
            {children}
            {time ? (
              <TaskWords quiet tone="muted">
                {time}
              </TaskWords>
            ) : null}
            {way || stop ? (
              <View style={styles.foot}>
                {way ? <Button variant="secondary" size="sm" label={way.label} onPress={way.onPress} /> : null}
                {stop ? (
                  <Button
                    // Alone, on the words' edge as the way in would be.
                    variant={way ? "ghost" : "secondary"}
                    size="sm"
                    label={t("work.stop")}
                    hint={title}
                    loading={stop.pending}
                    onPress={stop.onPress}
                  />
                ) : null}
              </View>
            ) : null}
          </Animated.View>
        ) : null}
      </View>
    </View>
  );
}

/** The conversation's quiet size (`chatQuietOf`); outside one, the variant's own. */
export function useQuietText() {
  const { text } = useRowLook();
  const page = useIsPage();
  return text ? chatQuietOf(text, page) : undefined;
}

/** Words inside an open row, at the conversation's own size. `quiet`: a fact under them (a time). */
export function TaskWords({
  children,
  tone = "ink2",
  quiet = false,
  lines,
}: {
  children: string;
  tone?: "ink" | "ink2" | "muted";
  quiet?: boolean;
  lines?: number;
}) {
  const size = useQuietText();
  return (
    <Text
      variant={quiet ? "footnote" : "small"}
      tone={tone}
      numberOfLines={lines}
      style={quiet ? undefined : size}
      maxFontSizeMultiplier={CHAT_TEXT_MAX_SCALE}
    >
      {children}
    </Text>
  );
}

const styles = StyleSheet.create({
  row: { alignSelf: "stretch", maxWidth: TASK_ROW.max },
  // The press lights the whole head, inside the card's corners.
  box: { overflow: "hidden" },
  head: {
    minHeight: TOUCH,
    justifyContent: "center",
    gap: SPACE[1],
    paddingVertical: SPACE[2],
  },
  line: { flexDirection: "row", alignItems: "center", gap: SPACE[2] },
  title: { flex: 1, minWidth: 0, fontWeight: "600" },
  who: { flexDirection: "row", alignItems: "center", gap: SPACE[2], minWidth: 0 },
  top: { alignItems: "flex-start" },
  // Open, a name too long to stand beside the state is whole on a line of its own.
  wraps: { flexWrap: "wrap", rowGap: SPACE[1] },
  whole: { flexGrow: 1, flexShrink: 1, maxWidth: "100%" },
  // Closed, it gives way, down to its face and the start of the name beside a state in large text.
  cut: { flex: 1, minWidth: TASK_ROW.face + TOUCH },
  shrink: { flexShrink: 1, minWidth: 0 },
  state: { flexShrink: 1 },
  body: { gap: SPACE[2], paddingBottom: SPACE[3] },
  // Wrapped, one button's target ends where the next one's starts.
  foot: { flexDirection: "row", flexWrap: "wrap", columnGap: SPACE[2], rowGap: SPACE[3], marginTop: SPACE[1] },
});
