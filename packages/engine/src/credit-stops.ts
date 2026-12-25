import { and, type Database, desc, eq, gt, schema, sql } from "@agenteschat/db";
import { caches } from "./cache";
import { creditStopSql, wentOnSql } from "./runs";

const { agentRuns } = schema;

/** How long a task that stopped for lack of credit is still offered to go on. */
export const CREDIT_STOP_MS = 7 * 24 * 3600_000;
/** Of them, the latest offered at once. */
const CREDIT_STOPS_MAX = 50;

/**
 * The workspace's runs that stopped for lack of credit and still wait for someone to continue them, the latest first.
 * Not one something already made up for: another run went on from it, its agent ended a later turn well in that thread,
 * its routine fired again since. Nor one a click can't repeat: an event's routine run (its event went with it), a
 * mission's turn (the mission has its own way on).
 */
export const creditStops = (db: Database, orgId: string) =>
  caches.orgReads.getOrLoad(`${orgId}:credit-stops`, async () => {
    const rows = await db
      .select({ id: agentRuns.id })
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.orgId, orgId),
          eq(agentRuns.status, "failed"),
          gt(agentRuns.finishedAt, new Date(Date.now() - CREDIT_STOP_MS)),
          creditStopSql(),
          sql`not ${wentOnSql(sql`agent_runs.id`)}`,
          sql`(case when agent_runs.background then exists (
              select 1 from routine_runs rr join routines rt on rt.id = rr.routine_id and rt.deleted_at is null
              where rr.agent_run_id = agent_runs.id and rr.trigger <> 'event' and not exists (
                select 1 from routine_runs nx where nx.routine_id = rr.routine_id and nx.at > rr.at
                and (nx.agent_run_id is not null or nx.status = 'queued')))
            else not exists (select 1 from agent_runs nx where nx.thread_root_id = agent_runs.thread_root_id
                and nx.agent_id = agent_runs.agent_id and nx.status = 'done' and nx.created_at > agent_runs.finished_at)
              and not exists (select 1 from missions mi where mi.org_id = agent_runs.org_id
                and mi.thread_root_id = agent_runs.thread_root_id) end)`,
        ),
      )
      .orderBy(desc(agentRuns.finishedAt))
      .limit(CREDIT_STOPS_MAX);
    return rows.map((r) => r.id);
  }) as Promise<string[]>;
