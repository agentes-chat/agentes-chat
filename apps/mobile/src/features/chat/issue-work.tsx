import { type Message, useIssue } from "@agenteschat/client";
import { type HandedTask, type IssueWorkRef, issueTakenOf } from "@agenteschat/client/lib/issues";
import { viewRefsOf } from "@agenteschat/client/lib/surface-view";
import { breaksAfterSlashes } from "@agenteschat/client/lib/text";
import { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Disclosure, Icon, type IconName, LineIcon, MESSAGE_CARD_X, PressScale, Text, TOUCH, useTheme } from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { openComputer } from "../computer/AgentComputerRow";
import { StateChip } from "../issues/parts";
import { BubblePartContext } from "../shared/bubble-part";
import { useColors, useOrgId } from "../shared/hooks";
import { useSurface } from "../shared/parts";
import { useWatchableComputer } from "./DmComputerButton";
import { incomingFill } from "./logic";
import { liftedEdge, plateInset, RowPartContext, useCardTop, useMessageCardFrame, useRowLook } from "./look";
import { useRowDirectory, useRowMeId } from "./row-data";
import { TaskLine } from "./WorkLine";

/**
 * "Ask Ada to implement" (as on the web): the root of the work thread in the
 * DM is this card ("Você pediu a issue #24", the title, its live state, "Ver
 * issue"); the agent's instructions never show in the chat.
 */
export function IssueWorkCard({ work, authorId }: { work: IssueWorkRef; authorId: string | null }) {
  const { t } = useTranslation();
  const c = useColors();
  const cardTop = useCardTop();
  const frame = useMessageCardFrame();
  const orgId = useOrgId();
  const meId = useRowMeId();
  const dir = useRowDirectory();
  const issue = useIssue(orgId, work.number);
  const current = issue.data?.id === work.issueId ? issue.data : null;
  const asker = authorId && authorId !== meId ? dir.nameOf({ type: "person", id: authorId }) : "";
  return (
    <PressScale
      onPress={() => router.push(`/issues/${work.number}`)}
      accessibilityRole="button"
      accessibilityLabel={`${t("chat.issueWork.label")}: #${work.number} ${current?.title ?? work.title}`}
      accessibilityHint={t("chat.issueWork.view")}
      // The card's own size: the press area never grows past it.
      fill={false}
      style={[styles.cardBox, frame.style, cardTop]}
      contentStyle={styles.card}
    >
      <View style={styles.head}>
        {/* The icon alone: no tile inside the card. */}
        <Icon name="issue" size={15} color={c.ink2} />
        <Text variant="cardKind" style={styles.grow} numberOfLines={1}>
          {asker ? t("chat.issueWork.askedBy", { name: asker }) : t("chat.issueWork.asked")} #{work.number}
        </Text>
        {current ? <StateChip issue={current} /> : null}
      </View>
      <Text variant="cardTitle" numberOfLines={3}>
        {current?.title ?? work.title}
      </Text>
      <View style={styles.foot}>
        <Text variant="label" tone="ink2">
          {t("chat.issueWork.view")}
        </Text>
        <Disclosure />
      </View>
    </PressScale>
  );
}

/**
 * Under the message a task came from: the task's row, live here until it is done. It stands on its own among the
 * messages, on their column, in what their own cards are drawn in: in bubbles, someone else's bubble.
 */
export const IssueTakenLine = memo(function IssueTakenLine({ message, gap }: { message: Message; gap: number }) {
  const look = useRowLook();
  const { colors, scheme } = useTheme();
  const { wallpaper } = look;
  const bubbled = look.style === "bubbles";
  const part = useMemo(
    () =>
      bubbled ? { fill: incomingFill(colors, scheme, wallpaper), edge: wallpaper ? liftedEdge(scheme) : null } : null,
    [bubbled, colors, scheme, wallpaper],
  );
  const taken = issueTakenOf(message.meta);
  if (!taken) return null;
  const author = message.author.type === "agent" ? message.author.id : null;
  return (
    <View style={[plateInset(look), { marginTop: gap }]}>
      <BubblePartContext.Provider value={part}>
        <RowPartContext.Provider value={0}>
          <TaskLine {...taken} agentId={taken.agentId ?? author} keep={message.id} />
        </RowPartContext.Provider>
      </BubblePartContext.Provider>
    </View>
  );
});

/**
 * The tasks the right hand handed on in this reply (ADR 0137 §13), a live row each, as on the web. `tasks`: the reply's,
 * but those a hand-off card here follows (`chippedTasksOf`).
 */
export function HandedTaskRows({ messageId, tasks }: { messageId: string; tasks: readonly HandedTask[] }) {
  const cardTop = useCardTop();
  return (
    <View style={[styles.tasks, cardTop]}>
      {tasks.map((task) => (
        <TaskLine
          key={task.issueId}
          issueId={task.issueId}
          number={task.number}
          title={task.title}
          agentId={task.agentId}
          keep={messageId}
        />
      ))}
    </View>
  );
}

/**
 * The pages a reply sent a link to on the outside chat (`meta.views`), as on the web: the same reply's buttons here,
 * each opening that page in the app for whoever the app lets open it. The board, a task, an agent's computer.
 */
export function ViewChips({ message }: { message: Message }) {
  const views = viewRefsOf(message.meta);
  if (views.length === 0) return null;
  return (
    <View style={styles.chips}>
      {views.map((v) =>
        v.kind === "screen" ? (
          <ScreenViewChip key={`${v.kind}-${v.id}`} agentId={v.id} />
        ) : v.kind === "task" && v.number ? (
          <TaskViewChip key={`${v.kind}-${v.id}`} id={v.id} number={v.number} />
        ) : (
          <BoardViewChip key={`${v.kind}-${v.id}`} />
        ),
      )}
    </View>
  );
}

function BoardViewChip() {
  const { t } = useTranslation();
  // The board as a list: a task's chip below it keeps the task's mark, so the two read apart.
  return <ViewChip icon="list" title={t("surface.view.title.board")} onPress={() => router.push("/issues")} />;
}

function TaskViewChip({ id, number }: { id: string; number: number }) {
  const orgId = useOrgId();
  const issue = useIssue(orgId, number);
  // A task this person may not open, or one deleted since, has no button, nor one still being checked.
  if (!issue.data || issue.data.id !== id) return null;
  return (
    <ViewChip icon="issue" title={`#${number} ${issue.data.title}`} onPress={() => router.push(`/issues/${number}`)} />
  );
}

function ScreenViewChip({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const agent = useRowDirectory().agentById.get(agentId);
  const computer = useWatchableComputer(agentId);
  if (!agent || !computer) return null;
  return (
    <ViewChip
      icon="laptop"
      title={t("surface.view.title.screen", { name: agent.name })}
      onPress={() => openComputer(agentId)}
    />
  );
}

function ViewChip({ icon, title, onPress }: { icon: IconName; title: string; onPress: () => void }) {
  const c = useColors();
  const surface = useSurface();
  return (
    <PressScale
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={title}
      fill={false}
      style={[styles.chipBox, surface]}
      contentStyle={styles.chip}
    >
      <View style={styles.lines}>
        <LineIcon variant="small" name={icon} size={14} color={c.ink2} />
        {/* Whole, however long: a task's title is what the button opens. */}
        <Text variant="small" tone="ink" style={[styles.fit, styles.bold]}>
          {breaksAfterSlashes(title)}
        </Text>
      </View>
    </PressScale>
  );
}

const styles = StyleSheet.create({
  // One width, so their states end on one edge, a step apart.
  tasks: { gap: SPACE[1] },
  // One width for the message's buttons, 8 apart, as every card in a message (sized to their words they read ragged).
  chips: { gap: 8, marginTop: 6 },
  // A chip: its box (the color, the corner) and its one row of words, a finger's 44 tall.
  chipBox: { borderRadius: 14 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: TOUCH,
    paddingVertical: 6,
    paddingLeft: 12,
    paddingRight: 8,
  },
  fit: { flexShrink: 1, minWidth: 0 },
  // A title that wraps keeps its icon on its first line; one line still sits in the chip's middle.
  lines: { flexDirection: "row", alignItems: "flex-start", gap: 8, flexShrink: 1, minWidth: 0 },
  // The card's box, as every card in a message, and its content at the cards' padding.
  cardBox: { borderRadius: 20 },
  card: { paddingVertical: 14, paddingHorizontal: MESSAGE_CARD_X, gap: 8 },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  grow: { flex: 1, flexShrink: 1 },
  foot: { flexDirection: "row", alignItems: "center", gap: 4 },
  bold: { fontWeight: "600" },
});
