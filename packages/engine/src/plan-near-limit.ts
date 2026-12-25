import type { PlanUsage, PlanWindow } from "@agenteschat/adapters";
import { and, eq, inArray, schema } from "@agenteschat/db";
import { PLAN_CRITICAL } from "@agenteschat/ui/plan-state";
import { type NotificationDeps, notify, resolveNotifications } from "./notifications";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

type NearWindow = PlanWindow & { resets: number };

/** One limit in one of its periods: some CLIs say a reset seconds apart at each reading, or in whole days ("in 3 days"). */
const sameLimit = (a: NearWindow) => (b: NearWindow) => a.kind === b.kind && Math.abs(a.resets - b.resets) < DAY_MS;

/**
 * The weekly and monthly limits almost full (five hours renew before anyone needs to plan for them), each with its
 * reset: without one nothing tells two of its periods apart. A model's own week goes unsaid while the whole plan's,
 * which stops it too, is almost full.
 */
function nearWindows(usage: PlanUsage | null | undefined): NearWindow[] {
  const near = (usage?.windows ?? []).flatMap((w) => {
    const resets = Date.parse(w.resetsAt ?? "");
    const counts = w.kind === "monthly" || w.kind.startsWith("seven_day");
    return counts && w.usedPercent >= PLAN_CRITICAL && resets ? [{ ...w, resets }] : [];
  });
  const wholeWeek = (w: NearWindow) => near.some(sameLimit({ ...w, kind: "seven_day" }));
  return near.filter((w) => w.kind === "monthly" || w.kind === "seven_day" || !wholeWeek(w));
}

export const PLAN_NEAR_LIMIT_GROUP = "plan_near_limit:";
/** The key of a computer's own sign-in, which never says whose account it is. */
export const ownPlanKey = (kind: string) => `own:${kind}`;

/**
 * The group keys a limit's row may have: its reset's hour, or one near it. A login of the same account is matched
 * within a day; a computer's own sign-in says no account, so only a reset at the same hour makes it the same plan.
 */
const groupKeys = (keys: string[], w: NearWindow) =>
  keys.flatMap((key, i) => {
    const away = i > 0 || key.startsWith("own:") ? 1 : 23;
    return Array.from({ length: 2 * away + 1 }, (_, n) => groupKey(key, w, n - away));
  });
const groupKey = (key: string, w: NearWindow, hours = 0) =>
  `${PLAN_NEAR_LIMIT_GROUP}${key}:${w.kind}:${new Date((Math.round(w.resets / HOUR_MS) + hours) * HOUR_MS).toISOString().slice(0, 13)}`;

/**
 * A plan's reading went from `was` to `next`: who connected it hears once that a weekly or monthly limit is almost
 * full (`PLAN_CRITICAL`), as an inbox row that rings no device, and the row is done once that limit has room again. One
 * the engine closed comes back when the limit fills again; one its person marked done doesn't.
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
    /** What names the plan in its rows' keys, then the other names the same plan may have been told under. */
    keys: () => Promise<string[]>;
  },
  was: PlanUsage | null | undefined,
  next: PlanUsage | null | undefined,
) {
  const { orgId, userId } = plan;
  if (!userId) return;
  const now = (deps.now?.() ?? new Date()).getTime();
  const before = nearWindows(was);
  const after = nearWindows(next).filter((w) => w.resets > now);
  // A turn may name only some of the limits: one it leaves out says nothing of its room.
  const says = (w: NearWindow) =>
    !next || next.windows.some((n) => n.kind === w.kind && (n.usedPercent < PLAN_CRITICAL || n.resetsAt));
  const ended = before.filter((w) => !after.some(sameLimit(w)) && says(w));
  const crossed = after.filter((w) => !before.some(sameLimit(w)));
  if (ended.length + crossed.length === 0) return;
  const keys = await plan.keys();
  const [key] = keys;
  if (!key) return;
  const { notifications } = schema;
  const told = (w: NearWindow) =>
    deps.db
      .select({
        id: notifications.id,
        groupKey: notifications.groupKey,
        doneAt: notifications.doneAt,
        doneByUser: notifications.doneByUser,
      })
      .from(notifications)
      .where(
        and(
          eq(notifications.orgId, orgId),
          eq(notifications.userId, userId),
          inArray(notifications.groupKey, groupKeys(keys, w)),
        ),
      );
  for (const w of ended) await resolveNotifications(deps, orgId, { ids: (await told(w)).map((r) => r.id) });
  for (const w of crossed) {
    const rows = await told(w);
    if (rows.some((r) => !r.doneAt || r.doneByUser)) continue;
    await notify(deps, {
      orgId,
      userIds: [userId],
      kind: "plan_near_limit",
      groupKey: rows[0]?.groupKey ?? groupKey(key, w),
      source: { machineId: plan.machineId, accountId: plan.accountId },
      latest: {
        plan: plan.name,
        provider: plan.provider,
        percent: Math.round(w.usedPercent),
        window: w.kind,
        resetsAt: w.resetsAt,
      },
    });
  }
}
