import type { TaskManagerView } from "@agenteschat/client";
import { WORK_TICK_MS } from "@agenteschat/client/lib/agent-work";
import type { WorkItem } from "@agenteschat/client/lib/working";
import type { AgentColorName } from "@agenteschat/ui/agent/engine";
import { useIsFocused } from "expo-router";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { useAppActive } from "@/lib/useAppActive";
import {
  CardStrip,
  Pressable,
  PressScale,
  STRIP_GAP,
  StripButton,
  Text,
  textLineOf,
  useFontScale,
  useReducedMotion,
  useTheme,
} from "@/ui";
import { CLOSES_UP, FADE_IN, FADE_IN_LATE, LIFT_OUT } from "@/ui/entrances";
import { router } from "@/ui/navigation";
import { useContentWidth, useReadableSide } from "@/ui/pane";
import { SPACE } from "@/ui/rhythm";
import { samePlain } from "../chats/rowFacts";
import { AgentFace } from "../shared/Face";
import { useDirectory, useMeId, useNow } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { usePresenceOf } from "../status/hooks";
import { useTasksToday } from "../task-manager/hooks";
import { atWorkIds, type CardSeen, cardNow, stripAgents } from "./at-work";
import type { TeamState } from "./team-list";
import { WorkSteps } from "./WorkSteps";
import { WorkWindow } from "./WorkWindow";
import { cardSeen, type WorkCardFacts, workCardFacts } from "./work-card";

/** How often it asks what each one is doing, and, with nobody at work, whether the server has a task manager at all. */
const WORKING_POLL_MS = 5_000;
const QUIET_POLL_MS = 15_000;
/** How long after the place came in front the strip still follows who works: what it just asked for lands in it. */
const SETTLES_MS = 1_500;
/** Only this many cards ask for the picture of what they see: each is a screenshot, and the eye has two at once. */
const PICTURES = 3;
/** The cards whose face moves, as a list's first rows; an aura turns on all of them. */
const LIVE_CARDS = 3;
/** A card's side, which grows with the words, so far. */
const CARD = 236;
const CARD_GROWS = 1.4;
const FACE = 36;

/** What a card does besides opening its work: one object for all of them. */
export interface WorkDoors {
  /** The agent's own page. */
  page: (agentId: string) => void;
  /** Its menu, at the finger. */
  hold: (agentId: string) => void;
}

/**
 * Who is at work now, on top of Agentes: a card each, with what it is on, a window on what it has open and its steps in
 * pixels. A press opens the work itself, one on the face the agent. It ends on "See all", the task manager.
 *
 * Agents start and end by themselves all the time. While somebody looks at the strip a card keeps its place and says
 * how its work went, and who starts comes in at its end; it is told anew when the place comes in front again, or on a
 * pull. It asks by itself, so the list under it isn't drawn again for what a card says.
 */
export function AtWorkStrip({
  states,
  work,
  ready,
  afresh,
  onMissing,
  doors,
}: {
  states: ReadonlyMap<string, TeamState>;
  work: readonly WorkItem[];
  /** Who works has been read. */
  ready: boolean;
  /** Who works is being read again. */
  afresh: boolean;
  /** Told whether this server has no task manager: then nothing leads to one. */
  onMissing: (missing: boolean) => void;
  doors: WorkDoors;
}) {
  const { t } = useTranslation();
  const active = useAppActive();
  const looked = useIsFocused() && active;
  const settled = useSettled(looked);
  const drawn = useRef<readonly string[] | null>(null);
  const ids = ready ? stripAgents(atWorkIds(states, work), settled && !afresh ? drawn.current : null) : NOBODY;
  useLayoutEffect(() => {
    drawn.current = ready ? ids : null;
  });
  const tasks = useTasksToday({ pollMs: ids.length > 0 ? WORKING_POLL_MS : QUIET_POLL_MS });
  const missing = tasks.isError && !tasks.data;
  useEffect(() => onMissing(missing), [missing, onMissing]);
  const cards = useWorkCards(ids, states, tasks.data);
  const reduced = useReducedMotion();
  const page = useContentWidth() - 2 * useReadableSide();
  const width = Math.min(page, Math.round(CARD * Math.min(useFontScale(), CARD_GROWS)));
  const label = t("mobile.agents.workingSection");
  const all = t("home.seeAll");
  return (
    <View>
      {cards.length > 0 ? (
        <Animated.View entering={reduced ? undefined : FADE_IN_LATE} exiting={reduced ? undefined : LIFT_OUT}>
          <CardStrip label={label} widths={cards.map(() => width)}>
            <Cards cards={cards} width={width} looked={looked} doors={doors} />
            {missing ? null : (
              <StripButton
                icon="list"
                label={all}
                said={`${all}, ${t("mobile.taskManager.title")}`}
                onPress={() => router.push("/task-manager")}
              />
            )}
          </CardStrip>
        </Animated.View>
      ) : null}
    </View>
  );
}

const NOBODY: readonly string[] = [];

/** Whether the place has been in front for a moment, so what changes now changes before the person's eyes. */
function useSettled(looked: boolean): boolean {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!looked) return;
    const timer = setTimeout(() => setSettled(true), SETTLES_MS);
    return () => {
      clearTimeout(timer);
      setSettled(false);
    };
  }, [looked]);
  return looked && settled;
}

interface OneCard {
  id: string;
  facts: WorkCardFacts;
  color: AgentColorName;
}

/** What each card says now, the same object while nothing in it changes; each remembers its work for when it ends. */
function useWorkCards(
  ids: readonly string[],
  states: ReadonlyMap<string, TeamState>,
  view: Pick<TaskManagerView, "tasks" | "ended"> | undefined,
): OneCard[] {
  const { t, i18n } = useTranslation();
  const dir = useDirectory();
  const meId = useMeId();
  const presence = usePresenceOf();
  const now = useNow(WORK_TICK_MS);
  const kept = useRef<ReadonlyMap<string, { facts: WorkCardFacts; seen: CardSeen | null }>>(new Map());
  const ctx = {
    t,
    locale: i18n.language,
    now,
    meId,
    agentName: (id: string) => dir.agentById.get(id)?.name,
  };
  const cards = ids.flatMap((id) => {
    const agent = dir.agentById.get(id);
    if (!agent) return [];
    const before = kept.current.get(id);
    const seen = before?.seen ?? null;
    const state = states.get(id);
    const card = cardNow(id, state, view, seen);
    const next = workCardFacts(agent, card, { state, seen, own: presence.agent(id)?.line?.text ?? null }, ctx);
    const facts = before && samePlain(before.facts, next) ? before.facts : next;
    return [{ id, facts, color: agentLook(agent).color, seen: cardSeen(card, facts, seen) }];
  });
  useLayoutEffect(() => {
    kept.current = new Map(cards.map(({ id, facts, seen }) => [id, { facts, seen }]));
  });
  return cards;
}

function Cards({
  cards,
  width,
  looked,
  doors,
}: {
  cards: readonly OneCard[];
  width: number;
  looked: boolean;
  doors: WorkDoors;
}) {
  const moves = useReducedMotion() ? null : { entering: FADE_IN, exiting: LIFT_OUT, layout: CLOSES_UP };
  const onScreen = cards.filter(({ facts }) => facts.window.kind === "page" || facts.window.kind === "screen");
  const pictured = new Set(onScreen.slice(0, PICTURES).map((card) => card.id));
  return (
    // As the whole of them comes and goes none has a motion of its own. In one view: it wraps several children one by
    // one, and then none leaves with its own.
    <LayoutAnimationConfig skipEntering skipExiting>
      <View collapsable={false} style={styles.cards}>
        {cards.map(({ id, facts, color }, i) => (
          <Animated.View key={id} {...moves}>
            <WorkCard
              agentId={id}
              facts={facts}
              color={color}
              width={width}
              live={i < LIVE_CARDS}
              pictured={looked && pictured.has(id)}
              doors={doors}
            />
          </Animated.View>
        ))}
      </View>
    </LayoutAnimationConfig>
  );
}

/** One agent at work. Its height adds up from its parts, whatever each says: a card's news never moves the strip. */
const WorkCard = memo(function WorkCard({
  agentId,
  facts,
  color,
  width,
  live,
  pictured,
  doors,
}: {
  agentId: string;
  facts: WorkCardFacts;
  color: AgentColorName;
  width: number;
  live: boolean;
  pictured: boolean;
  doors: WorkDoors;
}) {
  const { t } = useTranslation();
  const { colors: c, scheme } = useTheme();
  const line = textLineOf("small", useFontScale()).height;
  const page = () => doors.page(agentId);
  return (
    <PressScale
      onPress={() => router.push(facts.opens)}
      onLongPress={() => doors.hold(agentId)}
      accessibilityRole="button"
      accessibilityLabel={facts.said}
      accessibilityActions={[{ name: "page", label: t("profile.viewProfile") }]}
      onAccessibilityAction={page}
      style={[
        styles.card,
        { width, backgroundColor: scheme === "dark" ? c.raised : c.bg, boxShadow: `0px 0px 0px 0.5px ${c.line2}` },
      ]}
      contentStyle={styles.inside}
    >
      <View style={styles.head}>
        {/* The words of the card name the agent; a screen reader opens its page by the card's own action. */}
        <Pressable accessible={false} onPress={page} hitSlop={SPACE[2]}>
          <AgentFace agentId={agentId} size={FACE} mode={facts.on ? "run" : "idle"} live={live} />
        </Pressable>
        <View style={styles.who}>
          <Text variant="cardTitle" numberOfLines={1}>
            {facts.name}
          </Text>
          <Text variant="footnote" tone={facts.calls ? "ink" : "muted"} numberOfLines={1}>
            {facts.stands}
          </Text>
        </View>
      </View>
      <Text variant="small" tone="ink" numberOfLines={2} style={[styles.what, { height: 2 * line }]}>
        {facts.what}
      </Text>
      <WorkWindow
        agentId={agentId}
        color={color}
        shown={facts.window}
        doing={facts.doing}
        on={facts.on}
        since={facts.since}
        pictured={pictured}
      />
      <View style={styles.steps}>
        <WorkSteps color={color} steps={facts.steps} />
      </View>
    </PressScale>
  );
});

const styles = StyleSheet.create({
  cards: { flexDirection: "row", gap: STRIP_GAP },
  // An agent's own shape: what one of them says has its tight corner at its lower left.
  card: {
    borderRadius: 20,
    borderBottomLeftRadius: 6,
    borderCurve: "continuous",
  },
  inside: { padding: SPACE[4] },
  head: { flexDirection: "row", alignItems: "center", gap: SPACE[3] },
  who: { flex: 1, minWidth: 0 },
  what: { marginTop: SPACE[2], marginBottom: SPACE[3] },
  steps: { marginTop: SPACE[3] },
});
