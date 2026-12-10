import type { TFunction } from "i18next";
import type { ExchangeGroup, HandOffThread, Message } from "../api/types";

/**
 * Hand-off threads in the apps (ADR 0095 addenda of 2026-12-09): a thread one agent opened in its DM with another for
 * one task, named by its chain's label, the same down the chain of agents ("#1 login por SSO" on the orchestrator's
 * line to @spec and on @spec's to @coder), with its state and, once an agent closed it, who and why.
 */

/** "#1 login por SSO", "#1", or the title alone on a thread opened before labels; null with neither. */
export function handOffName(t: Pick<HandOffThread, "label" | "title">): string | null {
  const title = t.title?.trim() ?? "";
  if (t.label == null) return title || null;
  const label = `#${t.label}`;
  return title === label || title.startsWith(`${label} `) ? title : [label, title].filter(Boolean).join(" ");
}

/** The thread a pair row names: the one all its questions went to; null when they went to none or to several. */
export function pairThread(items: readonly { thread?: HandOffThread | null }[]): HandOffThread | null {
  const first = items[0]?.thread;
  if (!first) return null;
  return items.every((i) => i.thread?.id === first.id) ? first : null;
}

/** Its state in a word: "aberta", "fechada". */
export const handOffStateText = (t: TFunction, thread: Pick<HandOffThread, "state">) =>
  t(thread.state === "closed" ? "chat.handOffThread.closed" : "chat.handOffThread.open");

/**
 * Closed by the agent that opened it: who, and why when it said ("O Orquestrador fechou esta thread: fora da sprint").
 * Null while open, and for one a person closed.
 */
export function handOffClosedText(
  t: TFunction,
  thread: Pick<HandOffThread, "state" | "closedByAgentId" | "closeReason">,
  nameOf: (agentId: string) => string,
): string | null {
  if (thread.state !== "closed" || !thread.closedByAgentId) return null;
  const name = nameOf(thread.closedByAgentId);
  const reason = thread.closeReason?.trim();
  return reason ? t("chat.handOffThread.closedByWhy", { name, reason }) : t("chat.handOffThread.closedBy", { name });
}

/** One part of the two agents' whole conversation, as drawn: its heading's thread (null: the main timeline). */
export interface ExchangeSection<M extends Pick<Message, "id"> = Message> {
  key: string;
  thread: HandOffThread | null;
  messages: M[];
}

/**
 * The whole conversation by thread (`groups` of `?whole=1`), each section's messages in the list's order. A message
 * no group names (an older server) and every message when no thread is among the groups come in one section with no
 * heading: then the apps draw the list as before.
 */
export function exchangeSections<M extends Pick<Message, "id">>(
  messages: readonly M[],
  groups: readonly ExchangeGroup[] | undefined,
): ExchangeSection<M>[] {
  if (!groups?.some((g) => g.thread)) return [{ key: "all", thread: null, messages: [...messages] }];
  const sectionOf = new Map<string, number>();
  groups.forEach((g, i) => {
    for (const id of g.messageIds) sectionOf.set(id, i);
  });
  const sections: ExchangeSection<M>[] = groups.map((g, i) => ({
    key: g.thread?.id ?? `main-${i}`,
    thread: g.thread,
    messages: [],
  }));
  // A message no group names goes with the main timeline, in its place.
  let main = sections.findIndex((s) => !s.thread);
  for (const m of messages) {
    let i = sectionOf.get(m.id);
    if (i === undefined) {
      if (main === -1) main = sections.push({ key: "main", thread: null, messages: [] }) - 1;
      i = main;
    }
    sections[i]?.messages.push(m);
  }
  return sections.filter((s) => s.messages.length > 0);
}
