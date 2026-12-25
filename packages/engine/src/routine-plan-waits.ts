import { and, type Executor, eq, inArray, schema, sql } from "@agenteschat/db";
import { runState } from "./run-state";

const { agentRuns, routineRuns } = schema;

/** The inbox row of the routines waiting on one plan sign-in (`usageWaitKey`). */
export const routinePlanWaitGroup = (waitKey: string) => `routine_waiting_plan:${waitKey}`;

/**
 * The routines' runs that wait on a plan or a budget now. `group`: the inbox row of the plan it is parked on
 * (`routinePlanWaitGroup`), null while it asks that plan again (woken, no turn through yet): refused there it parks
 * again with no new notice, so its routine still counts as waiting.
 */
export async function routinePlanWaits(db: Executor, orgId: string) {
  const wait = sql`${runState}->'waitingForBrain'`;
  const rows = await db
    .select({
      runId: agentRuns.id,
      routineId: routineRuns.routineId,
      parked: sql<boolean>`${agentRuns.status} = 'waiting_input'`,
      waitKey: sql<string | null>`${wait}->>'waitKey'`,
      code: sql<string | null>`${wait}->>'code'`,
      model: sql<string | null>`${wait}->>'model'`,
    })
    .from(agentRuns)
    .innerJoin(routineRuns, eq(routineRuns.agentRunId, agentRuns.id))
    .where(
      and(
        eq(agentRuns.orgId, orgId),
        inArray(agentRuns.status, ["queued", "running", "waiting_input"]),
        sql`${runState} ? 'usageWait'`,
      ),
    );
  return rows.map(({ parked, waitKey, ...r }) => ({
    ...r,
    group: parked ? routinePlanWaitGroup(waitKey ?? "") : null,
  }));
}
