import { and, type Database, desc, type Executor, eq, ne, schema, sql } from "@agenteschat/db";
import { cronOccurrences } from "../cron";
import type { Judge } from "../judge";
import { ruleOccurrences, type ScheduleRule } from "../rrule";
import { firingReportVerdict, type ReportVerdict } from "./compare";
import { ownUpdate, widgetDataDiff, widgetFingerprint } from "./widget";

/**
 * A routine's script on record (ADR 0317 §3, §4): saving a proposal, the mode each scheduled firing runs it in, what a
 * firing leaves on the script and on its routine run, the comparison with the agent that proves it in shadow, when
 * its agent may be asked for one, and every way it is retired. Pure bookkeeping: running it is `run.ts`, proposing it
 * `tool.ts`.
 */

const { routineScripts, routineRuns, routines } = schema;

export type RoutineScriptRow = typeof routineScripts.$inferSelect;
export type RoutineRunScript = schema.RoutineRunScript;
export type ScriptMode = RoutineRunScript["mode"];
export type ScriptOutcome = RoutineRunScript["outcome"];

/** Agreements in a row in shadow that make a script active, and failures in a row that retire an active one. */
export const PROMOTE_AFTER = 3;
export const RETIRE_AFTER_FAILURES = 3;

/** Why a script was retired, a code the app translates. */
export const RETIRE_REASONS = [
  /** It failed: once in shadow, `RETIRE_AFTER_FAILURES` times in a row while active. */
  "failing",
  /** Its ending didn't match the agent's in shadow or at a recheck. */
  "disagreed",
  /** Its routine's instructions, report policy or destination changed. */
  "edited",
  /** Its routine changed agent. */
  "agent_changed",
  /** A new proposal took its place. */
  "replaced",
  /** A person sent the routine back to its agent. */
  "undone",
  /** A person turned habits off for its routine (`routines.scripts_allowed`): it never has one while they are. */
  "off",
] as const;
export type RetireReason = (typeof RETIRE_REASONS)[number];

const DAY = 86_400_000;

/** How many times a schedule fires in the week after `now`, counted up to `most` (200). */
export function firingsPerWeek(
  r: { rule: Record<string, unknown> | null; cron: string | null; timezone: string | null },
  now: Date,
  most = 200,
): number {
  const to = new Date(now.getTime() + 7 * DAY);
  if (r.rule) return ruleOccurrences(r.rule as unknown as ScheduleRule, now, to, most).length;
  if (!r.cron) return 0;
  return cronOccurrences(r.cron, r.timezone ?? "UTC", now, to, most).length;
}

/**
 * Whether a routine's kind takes a script (ADR 0317 §3): on a schedule, reporting in a conversation or redoing a
 * widget, never a reminder nor a file's routine.
 */
export function scriptableKind(routine: Pick<typeof routines.$inferSelect, "triggerType" | "target">): boolean {
  const target = routine.target as { type?: unknown; reminder?: unknown };
  return routine.triggerType === "schedule" && target.type !== "artifact" && target.reminder !== true;
}

/** After a person sent the routine back to its agent, how long it stays the agent's: no script, nor an invitation. */
export const SENT_BACK_HOLD = 30 * DAY;

/** A routine is asked for a script when it fires at least this often in a week (weekday mornings and up). */
export const SCRIPT_INVITE_PER_WEEK = 5;

/**
 * After its agent was asked and wrote none, how long before the routine asks again: an agent that said no on a
 * firing says the same on the next, and every question is a turn. An edit of the routine's work asks sooner.
 */
export const SCRIPT_ASK_AGAIN = 14 * DAY;

/**
 * After a question that got no answer (its turn failed, waited on a limit or an outage, or lost its computer before the
 * agent said anything), how long before the routine asks again: that is no "no", but a question is a turn all the same.
 */
export const SCRIPT_ASK_RETRY = DAY;

/** After a script was retired for these, how long before the routine asks for another. */
const COOL_DOWN: Partial<Record<RetireReason, number>> = {
  disagreed: 7 * DAY,
  failing: 7 * DAY,
  undone: SENT_BACK_HOLD,
};

/**
 * Whether the routine's agent may be asked for a script now (ADR 0317 §3): it fires at least `SCRIPT_INVITE_PER_WEEK` times a
 * week, wasn't asked in `SCRIPT_ASK_AGAIN`, has no live script, and its last one didn't go lately for a cause that still holds.
 * The question itself is claimed apart (`scriptAsk`).
 */
export async function askable(
  db: Executor,
  routine: Pick<typeof routines.$inferSelect, "id" | "orgId" | "rule" | "cron" | "timezone" | "scriptAskedAt">,
  now: Date,
): Promise<boolean> {
  if (routine.scriptAskedAt && now.getTime() - routine.scriptAskedAt.getTime() < SCRIPT_ASK_AGAIN) return false;
  if (firingsPerWeek(routine, now, SCRIPT_INVITE_PER_WEEK) < SCRIPT_INVITE_PER_WEEK) return false;
  const last = await latestScript(db, routine.orgId, routine.id);
  if (!last) return true;
  if (last.status !== "retired") return false;
  const coolDown = COOL_DOWN[last.retiredReason as RetireReason];
  return !(coolDown && last.retiredAt && now.getTime() - last.retiredAt.getTime() < coolDown);
}

/** Whether the routine's latest script is one a person sent back less than `SENT_BACK_HOLD` ago. */
export const sentBackLately = (last: Pick<RoutineScriptRow, "retiredReason" | "retiredAt"> | null, now: Date) =>
  last?.retiredReason === "undone" && !!last.retiredAt && now.getTime() - last.retiredAt.getTime() < SENT_BACK_HOLD;

/** How long an active script runs before one firing goes back to shadow (ADR 0317 §4). */
export const recheckAfter = (perWeek: number) => (perWeek >= 7 * 24 ? 7 : perWeek >= 7 ? 14 : 28) * DAY;

/** The mode a scheduled firing runs the live script in: proving itself, rechecked, or in the agent's place. */
export function firingMode(
  script: Pick<RoutineScriptRow, "status" | "reviewedAt">,
  perWeek: number | (() => number),
  now: Date,
): ScriptMode {
  if (script.status === "shadow") return "shadow";
  const age = now.getTime() - script.reviewedAt.getTime();
  // Only count the schedule between the shortest and the longest review interval.
  if (age < recheckAfter(7 * 24)) return "active";
  if (age >= recheckAfter(0)) return "recheck";
  return age >= recheckAfter(typeof perWeek === "function" ? perWeek() : perWeek) ? "recheck" : "active";
}

/** The routine's live script (`shadow` or `active`), or null. */
export async function liveScript(db: Executor, orgId: string, routineId: string): Promise<RoutineScriptRow | null> {
  const [row] = await db
    .select()
    .from(routineScripts)
    .where(
      and(
        eq(routineScripts.orgId, orgId),
        eq(routineScripts.routineId, routineId),
        ne(routineScripts.status, "retired"),
      ),
    );
  return row ?? null;
}

/** The routine's latest script, live or not: what its page shows, and why the last one went. */
export async function latestScript(db: Executor, orgId: string, routineId: string): Promise<RoutineScriptRow | null> {
  const [row] = await db
    .select()
    .from(routineScripts)
    .where(and(eq(routineScripts.orgId, orgId), eq(routineScripts.routineId, routineId)))
    .orderBy(desc(routineScripts.createdAt))
    .limit(1);
  return row ?? null;
}

/**
 * A proposal that passed its trial: in shadow, the live script before it retired as `replaced`, in one transaction.
 * Null when its routine's people turned habits off meanwhile: the routine's row is locked first, so a switch turned off
 * either comes before (and nothing is saved) or after (and `updateRoutine` retires what this saved).
 */
export async function saveScript(
  db: Database,
  input: {
    orgId: string;
    routineId: string;
    agentId: string;
    code: string;
    summary: string;
    tools: string[];
    state: Record<string, unknown>;
    sourceRunId: string;
    /** A widget's script: what its widget was when proved (`widgetFingerprint`). */
    widgetFingerprint?: string | null;
  },
  now = new Date(),
): Promise<RoutineScriptRow | null> {
  return db.transaction(async (tx) => {
    const [routine] = await tx
      .select({ allowed: routines.scriptsAllowed })
      .from(routines)
      .where(and(eq(routines.orgId, input.orgId), eq(routines.id, input.routineId)))
      .for("update");
    if (!routine?.allowed) return null;
    await tx
      .update(routineScripts)
      .set({ status: "retired", retiredReason: "replaced", retiredAt: now, updatedAt: now })
      .where(
        and(
          eq(routineScripts.orgId, input.orgId),
          eq(routineScripts.routineId, input.routineId),
          ne(routineScripts.status, "retired"),
        ),
      );
    const [row] = await tx
      .insert(routineScripts)
      .values({ ...input, status: "shadow", reviewedAt: now, createdAt: now, updatedAt: now })
      .returning();
    if (!row) throw new Error("routine script not saved");
    return row;
  });
}

/** Retires the routine's live script (that one only, with `scriptId`); null when there was none. */
export async function retireScript(
  db: Executor,
  input: { orgId: string; routineId: string; reason: RetireReason; byUserId?: string | null; scriptId?: string },
  now = new Date(),
): Promise<RoutineScriptRow | null> {
  const [row] = await db
    .update(routineScripts)
    .set({
      status: "retired",
      retiredReason: input.reason,
      retiredAt: now,
      retiredByUserId: input.byUserId ?? null,
      updatedAt: now,
    })
    .where(
      and(
        eq(routineScripts.orgId, input.orgId),
        eq(routineScripts.routineId, input.routineId),
        ne(routineScripts.status, "retired"),
        ...(input.scriptId ? [eq(routineScripts.id, input.scriptId)] : []),
      ),
    )
    .returning();
  return row ?? null;
}

/**
 * A widget changed (ADR 0317 §6), as `syncWidgetRoutine` brings its routine in line: a script proved on what it was
 * retires now (`edited`; another agent, `agent_changed`), and, as when a routine's work changes (`updateRoutine`), new
 * instructions, another agent or a retired script let its next update ask for another. `before` is the routine as it
 * was. Each firing checks the same before a script runs (`runRoutineScript`), whatever changed the widget.
 */
export async function widgetChanged(
  db: Executor,
  before: Pick<typeof routines.$inferSelect, "id" | "orgId" | "agentId" | "prompt" | "scriptAskedAt">,
  after: { prompt: string; widget: Parameters<typeof widgetFingerprint>[0] },
  now = new Date(),
): Promise<void> {
  const { orgId, id: routineId } = before;
  const live = await liveScript(db, orgId, routineId);
  const retired =
    live && live.widgetFingerprint !== widgetFingerprint(after.widget)
      ? await retireScript(
          db,
          {
            orgId,
            routineId,
            reason: live.agentId !== after.widget.agentId ? "agent_changed" : "edited",
            scriptId: live.id,
          },
          now,
        )
      : null;
  const newWork = before.agentId !== after.widget.agentId || before.prompt !== after.prompt;
  if (before.scriptAskedAt && (retired || newWork))
    await db
      .update(routines)
      .set({ scriptAskedAt: null })
      .where(and(eq(routines.id, routineId), eq(routines.orgId, orgId)));
}

/**
 * What one firing of the script leaves: its line on the routine run (`routine_runs.script`: mode, ending, calls,
 * time, never its facts; in shadow or at a recheck its report, a widget's data or another's message, until the run is
 * settled), and on the script its state (a firing that ended well) and counts. A failure in shadow retires it at once;
 * while active, the third in a row does, as do three escalations in a row in shadow or at a recheck, which prove
 * nothing. Returns the script when this firing retired it.
 */
export async function recordFiring(
  db: Database,
  input: {
    script: Pick<RoutineScriptRow, "id" | "orgId" | "routineId">;
    routineRunId: string;
    mode: ScriptMode;
    outcome: ScriptOutcome;
    code?: string;
    calls: number;
    ms: number;
    /** Its state after the firing; null keeps the one it had. */
    state: Record<string, unknown> | null;
    /** An active script's report that never reached its people (blocked where it reports): no firing it finished. */
    undelivered?: boolean;
    /** A widget's update in shadow or at a recheck: its checked data, to compare with the agent's. */
    data?: Record<string, unknown>;
    /** Another script's report in shadow or at a recheck: its message, to compare with what the agent posts. */
    message?: string;
  },
  now = new Date(),
): Promise<RoutineScriptRow | null> {
  const { script, mode, outcome } = input;
  const line: RoutineRunScript = {
    scriptId: script.id,
    mode,
    outcome,
    ...(input.code ? { code: input.code } : {}),
    calls: input.calls,
    ms: input.ms,
    ...(input.data && mode !== "active" ? { data: input.data } : {}),
    ...(input.message && mode !== "active" ? { message: input.message } : {}),
  };
  return db.transaction(async (tx) => {
    await tx
      .update(routineRuns)
      .set({ script: line })
      .where(and(eq(routineRuns.id, input.routineRunId), eq(routineRuns.orgId, script.orgId)));
    const failed = outcome === "error";
    const [row] = await tx
      .update(routineScripts)
      .set({
        lastRunAt: now,
        updatedAt: now,
        ...(input.state && !failed ? { state: input.state } : {}),
        ...(mode === "active" && (outcome === "report" || outcome === "silent")
          ? { ...(input.undelivered ? {} : { finished: sql`${routineScripts.finished} + 1` }), failuresInRow: 0 }
          : {}),
        ...(mode === "active" && outcome === "escalate"
          ? { escalated: sql`${routineScripts.escalated} + 1`, failuresInRow: 0 }
          : {}),
        ...(failed && mode !== "shadow" ? { failuresInRow: sql`${routineScripts.failuresInRow} + 1` } : {}),
        // In shadow or at a recheck nothing hands its escalations to the agent, which does that firing anyway, so one
        // that escalates every firing would never agree nor go (a recheck that proves nothing is followed by another):
        // escalations in a row there count as failures.
        ...(mode !== "active" && outcome === "escalate"
          ? { failuresInRow: sql`${routineScripts.failuresInRow} + 1` }
          : mode !== "active" && !failed
            ? { failuresInRow: 0 }
            : {}),
      })
      .where(and(eq(routineScripts.id, script.id), ne(routineScripts.status, "retired")))
      .returning();
    if (!row) return null;
    const stuck = mode !== "active" && outcome === "escalate" && row.failuresInRow >= RETIRE_AFTER_FAILURES;
    if (!failed && !stuck) return null;
    if (!stuck && mode !== "shadow" && row.failuresInRow < RETIRE_AFTER_FAILURES) return null;
    return retireScript(
      tx,
      { orgId: script.orgId, routineId: script.routineId, reason: "failing", scriptId: script.id },
      now,
    );
  });
}

/** A routine run's script line and its agent run, as the statement that ended the routine run returned them. */
export interface ScriptLineOfRun {
  script: RoutineRunScript | null;
  agentRunId: string | null;
}

/** The line of a routine run no script ran beside (a reminder's): nothing to settle. */
export const NO_SCRIPT_LINE: ScriptLineOfRun = { script: null, agentRunId: null };

/** What settling a shadow or recheck firing did to the script. */
export interface Settled {
  verdict: "agreed" | "disagreed" | null;
  /** The script became active with this firing (its creator is told). */
  promoted: RoutineScriptRow | null;
  /** The script was retired with this firing. */
  retired: RoutineScriptRow | null;
}

/**
 * A shadow or recheck firing, once its routine run ended (`afterRoutineRunEnded`): the script's ending against the
 * agent's (ADR 0317 §3). Silence against silence agrees; the script silent where the agent reported, or speaking where
 * it stayed silent, disagrees and retires it. Where both reported, their messages must say the same
 * (`firingReportVerdict`: code, then the judge, asked before the lock below as a model may take seconds); an agent
 * that woke itself where the script would only have posted disagrees, and two messages nobody could tell apart or
 * alike prove nothing. A widget's script compares its data with the agent's own update of that run
 * (`widgetDataDiff`): the same structure and words, numbers within a hair, else they disagree; an agent that made no
 * update proves nothing. An escalation, a failure (its own count, `recordFiring`) and an agent that didn't finish
 * (failed, stopped, skipped) prove nothing either way. `PROMOTE_AFTER` agreements promote a shadow script; an
 * agreeing recheck confirms an active one. Each firing is settled once: its verdict is written on the routine run
 * first, and the script's data or message leave it then. `line`: the routine run's script and agent run as the
 * statement that ended it returned them; without it they are read here.
 */
export async function settleFiring(
  deps: { db: Database; judge?: Judge | null },
  ended: { orgId: string; routineRunId: string; status: string; line?: ScriptLineOfRun },
  now = new Date(),
): Promise<Settled> {
  const { db } = deps;
  const none: Settled = { verdict: null, promoted: null, retired: null };
  // Most routine runs had no script beside them: nothing more is read for them, nor any transaction opened.
  const [peek] = ended.line
    ? [ended.line]
    : await db
        .select({ script: routineRuns.script, agentRunId: routineRuns.agentRunId })
        .from(routineRuns)
        .where(and(eq(routineRuns.id, ended.routineRunId), eq(routineRuns.orgId, ended.orgId)));
  if (!peek?.script || peek.script.verdict || peek.script.mode === "active") return none;
  const { message: held } = peek.script;
  const said: ReportVerdict =
    held && peek.script.outcome === "report" && ended.status === "reported" && peek.agentRunId
      ? await firingReportVerdict(deps, { orgId: ended.orgId, agentRunId: peek.agentRunId, message: held })
      : null;
  return db.transaction(async (tx) => {
    const [run] = await tx
      .select({ script: routineRuns.script, routineId: routineRuns.routineId, target: routines.target })
      .from(routineRuns)
      .innerJoin(routines, eq(routines.id, routineRuns.routineId))
      .where(and(eq(routineRuns.id, ended.routineRunId), eq(routineRuns.orgId, ended.orgId)))
      .for("update", { of: routineRuns });
    const line = run?.script;
    if (!run || !line || line.verdict || line.mode === "active") return none;
    const { data, message, ...kept } = line;
    const target = run.target as { type?: unknown; widgetId?: unknown };
    const ofWidget = target.type === "widget";
    let verdict: Settled["verdict"] = null;
    if (ofWidget) {
      // Its data against the agent's own update of this run; none (it failed, said it couldn't, was stopped): nothing.
      const theirs =
        line.outcome === "report" && data && typeof target.widgetId === "string"
          ? await ownUpdate(tx, ended.orgId, target.widgetId, ended.routineRunId)
          : null;
      if (theirs && data) verdict = widgetDataDiff(data, theirs, 1).length === 0 ? "agreed" : "disagreed";
    } else if (
      (line.outcome === "report" || line.outcome === "silent") &&
      (ended.status === "reported" || ended.status === "silent")
    ) {
      const reported = line.outcome === "report";
      if (reported !== (ended.status === "reported")) verdict = "disagreed";
      else verdict = reported ? (message === held ? said : null) : "agreed";
    }
    if (verdict || data !== undefined || message !== undefined)
      await tx
        .update(routineRuns)
        .set({ script: { ...kept, ...(verdict ? { verdict } : {}) } })
        .where(eq(routineRuns.id, ended.routineRunId));
    if (!verdict) return none;
    const [script] = await tx
      .select()
      .from(routineScripts)
      .where(
        and(
          eq(routineScripts.id, line.scriptId),
          eq(routineScripts.orgId, ended.orgId),
          ne(routineScripts.status, "retired"),
        ),
      )
      .for("update");
    if (!script) return { ...none, verdict };
    if (verdict === "disagreed") {
      const retired = await retireScript(
        tx,
        { orgId: ended.orgId, routineId: run.routineId, reason: "disagreed", scriptId: script.id },
        now,
      );
      return { verdict, promoted: null, retired };
    }
    if (line.mode === "recheck" || script.status === "active") {
      await tx.update(routineScripts).set({ reviewedAt: now, updatedAt: now }).where(eq(routineScripts.id, script.id));
      return { ...none, verdict };
    }
    const agreements = script.agreements + 1;
    const promote = agreements >= PROMOTE_AFTER;
    const [row] = await tx
      .update(routineScripts)
      .set({
        agreements,
        updatedAt: now,
        ...(promote ? { status: "active", promotedAt: now, reviewedAt: now, failuresInRow: 0 } : {}),
      })
      .where(eq(routineScripts.id, script.id))
      .returning();
    return { verdict, promoted: promote ? (row ?? null) : null, retired: null };
  });
}
