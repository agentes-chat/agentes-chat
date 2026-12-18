import { and, type Executor, eq, gte, isNotNull, lte, or, schema, sql } from "@agenteschat/db";
import { PROMOTE_AFTER, type RoutineScriptRow, type ScriptMode, type ScriptOutcome } from "./store";

const { routineRuns: runs, agentRuns: agents, usageRecords: usage } = schema;

type Change = {
  runs: number;
  tokens: number;
  elapsedMs: number | null;
  costNanoUsd: number | null;
};

/** The last week of this program, including tests, failures and handovers. Unknown values stay unknown. */
export interface RoutineScriptImpact {
  runs: number;
  withoutAI: number;
  tokens: number | null;
  elapsedMs: number | null;
  costNanoUsd: number | null;
  /** Actual minus estimated agent use for comparable completions only. Negative means saved. */
  change: Change | null;
}

/** Use the same four counters as the routine list, including cache traffic. */
export const routineTokens = sql`${usage.inputTokens} + ${usage.outputTokens}
  + ${usage.cacheReadTokens} + ${usage.cacheWriteTokens}`;

/**
 * One row per firing, however many model calls it took. Look only at the week and the original proof window
 * (routine_id, created_at). No code, reports, state or tool arguments leave the database with these counts.
 */
function measurements(db: Executor, script: RoutineScriptRow, since: Date, now: Date) {
  const agent = sql`${usage.kind} = 'agent'`;
  const unpriced = sql`${usage.billedTo} <> 'org' or ${usage.costEstimated}`;
  return db
    .select({
      at: runs.createdAt,
      brain: runs.brain,
      status: runs.status,
      agentStatus: agents.status,
      mode: sql<ScriptMode>`${runs.script}->>'mode'`,
      outcome: sql<ScriptOutcome>`${runs.script}->>'outcome'`,
      agreed: sql<boolean>`${runs.script}->>'verdict' = 'agreed'`,
      choices: sql<number>`coalesce((${runs.script}->>'choices')::int, 0)`,
      scriptMs: sql<number>`(${runs.script}->>'ms')::int`,
      start: agents.startedAt,
      end: runs.finishedAt,
      usedAI: sql<boolean>`count(${usage.id}) > 0`,
      tokens: sql`coalesce(sum(${routineTokens}), 0)`.mapWith(Number),
      agentTokens: sql`coalesce(sum(${routineTokens}) filter (where ${agent}), 0)`.mapWith(Number),
      decisions: sql`count(*) filter (where ${usage.kind} = 'router' and (${routineTokens}) > 0)`.mapWith(Number),
      partial: sql<boolean>`bool_or(${usage.partial})`,
      unpriced: sql<boolean>`bool_or(${unpriced})`,
      cost: sql`coalesce(sum(${usage.costNanoUsd}), 0)`.mapWith(Number),
      agentCost: sql`coalesce(sum(${usage.costNanoUsd}) filter (where ${agent}), 0)`.mapWith(Number),
    })
    .from(runs)
    .leftJoin(agents, and(eq(agents.id, runs.agentRunId), eq(agents.orgId, script.orgId)))
    .leftJoin(usage, and(eq(usage.runId, runs.agentRunId), eq(usage.orgId, script.orgId)))
    .where(
      and(
        eq(runs.orgId, script.orgId),
        eq(runs.routineId, script.routineId),
        eq(runs.trigger, "schedule"),
        isNotNull(runs.finishedAt),
        lte(runs.finishedAt, now),
        sql`${runs.script}->>'scriptId' = ${script.id}`,
        or(
          gte(runs.createdAt, since),
          script.promotedAt
            ? and(
                gte(runs.createdAt, script.createdAt),
                lte(runs.createdAt, script.promotedAt),
                sql`${runs.script}->>'verdict' = 'agreed'`,
              )
            : undefined,
        ),
      ),
    )
    .groupBy(runs.id, agents.id);
}

type Measurement = Awaited<ReturnType<typeof measurements>>[number];

function elapsed(row: Measurement): number | null {
  if (!row.start || !row.end) return null;
  const ms = row.end.getTime() - row.start.getTime();
  return ms >= 0 ? ms : null;
}

const finished = (row: Measurement) =>
  row.agentStatus === "done" &&
  ((row.outcome === "silent" && row.status === "silent") || (row.outcome === "report" && row.status === "reported"));

const solo = (row: Measurement) => row.mode === "active" && finished(row);
const complete = (row: Measurement) =>
  !row.partial && row.decisions >= row.choices && (solo(row) || row.agentTokens > 0);

function sum(rows: Measurement[], read: (row: Measurement) => number | null): number | null {
  let total = 0;
  for (const row of rows) {
    const n = read(row);
    if (n === null) return null;
    total += n;
  }
  return total;
}

/**
 * Match a completed run to at least three independent agreements with the same outcome and brain. Count only
 * the agent's own model calls in the reference and subtract the time spent running the script beside it.
 * All measured calls (including ai.choose) count on the active side. Never extrapolate to a handover.
 */
function estimate(rows: Measurement[], week: Measurement[], money: boolean): RoutineScriptImpact["change"] {
  const key = (r: Measurement) => `${r.brain}/${r.outcome}`;
  const groups = new Map<string, Measurement[]>();
  for (const row of rows) {
    if (row.mode === "active" || !row.agreed || !finished(row) || !row.agentTokens || row.partial) continue;
    const group = groups.get(key(row)) ?? [];
    group.push(row);
    groups.set(key(row), group);
  }
  const averages = new Map<string, Omit<Change, "runs">>();
  for (const [group, matches] of groups) {
    if (matches.length < PROMOTE_AFTER) continue;
    const before = sum(matches, (r) => {
      const ms = elapsed(r);
      return ms !== null && ms >= r.scriptMs ? ms - r.scriptMs : null;
    });
    averages.set(group, {
      tokens: matches.reduce((n, r) => n + r.agentTokens, 0) / matches.length,
      elapsedMs: before === null ? null : before / matches.length,
      costNanoUsd:
        money && matches.every((r) => !r.unpriced && r.brain === "model")
          ? matches.reduce((n, r) => n + r.agentCost, 0) / matches.length
          : null,
    });
  }
  const change: Change = { runs: 0, tokens: 0, elapsedMs: 0, costNanoUsd: 0 };
  for (const row of week) {
    if (!solo(row) || !complete(row) || !row.brain) continue;
    const before = averages.get(key(row));
    if (!before) continue;
    change.runs++;
    change.tokens += row.tokens - before.tokens;
    const time = elapsed(row);
    if (change.elapsedMs !== null)
      change.elapsedMs = time === null || before.elapsedMs === null ? null : change.elapsedMs + time - before.elapsedMs;
    if (change.costNanoUsd !== null)
      change.costNanoUsd =
        row.unpriced || before.costNanoUsd === null ? null : change.costNanoUsd + row.cost - before.costNanoUsd;
  }
  return change.runs
    ? {
        runs: change.runs,
        tokens: Math.round(change.tokens),
        elapsedMs: change.elapsedMs === null ? null : Math.round(change.elapsedMs),
        costNanoUsd: change.costNanoUsd === null ? null : Math.round(change.costNanoUsd),
      }
    : null;
}

/** Requested only on opening a live habit, under the same read policy as its code. */
export async function scriptImpact(
  db: Executor,
  script: RoutineScriptRow,
  since: Date,
  now: Date,
  money: boolean,
): Promise<RoutineScriptImpact | null> {
  const rows = await measurements(db, script, since, now);
  const week = rows.filter((r) => r.at >= since);
  if (!week.length) return null;
  const measured = week.every(complete);
  return {
    runs: week.length,
    withoutAI: week.filter((r) => solo(r) && !r.choices && !r.usedAI).length,
    tokens: measured ? sum(week, (r) => r.tokens) : null,
    elapsedMs: sum(week, elapsed),
    costNanoUsd:
      measured && money && week.every((r) => !r.unpriced && r.brain === "model") ? sum(week, (r) => r.cost) : null,
    change: estimate(rows, week, money),
  };
}
