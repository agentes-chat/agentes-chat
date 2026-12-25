import { and, type Database, desc, eq, gt, schema, sql } from "@agenteschat/db";
import { agentsOnlyIn } from "./agent-work";
import { caches } from "./cache";
import { workStep } from "./no-ai";
import { creditStopSql, wentOnSql } from "./runs";

const { agentRuns, agentRunSteps } = schema;

/** How long a task that stopped for lack of credit is still offered to go on. */
export const CREDIT_STOP_MS = 7 * 24 * 3600_000;
/** Of the whole workspace's, the latest read; what one person sees of them has its own maximum (`taskManager`). */
const CREDIT_STOPS_MAX = 500;

/**
 * A routine's run goes on as "Run now", from the start: only the latest firing, and only when it had done nothing that
 * would be done twice (what a CLI did in its session leaves no step). An event's firing can't be repeated: its event
 * went with it.
 */
const routineMayRunAgain = () => sql`(agent_runs.brain_session_id is null
  and not exists (select 1 from ${agentRunSteps} where ${agentRunSteps.runId} = agent_runs.id and ${workStep(false)})
  and exists (
    select 1 from routine_runs rr join routines rt on rt.id = rr.routine_id and rt.deleted_at is null
    where rr.agent_run_id = agent_runs.id and rr.trigger <> 'event' and rr.status not in ('reported', 'silent')
      and not exists (select 1 from routine_runs nx where nx.routine_id = rr.routine_id and nx.at > rr.at
        and (nx.agent_run_id is not null or nx.status = 'queued'))))`;

/**
 * The message that asked is still there, and nothing made up for it: its agent ended a later turn well in that thread,
 * or the same person sent the same words again in the same place (each message of a main timeline is its own thread),
 * whose run is the one that stands. The same words about another file or another quoted message ask something else.
 */
const askStillStands = () => sql`exists (
  select 1 from messages m where m.org_id = agent_runs.org_id and m.id = agent_runs.trigger_message_id
    and m.deleted_at is null and not exists (
      select 1 from messages again where again.org_id = m.org_id and again.channel_id = m.channel_id and again.id <> m.id
        and again.created_at > agent_runs.finished_at and again.author_user_id = m.author_user_id
        and again.thread_id is not distinct from m.thread_id and again.deleted_at is null
        and m.body <> '' and again.body = m.body
        and coalesce(again.meta->'artifacts' = m.meta->'artifacts', again.meta->'artifacts' is null)
        and coalesce(again.meta->'replyTo' = m.meta->'replyTo', again.meta->'replyTo' is null)))
  and not exists (select 1 from agent_runs nx where nx.thread_root_id = agent_runs.thread_root_id
    and nx.agent_id = agent_runs.agent_id and nx.status = 'done' and nx.created_at > agent_runs.finished_at)`;

/** Another agent asked it, or it was among agents alone: the one that asked heard it failed and went on without it. */
const betweenAgents = () => sql`(exists (select 1 from agent_consultations ac where ac.target_run_id = agent_runs.id)
  or exists (select 1 from channels c where c.id = agent_runs.channel_id and ${agentsOnlyIn("c")}))`;

/**
 * The workspace's runs that stopped for lack of credit and that a person's Continue can take on, the latest first. Not
 * one another run went on from, one of an archived agent or about a task finished since, nor a mission's turn (the
 * mission has its own way on).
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
          sql`exists (select 1 from agents a where a.id = agent_runs.agent_id and a.archived_at is null)`,
          sql`not exists (select 1 from issues i where i.id = agent_runs.issue_id and i.status in ('done', 'canceled'))`,
          sql`(case when agent_runs.background then ${routineMayRunAgain()}
            else ${askStillStands()} and not ${betweenAgents()}
              and not exists (select 1 from missions mi where mi.org_id = agent_runs.org_id
                and mi.thread_root_id = agent_runs.thread_root_id) end)`,
        ),
      )
      .orderBy(desc(agentRuns.finishedAt))
      .limit(CREDIT_STOPS_MAX);
    return rows.map((r) => r.id);
  }) as Promise<string[]>;
