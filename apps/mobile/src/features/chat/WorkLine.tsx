import {
  type Channel,
  channelsQuery,
  type Issue,
  type LiveRun,
  type Message,
  useApi,
  useIssue,
  useOpensConversation,
  useRoutineAction,
  useRoutineRun,
  type WorkView,
  workRunOf,
} from "@agenteschat/client";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { type ConsultPairItem, workPairItem } from "@agenteschat/client/lib/consult-group";
import { relativeTime, timeAgo, upperFirst } from "@agenteschat/client/lib/format";
import { handedFinished, heldBack, lineWorkOf, runLineOf } from "@agenteschat/client/lib/issues";
import {
  blockedText,
  handedLine,
  handedRows,
  inWorkThread,
  workDestination,
  workLine,
  workPlanProgress,
} from "@agenteschat/client/lib/long-work";
import { can } from "@agenteschat/client/lib/permissions";
import { type RoutineRunRef, routineRunLine } from "@agenteschat/client/lib/routine-run-line";
import { isRunAtWork } from "@agenteschat/client/lib/routine-view";
import { plainWords, talkCardFailedFoot, talkCardWorkFoot, talkStateOfWork } from "@agenteschat/client/lib/talk-line";
import {
  jobQuestion,
  jobSaid,
  jobTitle,
  jobWay,
  routineRunTime,
  taskSaid,
  taskWay,
  waitsOnReader,
  workTime,
} from "@agenteschat/client/lib/task-line";
import { workNow } from "@agenteschat/client/lib/work";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { createContext, type ReactNode, useCallback, useContext, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, haptics, Icon, LineIcon, Pressable, Text, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { STAGE_ICON } from "../issues/logic";
import { useOpenConversation } from "../issues/useOpenConversation";
import { chatHref, routineHref } from "../links/logic";
import { AgentFace } from "../shared/Face";
import { useColors, useNow, useOrgId } from "../shared/hooks";
import { ownsIn } from "../shared/owner";
import { tapHaptic, useSurface } from "../shared/parts";
import { askToStop } from "../task-manager/hooks";
import { AgentTalkCard } from "./AgentTalkCard";
import { openConsultLine } from "./ConsultGroup";
import { useCardTop } from "./look";
import { useRowDirectory, useRowMeId } from "./row-data";
import { TaskRow, TaskWords } from "./TaskRow";

/** The conversation's list scrolls to one of its messages (false: it doesn't show it). */
export const JumpToMessageContext = createContext<((messageId: string) => boolean) | null>(null);

/** Long work's runs as this conversation hears them (`ChatLive.working`): what each work's line says it does now. */
export const WorkingRunsContext = createContext<Readonly<Record<string, LiveRun>> | null>(null);

/** A live work's minutes move every half minute; a finished one's line barely needs the clock (`useNow`). */
const LIVE_TICK_MS = 30_000;
const STILL_TICK_MS = 3_600_000;

/** The phone's long-work line (ADR 0121), as the web's WorkLine: how it stands, its last update and its actions. */
const useLine = (work: WorkView, inUpdatesThread?: boolean) => useLineOf(work)(work, inUpdatesThread);

/** `useLine` for a task whose work may not have started: the line of `current`, once there is one. */
function useLineOf(current: WorkView | null) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const meId = useRowMeId();
  const dir = useRowDirectory();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const live = current?.status === "live" || current?.status === "queued";
  const now = new Date(useNow(live ? LIVE_TICK_MS : STILL_TICK_MS));
  const stop = useMutation({
    mutationFn: (runId: string) => api.agents.cancelRun(orgId, runId),
    // A failure's toast, in the failure's tone (the ×), as every refusal in the app.
    onError: () => toast({ title: t("work.stopFailed"), icon: "x" }),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["org", orgId, "channel", current?.channelId] }),
  });
  // What each work does now, as this app hears it.
  const runs = useContext(WorkingRunsContext);
  return (work: WorkView, inUpdatesThread = false) => {
    const agent = dir.agentById.get(work.agentId);
    const agentName = agent?.name ?? "";
    const context = {
      locale: i18n.language || "pt-BR",
      now,
      meId,
      agentName,
      nameOf: (id: string) => dir.memberById.get(id)?.name ?? null,
      agentNameOf: (id: string) => dir.anyAgent(id)?.name,
      // As `mayStopRun` decides: who asked, who manages it, its owner or one who holds the role that answers for it
      // (ADR 0085, addendum of 2026-11-21). The server has the last word, in a toast.
      canStop: managesAgent(agent) || ownsIn(dir.memberById, meId, agent) || work.requestedByUserId === meId,
      inUpdatesThread,
    };
    const view = workLine(t, work, context);
    // At work: what it does now, from its run, in place of its last update (ADR 0121).
    const steps =
      work.status === "live" && work.state === "working"
        ? workNow(t, runs ? workRunOf({ runs: {}, finished: {}, aside: runs }, work.runId) : undefined, context.locale)
        : null;
    const runId = view.stop?.runId;
    return {
      view,
      steps,
      handed: () => handedLine(t, work, context),
      time: workTime(t, work, view.text, now.getTime(), context.locale),
      agentName,
      // Asked first: it ends work that can't be taken back.
      stop: runId
        ? {
            pending: stop.isPending,
            onPress: () =>
              askToStop(t, { runId }, work.title, agentName, () => {
                haptics.firm();
                stop.mutate(runId);
              }),
          }
        : null,
      t,
    };
  };
}

/** A message in the main timeline stays there when opened from a task or a progress card. */
export const workHref = (work: WorkView) => {
  const { threadId, messageId } = workDestination(work);
  return chatHref(work.channelId, threadId, messageId);
};

/** At most this many actions under the line: one row at the default text size, never a ragged second one. */
const MAX_ACTIONS = 3;

/**
 * The work on a task's screen: the screen's card (radius 20 with the cut corner, the raised surface and its lit top), as
 * the work card over it; the screen places it. Its text and the plan under it (`below`) share one column, 14 + mark 16 +
 * 10 = 40 from the card's left edge; its actions are words in that column.
 */
function Line({
  work,
  onThread,
  below,
  handed: asHanded,
}: {
  work: WorkView;
  onThread?: () => void;
  below?: ReactNode;
  /** Under the reply that handed it: "Handed to Atlas · working on it · step 3 of 5 · 2 min", Stop or the result. */
  handed?: boolean;
}) {
  const c = useColors();
  const surface = useSurface();
  const line = useLine(work);
  const { stop, t } = line;
  const h = asHanded ? line.handed() : null;
  // Handed: no task, thread or repeated question on the line (the chip, the messages and the card below say them).
  const view = h ? { ...line.view, ...h, task: null, threadId: null, question: null, update: null } : line.view;
  const jump = useContext(JumpToMessageContext);
  // An icon per state, never a colored dot: the shape says it without the color.
  const mark =
    view.tone === "done"
      ? { icon: "check" as const, color: c.ok }
      : view.tone === "failed"
        ? { icon: "x" as const, color: c.danger }
        : view.tone === "stopped"
          ? { icon: "pause" as const, color: c.muted }
          : { icon: "clock" as const, color: c.warn };
  // Ver resultado: the report where it was asked, scrolled to when this conversation shows it.
  const seeResult = (messageId: string) => {
    if (!jump?.(messageId)) router.push(chatHref(work.channelId, work.homeThreadId, messageId));
  };
  // Priority when more than MAX_ACTIONS apply: stopping, then the result, the task, the thread; shown in reading order.
  const all: (WorkAction & { rank: number })[] = [];
  const destination = workDestination(work);
  if (onThread)
    all.push({
      key: "thread",
      rank: destination.pending || inWorkThread(work) ? 1 : 3,
      label: t(destination.label),
      onPress: onThread,
    });
  if (view.task) {
    const number = view.task.number;
    all.push({ key: "task", rank: 2, label: view.task.label, onPress: () => router.push(`/issues/${number}`) });
  }
  if (view.result) {
    const messageId = view.result.messageId;
    all.push({ key: "result", rank: 1, label: view.result.label, onPress: () => seeResult(messageId) });
  }
  if (stop)
    all.push({
      key: "stop",
      rank: 0,
      label: t("work.stop"),
      danger: true,
      disabled: stop.pending,
      onPress: stop.onPress,
    });
  const kept = new Set(
    [...all]
      .sort((a, b) => a.rank - b.rank)
      .slice(0, MAX_ACTIONS)
      .map((a) => a.key),
  );
  const actions = all.filter((a) => kept.has(a.key));
  // The state's words, the handed work's or the work's own.
  const said = h ? (
    <>
      <Trans i18nKey="work.handed.lead" values={{ name: line.agentName }} components={[<Text key="face" />]} />
      {" · "}
      <Text
        variant="small"
        style={[styles.bold, { color: h.tone === "working" ? c.agent : h.tone === "waiting" ? c.warn : c.ink }]}
      >
        {h.state}
      </Text>
      {h.facts.map((fact) => ` · ${fact}`).join("")}
    </>
  ) : (
    view.text
  );
  // At work, the agent's face in its aura is the line's mark (ADR 0084 §26); otherwise the state's own.
  const lead =
    view.tone === "working" ? (
      <LineIcon variant="small" size={MARK} mark>
        <AgentFace agentId={work.agentId} size={MARK} live={false} mode="run" />
      </LineIcon>
    ) : (
      <LineIcon variant="small" name={mark.icon} size={MARK} color={mark.color} />
    );
  return (
    <View style={[styles.card, surface]} accessibilityRole="summary">
      <View style={styles.line}>
        {/* On the first line's reading middle. */}
        <View style={styles.mark}>{lead}</View>
        <View style={styles.body}>
          <Text variant="small" tone="ink2">
            {said}
          </Text>
          {view.question ? (
            <Text variant="small" tone="ink">
              {view.question.text}
            </Text>
          ) : null}
          {(line.steps?.now ?? view.update) ? (
            <Text variant="small" tone="muted">
              {line.steps?.now ?? view.update}
            </Text>
          ) : null}
          {actions.length > 0 ? (
            <View style={styles.actions}>
              {actions.map((a) => (
                <Action key={a.key} action={a} />
              ))}
            </View>
          ) : null}
          {below}
        </View>
      </View>
    </View>
  );
}

/** One of the work's actions: what it says, what it does, and whether it stops the work (`danger`). */
interface WorkAction {
  key: string;
  label: string;
  onPress: () => void;
  danger?: boolean;
  disabled?: boolean;
}

/** What it last said, and when. */
function LastSaid({ text, at }: { text: string; at: string }) {
  const { t } = useTranslation();
  return (
    <View>
      <TaskWords quiet tone="muted">
        {t("work.lastSaid", { time: timeAgo(t, at) })}
      </TaskWords>
      {/* The start of its last words, the rest is one press away. */}
      <TaskWords lines={3}>{text}</TaskWords>
    </View>
  );
}

/**
 * A task an agent took or was handed, live from the task itself, to its end (the web's `TaskLine`). Its work starting
 * changes the row it has, open or not: one component for both. `keep`: the message it is under.
 */
export function TaskLine({
  issueId,
  number,
  title,
  agentId,
  keep,
}: {
  issueId: string;
  number: number;
  title: string;
  agentId: string | null;
  keep: string;
}) {
  const { t, i18n } = useTranslation();
  const meId = useRowMeId();
  const orgId = useOrgId();
  const read = useIssue(orgId, number);
  const issue = read.data?.id === issueId ? read.data : null;
  const work = issue && lineWorkOf(issue);
  const lineOf = useLineOf(work);
  const openConversation = useOpenConversation();
  const reads = useOpensConversation(orgId, work?.channelId);
  const run = issue && runLineOf(issue);
  const row = {
    number,
    title: issue?.title ?? title,
    agentId: (work ?? issue?.work)?.agentId ?? agentId,
    keep: `task:${keep}:${issueId}`,
  };
  if (!issue || !work)
    return (
      <TaskRow
        {...row}
        tone={run?.tone ?? "queued"}
        {...(issue && !run ? { icon: STAGE_ICON[issue.status] } : {})}
        state={run ? upperFirst(t(run.state), i18n.language) : issue && t(`issues.status.${issue.status}`)}
        way={{
          label: t("work.openConversation"),
          onPress: () => (issue ? openConversation(issue) : router.push(`/issues/${number}`)),
        }}
      />
    );
  const { view, handed, stop, time } = lineOf(work);
  const state = handed();
  const said = taskSaid(work);
  const leads = taskWay(issue, work, { result: view.result?.messageId, reads });
  return (
    <TaskRow
      {...row}
      tone={state.tone}
      asks={waitsOnReader(work, meId)}
      state={upperFirst(state.state, i18n.language)}
      way={{
        label: (leads.at && view.result?.label) || t("work.openConversation"),
        onPress: () =>
          leads.inTask
            ? openConversation(issue, leads.at)
            : router.push(chatHref(leads.channelId, leads.threadId, leads.at)),
      }}
      stop={state.tone === "working" ? stop : null}
      time={time}
    >
      {state.why ? <TaskWords>{upperFirst(state.why, i18n.language)}</TaskWords> : null}
      {view.question ? <TaskWords tone="ink">{view.question.text}</TaskWords> : said ? <LastSaid {...said} /> : null}
    </TaskRow>
  );
}

/**
 * Under the reply of an agent that started one of its routines (`meta.routineRuns`): each run's row, the same as its own
 * long work's. The routine works in its own room (ADR 0053 §4), so this is all the conversation sees of it until it
 * reports: the routine's name, its state and time, Stop for who manages the routine (asked first), and one way in, the
 * result once it reported, else the routine.
 */
export function RoutineRunRow({ routineRef }: { routineRef: RoutineRunRef }) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const dir = useRowDirectory();
  const cardTop = useCardTop();
  const jump = useContext(JumpToMessageContext);
  const { routine, run } = useRoutineRun(orgId, routineRef);
  const stop = useRoutineAction(orgId);
  const toast = useToast();
  const atWork = run ? isRunAtWork(run.status) : false;
  const now = useNow(atWork ? LIVE_TICK_MS : STILL_TICK_MS);
  if (!routine || !run) return null;
  const line = routineRunLine(t, run, now, (id) => dir.memberById.get(id)?.name ?? null);
  const result = line.result;
  return (
    <View style={cardTop}>
      <TaskRow
        keep={`run:${routineRef.runId}`}
        title={t("channel.routineTag", { name: routine.name })}
        workerId={routine.agentId}
        tone={line.tone}
        asks={run.status === "waiting" && Boolean(run.approvalId)}
        state={upperFirst(line.state, i18n.language)}
        time={routineRunTime(t, run, line, now, i18n.language)}
        way={
          result
            ? {
                label: t("work.result"),
                // Scrolled to when this conversation shows it, else opened where it is.
                onPress: () => {
                  if (!jump?.(result.messageId))
                    router.push(chatHref(result.channelId, result.threadId, result.messageId));
                },
              }
            : { label: t("channel.routineTagTip"), onPress: () => router.push(routineHref(routine.id)) }
        }
        stop={
          line.atWork && routine.canManage
            ? {
                pending: stop.isPending,
                onPress: () =>
                  askToStop(t, routineRef, routine.name, dir.anyAgent(routine.agentId)?.name ?? "", () => {
                    haptics.firm();
                    stop.mutate(
                      { type: "stop", id: routine.id },
                      { onError: () => toast({ title: t("work.stopFailed"), icon: "x" }) },
                    );
                  }),
              }
            : null
        }
      />
    </View>
  );
}

/** The status mark beside the line, on its first line's middle (the work's card on a task's screen). */
const MARK = 16;

/** One action in words, on a task's screen: neutral, the stop in the danger color. */
function Action({ action: a }: { action: WorkAction }) {
  const c = useColors();
  return (
    // 44 tall to the finger; across, no more than the gap to the next action.
    <Pressable
      onPress={a.onPress}
      disabled={a.disabled}
      accessibilityRole="button"
      hitSlop={{ top: 12, bottom: 12, left: 6, right: 6 }}
      style={({ pressed }) => pressed && styles.pressed}
    >
      <Text variant="small" style={[styles.action, { color: a.disabled ? c.faint : a.danger ? c.danger : c.ink }]}>
        {a.label}
      </Text>
    </Pressable>
  );
}

/**
 * Under the agent's "Vou cuidar disso": the job as a row, with its question or what it does now and its actions inside.
 * Once its thread has replies, the thread's own link under the message opens it (`threaded`): no second way in, unless
 * it waits on someone. In that thread its updates are the messages under it, so the row doesn't repeat the last one.
 */
export function MessageWorkLine({ message, threaded = false }: { message: Message; threaded?: boolean }) {
  const work = message.longWork;
  return work ? <JobRow work={work} messageId={message.id} threaded={threaded} /> : null;
}

function JobRow({ work, messageId, threaded }: { work: WorkView; messageId: string; threaded: boolean }) {
  const { i18n } = useTranslation();
  const { thread } = useLocalSearchParams<{ thread?: string }>();
  const inThread = Boolean(work.threadId && thread === work.threadId);
  const meId = useRowMeId();
  const cardTop = useCardTop();
  const jump = useContext(JumpToMessageContext);
  const { view, steps: now, handed, stop, time, t } = useLine(work, inThread);
  const state = handed();
  const movedAway = !inThread && inWorkThread(work);
  const steps = movedAway ? null : now;
  const question = jobQuestion(work, view, inThread);
  const said = question || steps ? null : jobSaid(work, inThread);
  const leads = jobWay(work, view, { inThread, threaded });
  const go = () => {
    if (leads?.kind === "task") return router.push(`/issues/${leads.number}`);
    // Scrolled to when this conversation shows it, else opened where it is.
    if (leads?.kind !== "talk" && leads && jump?.(leads.messageId)) return;
    router.push(
      leads?.kind === "result" ? chatHref(work.channelId, work.homeThreadId, leads.messageId) : workHref(work),
    );
  };
  return (
    <View style={cardTop}>
      <TaskRow
        keep={`job:${messageId}`}
        number={view.task?.number}
        title={jobTitle(t, work)}
        workerId={work.agentId}
        tone={state.tone}
        asks={waitsOnReader(work, meId)}
        state={upperFirst(state.state, i18n.language)}
        way={leads && { label: leads.kind === "result" ? leads.label : t(leads.label), onPress: go }}
        stop={stop}
        time={time}
      >
        {state.why ? <TaskWords>{upperFirst(state.why, i18n.language)}</TaskWords> : null}
        {question ? (
          <TaskWords tone="ink">{question}</TaskWords>
        ) : steps ? (
          <WorkSteps now={steps.now ?? view.update} recent={steps.recent} />
        ) : said ? (
          <LastSaid {...said} />
        ) : view.update && !movedAway ? (
          <TaskWords>{view.update}</TaskWords>
        ) : null}
      </TaskRow>
    </View>
  );
}

/** What a job does now, changed in place as it goes. With steps behind it, a press lists them under it, newest first. */
function WorkSteps({ now, recent }: { now: string | null; recent: string[] }) {
  const c = useColors();
  const [open, setOpen] = useState(false);
  const words = now ?? recent.at(-1);
  if (!words) return null;
  if (recent.length === 0) return <TaskWords>{words}</TaskWords>;
  return (
    <>
      <Pressable
        onPress={() => {
          tapHaptic();
          setOpen((o) => !o);
        }}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        hitSlop={SPACE[3]}
        style={styles.stepsNow}
      >
        <View style={styles.shrink}>
          <TaskWords>{words}</TaskWords>
        </View>
        <Icon name={open ? "chev" : "right"} size={14} color={c.muted} />
      </Pressable>
      {open
        ? [...(now ? recent : recent.slice(0, -1))].reverse().map((step, i) => (
            // Steps repeat ("Consultou o GitHub"): their place is their key, the list rebuilt whole.
            // biome-ignore lint/suspicious/noArrayIndexKey: never reordered
            <TaskWords key={i} tone="muted">
              {step}
            </TaskWords>
          ))
        : null}
    </>
  );
}

/**
 * Under the reply of the agent that handed work over: one talk card per hand-off ("Ada › Atlas", what was handed, its
 * state while it says something), and two or more that failed for one reason as one card ("Ada ›
 * Atlas e Rio", red, why read to a screen reader) whose tap lists each one's card. A tap on a card opens the two
 * agents' conversation. Their end is said here alone: the helper's report and the answer's notice give way to it
 * (`handedReportsShown`, `placeConsults`).
 */
export function HandedWorkLines({
  message,
  works,
  before = [],
}: {
  message: Message;
  works: readonly WorkView[];
  /** The exchanges right above that the first card stands for (`ConsultPlaces.earlier`). */
  before?: readonly ConsultPairItem[] | undefined;
}) {
  const { t } = useTranslation();
  const meId = useRowMeId();
  const [open, setOpen] = useState<string | null>(null);
  const askerId = message.author.id ?? "";
  const one = (w: WorkView, earlier?: readonly WorkView[], above: readonly ConsultPairItem[] = []) => {
    const talk = w.handedBy?.consultationId;
    // Answered exchanges right above and done hand-offs to the same agent right before it: its screen offers each.
    const group = [...above, ...[...(earlier ?? []), w].flatMap((x) => workPairItem(x) ?? [])];
    const state = talkStateOfWork(w, meId);
    return (
      <AgentTalkCard
        key={w.id}
        askers={[w.handedBy?.agentId ?? askerId]}
        asked={[w.agentId]}
        working={state?.tone === "working" && w.status === "live" && w.state === "working" ? [w.agentId] : []}
        question={plainWords(w.title) || null}
        foot={talkCardWorkFoot(t, state)}
        onOpen={talk ? () => openConsultLine(talk, message.channelId, group) : undefined}
      />
    );
  };
  return (
    <>
      {handedRows(t, works).map((row, i) => {
        if (row.kind === "one") return one(row.work, row.earlier, i === 0 ? before : []);
        const id = row.works[0]?.id ?? "";
        return (
          <AgentTalkCard
            key={id}
            askers={[...new Set(row.works.map((w) => w.handedBy?.agentId ?? askerId))]}
            asked={row.works.map((w) => w.agentId)}
            foot={talkCardFailedFoot(t)}
            hint={row.text}
            onOpen={() => setOpen((o) => (o === id ? null : id))}
            below={open === id ? row.works.map((w) => one(w)) : undefined}
          />
        );
      })}
    </>
  );
}

/** On a task's screen: the work's line and the agent's plan. */
export function IssueWorkLine({ issue, style }: { issue: Issue; style?: StyleProp<ViewStyle> }) {
  const { t } = useTranslation();
  const c = useColors();
  const work = issue.backgroundWork;
  const blocked = blockedText(t, issue.blocked);
  if (work?.how === "handed")
    return <HandedWork work={work} finished={handedFinished(issue)} style={[styles.block, style]} />;
  if (!work && !blocked) return null;
  const progress = work ? workPlanProgress(work) : null;
  return (
    <View style={[styles.block, style]}>
      {/* A state is its words in the state's color, never a label on a tinted plate. */}
      {blocked ? (
        <Text variant="small" style={[styles.blocked, { color: c.warn }]}>
          {blocked}
        </Text>
      ) : null}
      {work ? (
        <Line
          work={work}
          onThread={() => router.push(workHref(work))}
          below={
            progress ? (
              <View style={styles.plan}>
                <Text variant="cardKind">
                  {t("work.plan")} · {t("work.planProgress", progress)}
                </Text>
                {work.plan.map((p) => (
                  <View key={p.id} style={styles.step}>
                    <LineIcon
                      name={p.state === "done" ? "check" : p.state === "doing" ? "bolt" : "circle"}
                      size={15}
                      color={p.state === "done" ? c.ok : p.state === "doing" ? c.agent : c.faint}
                      variant="small"
                    />
                    <Text variant="small" tone={p.state === "todo" ? "muted" : "ink2"} style={styles.grow}>
                      {p.text}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null
          }
        />
      ) : null}
    </View>
  );
}

/**
 * A handed task's work on its screen, as the web's box: its line while it works; its question with Answer (full width)
 * when it waits on the reader, which opens the card where it was asked; once done with every criterion met, who finished
 * it, when, who handed it and the first line of what came of it.
 */
function HandedWork({ work, finished, style }: { work: WorkView; finished: boolean; style?: StyleProp<ViewStyle> }) {
  const { t, i18n } = useTranslation();
  const dir = useRowDirectory();
  const surface = useSurface();
  if (work.status === "done") {
    if (!finished) return null;
    const name = dir.anyAgent(work.agentId)?.name ?? t("channel.unknownAgent");
    const by = work.handedBy ? dir.anyAgent(work.handedBy.agentId)?.name : null;
    const when = relativeTime(t, i18n.language, work.finishedAt ?? work.startedAt);
    return (
      <View style={[style, styles.done, surface]}>
        <Text variant="cardTitle">{t("issues.work.finishedTitle", { name })}</Text>
        <Text variant="footnote" tone="muted">
          {by ? t("issues.work.finishedMeta", { when, name: by }) : when}
        </Text>
        {work.result ? (
          <Text variant="small" tone="ink2">
            {work.result.text}
          </Text>
        ) : null}
      </View>
    );
  }
  const asked = work.state === "waiting_input" ? work.question : null;
  return (
    <View style={style}>
      <Line work={work} handed />
      {asked ? (
        <View style={styles.ask}>
          <Text variant="small" tone="ink">
            {asked.text}
          </Text>
          <Button
            variant="primary"
            wide
            label={t("issues.work.answer")}
            onPress={() => router.push(chatHref(work.channelId, work.homeThreadId, asked.messageId))}
          />
        </View>
      ) : null}
    </View>
  );
}

/**
 * Mostrar para todos, for the task's "…" menu: a card a DM or a private channel holds back, for who may show it to the
 * whole workspace (who asked for the work, its creator, an admin). Null when it isn't held back or isn't yours to show.
 */
export function useShareWork(issue: Issue): { share: () => void; pending: boolean } | null {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const meId = useRowMeId();
  const admin = can(useOrg().org, "manage_agents");
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  // Only whether its conversation holds it back, from the channel list: the list is read again for any message.
  const channelId = issue.channelId;
  const holds = useCallback((all: Channel[]) => heldBack({ channelId }, all), [channelId]);
  const held = useQuery({ ...channelsQuery(api, orgId), select: holds }).data === true;
  const share = useMutation({
    mutationFn: () => api.issues.share(orgId, issue.id),
    onSuccess: () => {
      toast({ title: t("work.shared"), icon: "check" });
      void qc.invalidateQueries({ queryKey: ["org", orgId, "issues"] });
    },
    onError: () => toast({ title: t("work.shareFailed"), icon: "x" }),
  });
  const work = issue.backgroundWork;
  const mayShare =
    !work ||
    work.requestedByUserId === meId ||
    (issue.createdBy.type === "person" && issue.createdBy.id === meId) ||
    admin;
  if (!held || !mayShare) return null;
  return {
    share: () => {
      tapHaptic();
      share.mutate();
    },
    pending: share.isPending,
  };
}

const styles = StyleSheet.create({
  // The app's card: radius 20 with the cut corner.
  card: { borderRadius: 20, borderTopLeftRadius: 6 },
  // The mark and the words: text at 14 + 16 + 10 = 40 from the card's left edge.
  line: { flexDirection: "row", gap: 10, paddingHorizontal: 14, paddingVertical: 12 },
  mark: { width: 16, alignItems: "center" },
  body: { flex: 1, minWidth: 0, gap: 4 },
  actions: { flexDirection: "row", flexWrap: "wrap", columnGap: 16, rowGap: 4, marginTop: 4 },
  action: { fontWeight: "600" },
  pressed: { opacity: 0.6 },
  block: { gap: 12 },
  blocked: { fontWeight: "600" },
  // Under the actions, on the card's text column.
  plan: { gap: 6, marginTop: 8 },
  step: { flexDirection: "row", gap: 8, alignItems: "flex-start" },
  grow: { flex: 1, minWidth: 0 },
  // A job's live line that opens its last steps, its chevron after the words.
  stepsNow: { flexDirection: "row", gap: SPACE[1], alignItems: "center", alignSelf: "flex-start", maxWidth: "100%" },
  shrink: { flexShrink: 1, minWidth: 0 },
  bold: { fontWeight: "600" },
  done: { gap: 4, padding: 14, borderRadius: 20 },
  ask: { gap: 10, marginTop: 10 },
});
