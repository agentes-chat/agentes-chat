import type { TFunction } from "i18next";
import type { RoutineRunScript, RoutineScript } from "../api/types";
import { formatShortDate } from "./format";

/*
 * A routine's script in words (ADR 0317), for the web and the phone alike: its title and line on the routine's page,
 * why it went back to the agent, and what it did on each run.
 */

const RETIRED = ["failing", "disagreed", "edited", "agent_changed", "replaced", "undone"] as const;

/** The routine's script as its page says it. `agent`: its agent's name. */
export function routineScriptWords(
  t: TFunction,
  script: RoutineScript,
  agent: string,
  locale: string,
): { title: string; line: string } {
  if (script.status === "shadow")
    return {
      title: t("routines.script.shadowTitle"),
      line: t("routines.script.shadowLine", { name: agent, agreed: script.agreements, needed: script.needed }),
    };
  if (script.status === "active")
    return {
      title: t("routines.script.activeTitle"),
      line: t("routines.script.activeLine", {
        name: agent,
        date: formatShortDate(locale, script.promotedAt ?? script.createdAt),
        finished: script.finished,
        escalated: script.escalated,
      }),
    };
  const reason = RETIRED.find((r) => r === script.retired?.reason) ?? "other";
  return {
    title: t("routines.script.retiredTitle", { name: agent }),
    line: t(`routines.script.retired.${reason}`, { name: agent }),
  };
}

/** No AI ran: the script did the run alone. */
export const doneByScript = (mark: RoutineRunScript | undefined) =>
  mark?.mode === "active" && (mark.outcome === "report" || mark.outcome === "silent");

/** What a run's script did, in a few words; null for a run without one. */
export function runScriptLine(t: TFunction, mark: RoutineRunScript | undefined): string | null {
  if (!mark) return null;
  if (doneByScript(mark)) return t("routines.script.run.alone");
  if (mark.mode === "active")
    return t(mark.outcome === "error" ? "routines.script.run.failed" : "routines.script.run.handed");
  if (mark.outcome === "error") return t("routines.script.run.testFailed");
  if (mark.verdict === "agreed") return t("routines.script.run.agreed");
  if (mark.verdict === "disagreed") return t("routines.script.run.disagreed");
  return t("routines.script.run.tested");
}
