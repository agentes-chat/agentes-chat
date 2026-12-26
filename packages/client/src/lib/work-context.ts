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

export function useLiveSteps(run: LiveRun | undefined, now: number) {
  const [view, setView] = useState<{ id: string; start: number | null; reading?: string | null } | null>(null);
  const open = !!view && view.id === run?.runId;
  const expanded = open && view.start === null;
  const work = run?.work;
  const lines = useMemo(() => (work ? liveLines(work) : []), [work]);
  const recent = Math.max(0, lines.length - RECENT);
  const reading = open && view.reading && lines.some((line) => line.key === view.reading);
  const start = reading ? (view.start ?? 0) : Math.max(recent, Math.min(view?.start ?? 0, lines.length - KEEP));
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
    lines: expanded ? lines : lines.slice(start, start + RECENT),
    detail: (key: string) => ({
      open: view?.reading === key,
      onToggle: (show: boolean) =>
        view && setView({ ...view, start: expanded ? null : start, reading: show ? key : null }),
    }),
    expanded,
    toggle: canToggle ? () => setView({ id: view.id, start: expanded ? recent : null }) : undefined,
  };
}
