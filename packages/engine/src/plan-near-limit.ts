import type { PlanUsage, PlanWindow } from "@agenteschat/adapters";
import { PLAN_CRITICAL } from "@agenteschat/ui/plan-state";
import { type NotificationDeps, notify, resolveNotifications } from "./notifications";

const DAY_MS = 86_400_000;

/** The limits worth a warning: five hours renew before anyone needs to plan for them. */
const PERIODS = ["weekly", "monthly"] as const;
const periodOf = (w: PlanWindow) =>
  w.kind === "monthly" ? "monthly" : w.kind.startsWith("seven_day") ? "weekly" : null;

/** The windows of `period` almost full, each with its reset (without one nothing tells two of its periods apart). */
const nearWindows = (usage: PlanUsage | null | undefined, period: (typeof PERIODS)[number]) =>
  (usage?.windows ?? []).flatMap((w) => {
    const resets = Date.parse(w.resetsAt ?? "");
    return periodOf(w) === period && w.usedPercent >= PLAN_CRITICAL && resets ? [{ ...w, resets }] : [];
  });

/**
 * A plan's reading went from `was` to `next`: who connected it hears once that a weekly or monthly limit is almost
 * full (`PLAN_CRITICAL`), as an inbox row that rings no device, and the row is done once that limit has room again.
 * Asks the database nothing unless a limit crossed the line.
 */
export async function noticePlanNearLimit(
  deps: NotificationDeps,
  plan: {
    orgId: string;
    /** Who connected it; null: nobody is told. */
    userId: string | null;
    /** The plan's name, as its owner reads it. */
    name: string;
    /** Its coding plan's id, else its CLI's: the mark the apps draw. */
    provider: string;
    machineId: string;
    accountId?: string;
    /** What names the plan in the row's key: one plan signed in several times says it once. */
    key: () => Promise<string>;
  },
  was: PlanUsage | null | undefined,
  next: PlanUsage | null | undefined,
) {
  const { orgId, userId } = plan;
  if (!userId) return;
  const now = (deps.now?.() ?? new Date()).getTime();
  for (const period of PERIODS) {
    const before = nearWindows(was, period);
    const after = nearWindows(next, period).filter((w) => w.resets > now);
    if (before.length > 0 && (after.length === 0 || before.every((w) => w.resets <= now)))
      await resolveNotifications(deps, orgId, {
        groupKeyPrefix: `plan_near_limit:${await plan.key()}:${period}:`,
        kind: "plan_near_limit",
      });
    // Told at the crossing, not by the key alone: some CLIs say a reset seconds apart at each reading, which may fall
    // on either side of midnight.
    const [top] = after
      .filter((w) => !before.some((b) => b.kind === w.kind && Math.abs(b.resets - w.resets) < DAY_MS))
      .sort((a, b) => b.usedPercent - a.usedPercent);
    if (!top) continue;
    await notify(deps, {
      orgId,
      userIds: [userId],
      kind: "plan_near_limit",
      groupKey: `plan_near_limit:${await plan.key()}:${period}:${new Date(top.resets).toISOString().slice(0, 10)}`,
      source: { machineId: plan.machineId, accountId: plan.accountId },
      latest: {
        plan: plan.name,
        provider: plan.provider,
        percent: Math.round(top.usedPercent),
        window: top.kind,
        resetsAt: top.resetsAt,
      },
    });
  }
}
