import { and, type Database, desc, type Executor, eq, ne, schema, sql } from "@agenteschat/db";
import { nextCronTime } from "../cron";
import { ruleOccurrences, type ScheduleRule } from "../rrule";

/**
 * A routine's script on record (ADR 0317 §3, §4): saving a proposal, the mode each scheduled firing runs it in, what a
 * firing leaves on the script and on its routine run, the comparison with the agent that proves it in shadow, and
 * every way it is retired. Pure bookkeeping: running it is `run.ts`, proposing it `tool.ts`.
 */

const { routineScripts, routineRuns } = schema;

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
] as const;
export type RetireReason = (typeof RETIRE_REASONS)[number];

const DAY = 86_400_000;

/** How many times a schedule fires in the week after `now` (at most 200). */
export function firingsPerWeek(
  r: { rule: Record<string, unknown> | null; cron: string | null; timezone: string | null },
  now: Date,
): number {
  const to = new Date(now.getTime() + 7 * DAY);
  if (r.rule) return ruleOccurrences(r.rule as unknown as ScheduleRule, now, to, 200).length;
  if (!r.cron) return 0;
  let n = 0;
  let at = nextCronTime(r.cron, r.timezone ?? "UTC", now);
  while (at && at < to && n < 200) {
    n++;
    at = nextCronTime(r.cron, r.timezone ?? "UTC", at);
  }
  return n;
}

/** After a person sent the routine back to its agent, how long it stays the agent's: no script, nor an invitation. */
export const SENT_BACK_HOLD = 30 * DAY;

/** Whether the routine's latest script is one a person sent back less than `SENT_BACK_HOLD` ago. */
export const sentBackLately = (last: Pick<RoutineScriptRow, "retiredReason" | "retiredAt"> | null, now: Date) =>
  last?.retiredReason === "undone" && !!last.retiredAt && now.getTime() - last.retiredAt.getTime() < SENT_BACK_HOLD;

/** How long an active script runs before one firing goes back to shadow (ADR 0317 §4). */
export const recheckAfter = (perWeek: number) => (perWeek >= 7 * 24 ? 7 : perWeek >= 7 ? 14 : 28) * DAY;

/** The mode a scheduled firing runs the live script in: proving itself, rechecked, or in the agent's place. */
export function firingMode(
  script: Pick<RoutineScriptRow, "status" | "reviewedAt">,
  perWeek: number,
  now: Date,
): ScriptMode {
  if (script.status === "shadow") return "shadow";
  return now.getTime() - script.reviewedAt.getTime() >= recheckAfter(perWeek) ? "recheck" : "active";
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

/** A proposal that passed its trial: in shadow, the live script before it retired as `replaced`, in one transaction. */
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
  },
  now = new Date(),
): Promise<RoutineScriptRow> {
  return db.transaction(async (tx) => {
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
 * What one firing of the script leaves: its line on the routine run (`routine_runs.script`: mode, ending, calls,
 * time, never its message or facts), and on the script its state (a firing that ended well) and counts. A failure in
 * shadow retires it at once; while active, the third in a row does. Returns the script when this firing retired it.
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
          ? { finished: sql`${routineScripts.finished} + 1`, failuresInRow: 0 }
          : {}),
        ...(mode === "active" && outcome === "escalate"
          ? { escalated: sql`${routineScripts.escalated} + 1`, failuresInRow: 0 }
          : {}),
        ...(failed && mode !== "shadow" ? { failuresInRow: sql`${routineScripts.failuresInRow} + 1` } : {}),
        // In shadow nothing hands its escalations to the agent, so one that escalates every firing would never agree
        // nor go: escalations in a row there count as failures.
        ...(mode === "shadow" && outcome === "escalate"
          ? { failuresInRow: sql`${routineScripts.failuresInRow} + 1` }
          : mode === "shadow" && !failed
            ? { failuresInRow: 0 }
            : {}),
      })
      .where(and(eq(routineScripts.id, script.id), ne(routineScripts.status, "retired")))
      .returning();
    if (!row) return null;
    const stuck = mode === "shadow" && outcome === "escalate" && row.failuresInRow >= RETIRE_AFTER_FAILURES;
    if (!failed && !stuck) return null;
    if (!stuck && mode !== "shadow" && row.failuresInRow < RETIRE_AFTER_FAILURES) return null;
    return retireScript(
      tx,
      { orgId: script.orgId, routineId: script.routineId, reason: "failing", scriptId: script.id },
      now,
    );
  });
}

/** What settling a shadow or recheck firing did to the script. */
export interface Settled {
  verdict: "agreed" | "disagreed" | null;
  /** The script became active with this firing (its creator is told). */
  promoted: RoutineScriptRow | null;
  /** The script was retired with this firing. */
  retired: RoutineScriptRow | null;
}

/**
 * A shadow or recheck firing, once its routine run ended (`afterRoutineRunEnded`): code compares the script's ending
 * with the agent's (ADR 0317 §3). A report against a report and silence against silence agree; the script silent
 * where the agent reported, or speaking where it stayed silent, disagree and retire it. An escalation, a failure (its
 * own count, `recordFiring`) and an agent that didn't finish (failed, stopped, skipped) prove nothing either way.
 * `PROMOTE_AFTER` agreements in a row promote a shadow script; an agreeing recheck confirms an active one. Each firing
 * is settled once: its verdict is written on the routine run first.
 */
export async function settleFiring(
  db: Database,
  ended: { orgId: string; routineRunId: string; status: string },
  now = new Date(),
): Promise<Settled> {
  const none: Settled = { verdict: null, promoted: null, retired: null };
  if (ended.status !== "reported" && ended.status !== "silent") return none;
  return db.transaction(async (tx) => {
    const [run] = await tx
      .select({ script: routineRuns.script, routineId: routineRuns.routineId })
      .from(routineRuns)
      .where(and(eq(routineRuns.id, ended.routineRunId), eq(routineRuns.orgId, ended.orgId)))
      .for("update");
    const line = run?.script;
    if (!run || !line || line.verdict || line.mode === "active") return none;
    if (line.outcome !== "report" && line.outcome !== "silent") return none;
    const verdict = (line.outcome === "report") === (ended.status === "reported") ? "agreed" : "disagreed";
    await tx
      .update(routineRuns)
      .set({ script: { ...line, verdict } })
      .where(eq(routineRuns.id, ended.routineRunId));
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
