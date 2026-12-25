import type { TFunction } from "i18next";
import type { Issue, RoutineRun, WorkView } from "../api/types";
import { timeAgo, upperFirst } from "./format";
import { conversationIsWork } from "./issues";
import { inWorkThread, type WorkLineView, workDestination, workIsOver, workWaitsOnPerson } from "./long-work";
import type { RoutineRunLineView } from "./routine-run-line";
import { talkStateOfWork } from "./talk-line";

/**
 * Work in a chat as one line that opens in place (ADR 0335): what the line says and where it leads, the same on the web
 * (`BackgroundWork.tsx`) and the phone (`TaskRow.tsx`).
 */

/** It waits for an answer or an approval the reader gives, the only wait that has a colour. */
export const waitsOnReader = (work: WorkView, meId: string | null) => talkStateOfWork(work, meId)?.tone === "waiting";

/** What a work ended with, as something its agent said. */
const resultSaid = (work: WorkView) => work.result && { text: work.result.text, at: work.finishedAt ?? work.startedAt };

/** What the agent last said about a task: the result once it is over. */
export const taskSaid = (work: WorkView) => (workIsOver(work) ? resultSaid(work) : work.lastUpdate);

/**
 * What a job last said in a thread the reader isn't in. Its report is a message right beside the line, unless the whole
 * job moved to that thread.
 */
export function jobSaid(work: WorkView, inThread: boolean) {
  if (!work.threadId || inThread) return null;
  return !workIsOver(work) ? work.lastUpdate : inWorkThread(work) ? resultSaid(work) : null;
}

/** What a job asks, unless its card is right here in the conversation, or it went on in its thread with the rest. */
export function jobQuestion(work: WorkView, view: Pick<WorkLineView, "question" | "threadId">, inThread: boolean) {
  const here = !view.threadId || inThread;
  if ((!inThread && inWorkThread(work)) || (here && workDestination(work, inThread).pending)) return null;
  return view.question?.text ?? null;
}

/** A job's name on its line: its own where it is asked for or has a task, else that it works in the background. */
export const jobTitle = (t: TFunction, work: WorkView) =>
  ((work.issue || work.threadId === work.homeThreadId) && work.title) || t("work.working");

/**
 * How long it took, or since when it goes and at which step of its plan. A failure says why instead, and one in line
 * hasn't started: `startedAt` is when it was asked for.
 */
export function workTime(t: TFunction, work: WorkView, text: string, now: number, locale: string): string | null {
  if (workIsOver(work)) return work.status === "failed" ? null : text;
  if (work.status === "queued" || work.state === "queued") return null;
  return [
    t("issues.work.started", { when: timeAgo(t, work.startedAt, now) }),
    work.planStep && t("work.handed.step", work.planStep),
  ]
    .filter((fact) => typeof fact === "string")
    .map((fact) => upperFirst(fact, locale))
    .join(" · ");
}

/** A routine run's time, said as a task's is: a length of time alone doesn't say of what. */
export function routineRunTime(
  t: TFunction,
  run: Pick<RoutineRun, "at" | "status">,
  line: Pick<RoutineRunLineView, "facts" | "atWork">,
  now: number,
  locale: string,
): string | null {
  const [took] = line.facts;
  if (!took) return null;
  if (line.atWork) return upperFirst(t("issues.work.started", { when: timeAgo(t, run.at, now) }), locale);
  return run.status === "reported" ? t("work.line.done", { duration: took }) : line.facts.join(" · ");
}

/**
 * Where a task's one way in leads, at its result or at what it waits on. Work that goes on in another conversation
 * opens there: nothing of it is in the task's own. So does what a work in the main timeline asked or answered: the
 * task's conversation is the thread under its card. `inTask`: it is the task's own conversation.
 * `reads`: whether the reader can open the one the work goes on in (`useOpensConversation`). A task everyone sees can go
 * on where only some people read: for the others, the task is all there is.
 */
export function taskWay(
  issue: Pick<Issue, "conversation" | "backgroundWork">,
  work: WorkView,
  { result, reads }: { result?: string | null | undefined; reads: boolean },
) {
  const own = conversationIsWork(issue);
  if (!reads && !own) return { inTask: true, at: null } as const;
  const { pending, messageId } = workDestination(work);
  const threadId = workIsOver(work) ? work.homeThreadId : work.threadId;
  const target = result ?? pending;
  return own && (!target || threadId === issue.conversation?.rootId)
    ? ({ inTask: true, at: target } as const)
    : ({ inTask: false, channelId: work.channelId, threadId, at: target ?? messageId } as const);
}

/**
 * A job's one way in: the result, else what waits on someone right here, else the conversation it goes on in, else the
 * task it stands for. `inThread`: the line is in the thread its updates go to. `threaded`: that thread's own line is
 * under the message, so only a wait needs another way to it.
 */
export function jobWay(
  work: WorkView,
  view: Pick<WorkLineView, "result" | "task" | "threadId">,
  { inThread, threaded }: { inThread: boolean; threaded: boolean },
) {
  const { pending, label } = workDestination(work, inThread);
  if (view.result) return { kind: "result", messageId: view.result.messageId, label: view.result.label } as const;
  if (pending && (!view.threadId || inThread)) return { kind: "pending", messageId: pending, label } as const;
  const talks = inWorkThread(work) ? !workIsOver(work) : !threaded || workWaitsOnPerson(work);
  if (view.threadId && !inThread && talks)
    return { kind: "talk", threadId: view.threadId, messageId: pending, label: "work.openConversation" } as const;
  return view.task ? ({ kind: "task", number: view.task.number, label: "chat.issueWork.view" } as const) : null;
}
