import { type SQL, sql } from "@agenteschat/db";

/**
 * SQL: the agent's AI answered a whole call since `since`. The one proof that a refused key, a spent credit or a full
 * plan is over: its state says nothing of them (`agentAiState`). Never for the right hand, who thinks for each person
 * with their own AI.
 */
export const agentAnsweredSince = (orgId: string | SQL, agentId: string | SQL, since: SQL) =>
  sql<boolean>`exists (select 1 from usage_records answered join agents answerer on answerer.id = answered.agent_id
    where answered.org_id = ${orgId} and answered.agent_id = ${agentId} and answered.kind = 'agent'
      and not answered.partial and answered.created_at > ${since} and answerer.builtin is null)`;
