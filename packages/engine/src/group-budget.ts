import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, eq, schema } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import { listAgentGroups } from "./agent-groups";
import { groupBudgetGroup } from "./budget-paused-rows";
import { adminIds, BUDGET_WARNING_RATIO } from "./gateway";
import { notify, resolveNotifications } from "./notifications";
import { getMembership } from "./organizations";
import { personLocale } from "./requester";
import { budgetPercent, budgetPeriodOf, groupSpendThisMonth } from "./usage";

const { agentGroups } = schema;

/** What this process told already: past a mark, every other call of the month stops here. `notify` keeps it once for all. */
const told = new Set<string>();

/**
 * A department's agents spent (`ModelGatewayDeps.onGroupSpend`): past 80% and 100% of its monthly budget, who leads it
 * and who covers for them hear it once each, else who manages agents, as for an agent with no owner. Only who sees the
 * department, and a percentage, never an amount. It stops nothing, so the row doesn't wait on anybody.
 */
export async function tellGroupBudget(
  deps: { db: Database; pubsub?: PubSub },
  e: { orgId: string; groupId: string; budgetNanoUsd: number },
  now = new Date(),
) {
  const { db } = deps;
  const { orgId, groupId, budgetNanoUsd: budget } = e;
  const spent = (await groupSpendThisMonth(db, orgId, { groupId, now })).get(groupId) ?? 0;
  const level = spent >= budget ? "exhausted" : spent >= budget * BUDGET_WARNING_RATIO ? "warning" : null;
  if (!level) return;
  const period = budgetPeriodOf(now);
  const groupKey = groupBudgetGroup(groupId, period, budget, level);
  if (told.has(groupKey)) return;
  const seen = async (userId: string | null | undefined) =>
    userId && (await getMembership(db, userId, orgId))
      ? (await listAgentGroups(db, userId, orgId)).find((g) => g.id === groupId)
      : undefined;
  const tell = async (userIds: Iterable<string | null>) => {
    let any = false;
    for (const userId of new Set(userIds)) {
      const group = await seen(userId);
      if (!group || !userId) continue;
      any = true;
      const percent = Math.floor(budgetPercent(spent, budget));
      await notify(deps, {
        orgId,
        userIds: [userId],
        kind: "department_budget",
        groupKey,
        source: { label: group.name },
        latest: {
          percent,
          text: serverText(await personLocale(db, userId), "notifications.departmentBudget", {
            name: group.name,
            percent: String(percent),
          }),
        },
      });
    }
    return any;
  };
  const [people] = await db
    .select({ lead: agentGroups.leadUserId, backup: agentGroups.backupUserId })
    .from(agentGroups)
    .where(and(eq(agentGroups.orgId, orgId), eq(agentGroups.id, groupId)));
  if (!(await tell([people?.lead ?? null, people?.backup ?? null]))) await tell(await adminIds(db, orgId));
  // At the limit, the word that it was near is old.
  if (level === "exhausted")
    await resolveNotifications(deps, orgId, { groupKey: groupBudgetGroup(groupId, period, budget, "warning") });
  told.add(groupKey);
}
