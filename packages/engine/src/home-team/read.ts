import type { Database } from "@agenteschat/db";
import { type LiveActivityItem, liveActivityStateOf, liveActivityStepWords, liveActivityUrl } from "../live-activity";
import { listMemberships } from "../organizations";
import type { PushLocale } from "../push-messages";
import { accountClosed } from "../standing";
import { watchTeams } from "../watch";
import type { TeamAgent, TeamNow } from "./moments";

/**
 * What `userId`'s agents are at, in every workspace they read, for the widget on their phone: the requests waiting on
 * them as the Dynamic Island has them, then every agent they can talk to that is at work, each line in `locale` and
 * only as they may read it.
 */
export async function teamNow(db: Database, userId: string, locale: PushLocale, now = new Date()): Promise<TeamNow> {
  const none: TeamNow = { at: now, waiting: [], working: [], last: null, any: false };
  if (await accountClosed(db, userId)) return none;
  const memberships = (await listMemberships(db, userId)).filter((m) => m.permissions.has("read"));
  if (memberships.length === 0) return none;
  const [{ items }, { teams }] = await Promise.all([
    liveActivityStateOf(db, userId, now),
    watchTeams(db, userId, memberships, locale, now),
  ]);
  const team = teams.flat();
  const accents = new Map(memberships.map((m) => [m.orgId, m.orgAccent ?? null]));
  const agents = new Map<string, TeamAgent>(
    team.map(({ id, orgId, name, look }) => [id, { id, name, look, accent: accents.get(orgId) ?? null }]),
  );
  const shown = (kind: (k: LiveActivityItem["kind"]) => boolean) =>
    items.flatMap((item) => {
      const agent = agents.get(item.agentId);
      if (!agent || !kind(item.kind)) return [];
      return [{ agent, line: liveActivityStepWords(locale, item), url: item.channelId ? liveActivityUrl(item) : null }];
    });
  const waiting = shown((kind) => kind !== "working" && kind !== "paused");
  const own = shown((kind) => kind === "working");
  const said = new Set([...waiting, ...own].map((s) => s.agent.id));
  const others = team.flatMap((a) => {
    const agent = agents.get(a.id);
    return a.working && agent && !said.has(a.id) ? [{ agent, line: a.line, url: null }] : [];
  });
  const last = team
    .filter((a) => !a.working && a.activeAt !== null)
    .reduce<(typeof team)[number] | null>((l, a) => ((a.activeAt ?? 0) > (l?.activeAt ?? 0) ? a : l), null);
  return {
    at: now,
    waiting,
    working: [...own, ...others],
    last: last?.activeAt ? { name: last.name, at: new Date(last.activeAt) } : null,
    any: team.length > 0,
  };
}
