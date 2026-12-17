import type { TFunction } from "i18next";
import type { Routine, RoutineRunScript, RoutineScript } from "../api/types";
import { formatShortDate } from "./format";

/*
 * A routine's script in words (ADR 0317), for the web and the phone alike: what its page shows of it, its title and
 * line there, why it went back to the agent, and what it did on each run. People call it the routine's habit.
 */

const RETIRED = ["failing", "disagreed", "edited", "agent_changed", "replaced", "undone", "off"] as const;

/** What a routine's page shows of its habit. */
export interface HabitShown {
  /** Its state (tested, doing the runs, back with the agent lately), while habits are allowed. */
  script: RoutineScript | null;
  /** "Pode virar hábito", for who may change the routine, where a habit fits it or it has one. */
  toggle: boolean;
  /** Whether its agent may make it a habit (on by default, and from an older server). */
  allowed: boolean;
}

/**
 * What a routine's page shows of its habit (ADR 0317 §5): its state while habits are allowed; the switch that allows
 * them, for who may change the routine, where a habit fits it (`scriptable`) or it has one; and, to anyone else, that
 * they are off. Null for nothing at all. An older server, without the switch, shows the state alone.
 */
export function habitShown(
  r: Pick<Routine, "script" | "scriptsAllowed" | "scriptable" | "canManage">,
): HabitShown | null {
  const allowed = r.scriptsAllowed !== false;
  const script = allowed ? (r.script ?? null) : null;
  const toggle =
    r.canManage && r.scriptsAllowed !== undefined && (!allowed || Boolean(r.script) || r.scriptable === true);
  return script || toggle || !allowed ? { script, toggle, allowed } : null;
}

/** The active line by what it did so far: no zero is said ("passou 0 a Clara"). */
const activeLineKey = (s: Pick<RoutineScript, "finished" | "escalated">) =>
  s.finished > 0
    ? s.escalated > 0
      ? "routines.script.activeLine"
      : "routines.script.activeLineAlone"
    : s.escalated > 0
      ? "routines.script.activeLineHanded"
      : "routines.script.activeLineSince";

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
      line: t(activeLineKey(script), {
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
