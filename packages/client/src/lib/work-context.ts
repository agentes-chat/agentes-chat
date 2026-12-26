import { createContext, useContext, useMemo, useState } from "react";
import type { OrgSummary } from "../api/types";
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

export function useLiveSteps(run: LiveRun | undefined) {
  const [view, setView] = useState<{ id: string; reading?: string } | null>(null);
  const work = run?.work;
  const lines = useMemo(() => (work ? liveLines(work) : []), [work]);
  const open = !!view && view.id === run?.runId;
  return {
    open,
    disclose: run && lines.length ? () => setView(open ? null : { id: run.runId }) : undefined,
    lines,
    detail: (key: string) => ({
      open: view?.reading === key,
      onToggle: (show: boolean) => view && setView({ id: view.id, reading: show ? key : undefined }),
    }),
  };
}
