import { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { OrgSummary } from "../api/types";
import { elapsedClock } from "../realtime/consults";
import type { LiveRun } from "../realtime/streams";
import { liveLines, showsActivity } from "./work";

/**
 * Around a code session's conversation (ADR 0215): the agent's work there is the conversation itself, as in a
 * terminal, whichever brain did it.
 */
export const CodeConversation = createContext(false);

/**
 * Whether an agent's finished work shows here: the person's setting (`showsActivity`), or always in a code session's
 * conversation.
 */
export function useShowsWork(org: Pick<OrgSummary, "showActivity"> | null | undefined): boolean {
  const code = useContext(CodeConversation);
  return code || showsActivity(org);
}

const RECENT = 5;
const KEEP = 2;
const PAGE = 20;

export function useLiveSteps(run: LiveRun | undefined, now: number) {
  const [view, setView] = useState<{
    id: string;
    /** The first line shown; with `all`, none follows the latest. */
    start?: number;
    all?: boolean;
    /** The result being read holds the lines where they were. */
    reading?: { key: string; start: number };
  } | null>(null);
  const open = !!view && view.id === run?.runId;
  const expanded = open && view.all === true;
  const work = run?.work;
  const lines = useMemo(() => (work ? liveLines(work) : []), [work]);
  const recent = Math.max(0, lines.length - RECENT);
  const reading = open && lines.some((line) => line.key === view.reading?.key) ? view.reading : undefined;
  const start =
    reading?.start ??
    (expanded
      ? (view.start ?? Math.max(0, lines.length - PAGE))
      : Math.max(recent, Math.min(view?.start ?? 0, lines.length - KEEP)));
  const canToggle = open && lines.length > KEEP;
  const aging = open && !expanded && !reading && lines.length - start > KEEP;
  useEffect(() => {
    if (!aging) return;
    const timer = setTimeout(() => setView({ id: view.id, start: start + 1 }), 2000);
    return () => clearTimeout(timer);
  }, [aging, start, view]);
  return {
    open,
    disclose: run && lines.length ? () => setView(open ? null : { id: run.runId, start: recent }) : undefined,
    count: open ? lines.length : 0,
    time: canToggle && run ? elapsedClock(now - (run.workingSince ?? run.startedAt ?? now)) : null,
    lines: lines.slice(start, start + (expanded ? PAGE : RECENT)),
    earlier: expanded ? Math.min(PAGE, start) : 0,
    showEarlier: () => view && setView({ id: view.id, all: true, start: Math.max(0, start - PAGE) }),
    detail: (key: string) => ({
      open: view?.reading?.key === key,
      onToggle: (show: boolean) => view && setView({ ...view, reading: show ? { key, start } : undefined }),
    }),
    expanded,
    toggle: canToggle
      ? () => setView(expanded ? { id: view.id, start: recent } : { id: view.id, all: true })
      : undefined,
  };
}
