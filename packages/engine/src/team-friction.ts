import { type Database, rowsOf, sql } from "@agenteschat/db";
import { failureFingerprintSql, TOOL_CALL } from "./agent-audit";
import { type AccountNameRow, accountDisplayName } from "./ai-accounts/name";
import { agentOwnerIds } from "./audience";
import type { TeamWatchProblem } from "./team-watch";

/**
 * "Atritos da equipe": what makes the team trip over itself, read from what the server already stores, with no model
 * call. Each is one more cause of the right hand's team watch (`team-watch.ts`), told once to the one person who can
 * fix it, as a plain row that rings no device unless work is stuck on it now (`blocking`).
 *
 * - `access_gap`: a connected app refused or failed the same call the same way at least `GAP_TIMES` times today, in two
 *   runs or more. The agent hears it as a wall in its tool result (`repeatedFailureNote`); its owner hears it here.
 * - `ask_loop`: an agent asked the same teammate `LOOP_ASKS` times within `LOOP_WINDOW` (it asks again instead of
 *   waiting for the answer).
 * - `polling`: an agent came back to the same conversation by its own `follow_up` `POLL_TIMES` times within
 *   `POLL_WINDOW` (it checks instead of handing the wait on).
 * - `always_candidate`: a person approved the same kind of action of one agent `ALWAYS_TIMES` times this week and
 *   refused none, where "Aprovar sempre" is offered: they may let it go without asking (a suggestion only, the level
 *   stays theirs).
 * - `routines_orphaned`: an archived agent's dashboard routines stopped with it (their widgets say it, nobody's inbox).
 * - `plan_limit`: one AI account made two agents or more wait at its limit today.
 * - `mention_nowhere`: an agent @mentioned a teammate that isn't in that conversation and handed it nothing after, so
 *   nobody got it.
 *
 * Rows carry names and counts, never a message's or a call's text. Confidential runs' audit rows (no reason kept) and
 * calls in a person's own connection are left out. Waits for a computer are never read here.
 */

export const FRICTION_CAUSES = [
  "access_gap",
  "ask_loop",
  "polling",
  "always_candidate",
  "routines_orphaned",
  "plan_limit",
  "mention_nowhere",
] as const;
export type FrictionCause = (typeof FRICTION_CAUSES)[number];

export const GAP_TIMES = 3;
export const LOOP_ASKS = 3;
const LOOP_WINDOW = "15 minutes";
export const POLL_TIMES = 4;
const POLL_WINDOW = "3 hours";
export const ALWAYS_TIMES = 3;
/** A mention that reached nobody is left this long for its agent to hand it on by itself, as its note told it to. */
const MENTION_GRACE = "30 minutes";
/** An archive's routines are left this long for whoever archived it to hand them on. */
const ORPHAN_GRACE = "1 hour";

type AgentRow = { id: string; name: string; ownerUserId: string | null; ownerRoleId: string | null };

/** The UTC day of a time: a cause about a day's pattern is a new episode on another day. */
const dayOf = (at: string | Date) => new Date(at).toISOString().slice(0, 10);

/** Everything rubbing in the workspace now, as team watch problems. */
export async function frictionProblems(db: Database, orgId: string, now: Date): Promise<TeamWatchProblem[]> {
  const at = sql`${now.toISOString()}::timestamptz`;
  const day = sql`(${at} - interval '1 day')`;
  const team = rowsOf<AgentRow>(
    await db.execute(sql`select a.id, a.name, a.owner_user_id as "ownerUserId", a.owner_role_id as "ownerRoleId"
      from agents a where a.org_id = ${orgId} and a.archived_at is null and a.deleted_at is null`),
  );
  const byId = new Map(team.map((a) => [a.id, a]));
  const ids = `{${team.map((a) => a.id).join(",")}}`;
  const out: TeamWatchProblem[] = [];
  /** One agent's own trouble: its owners hear it, else the first who manages it. */
  const agentProblem = async (cause: FrictionCause, a: AgentRow, episode: string, since: Date) =>
    out.push({
      cause,
      id: a.id,
      name: a.name,
      episode,
      since,
      ripe: true,
      to: await agentOwnerIds(db, orgId, a),
      orElseManager: true,
      source: { agentId: a.id },
    });

  // access_gap: a connected app's own answer (no gateway refusal: those say their way out), same words, today.
  const gaps = rowsOf<{ tool: string; key: string; agents: string[]; since: string }>(
    await db.execute(sql`select a.target_id as tool, md5(${failureFingerprintSql(sql`a.details->>'reason'`)}) as key,
        array_agg(distinct a.actor_id) as agents, min(a.created_at) as since
      from audit_log a
      where a.org_id = ${orgId} and a.action = ${TOOL_CALL} and a.actor_type = 'agent'
        and a.outcome in ('failed', 'refused') and a.created_at > ${day}
        and a.details->>'connector' is not null and a.details->>'refusal' is null
        and a.details->>'confidential' is null and a.details->>'personalOf' is null
      group by a.target_id, 2
      having count(*) >= ${GAP_TIMES} and count(distinct a.run_id) >= 2`),
  );
  for (const g of gaps) {
    const agents = g.agents.flatMap((id) => (byId.has(id) ? [byId.get(id) as AgentRow] : []));
    if (agents.length === 0) continue;
    const one = agents.length === 1 ? agents[0] : undefined;
    out.push({
      cause: "access_gap",
      id: `${g.tool}:${g.key}`,
      name: g.tool,
      // The same wall is told once: a gap that stays is no news the next day.
      episode: g.key,
      since: new Date(g.since),
      ripe: true,
      // One agent's: its owners. Several agents': whoever manages the team.
      to: one ? await agentOwnerIds(db, orgId, one) : null,
      orElse: "manage_agents",
      ...(one ? { source: { agentId: one.id } } : {}),
    });
  }

  // ask_loop: the same teammate asked again and again within minutes. A heads-up asks nothing.
  const loops = rowsOf<{ asker: string; since: string }>(
    await db.execute(sql`select t.asker, min(t.created_at) as since from (
        select c.asker_agent_id as asker, c.created_at, count(*) over (
          partition by c.asker_agent_id, c.target_agent_id order by c.created_at
          range between interval '${sql.raw(LOOP_WINDOW)}' preceding and current row) as n
        from agent_consultations c
        where c.org_id = ${orgId} and c.created_at > ${day} and c.close_reason is distinct from 'delivered'
      ) t where t.n >= ${LOOP_ASKS} group by t.asker`),
  );
  for (const l of loops) {
    const a = byId.get(l.asker);
    if (a) await agentProblem("ask_loop", a, dayOf(l.since), new Date(l.since));
  }

  // One pass over the agents' own lines of the day: follow-ups set, plan-limit waits, mentions that reached nobody.
  // By author (indexed) within the day's partitions: the workspace's agents only.
  const lines = sql`messages m where m.org_id = ${orgId} and m.author_agent_id = any(${ids}::uuid[])
    and m.created_at > ${day} and m.deleted_at is null`;

  // polling: back in the same place by its own follow-up, over and over.
  const polls = rowsOf<{ agent: string; since: string }>(
    await db.execute(sql`select t.agent, min(t.created_at) as since from (
        select m.author_agent_id as agent, m.created_at, count(*) over (
          partition by m.author_agent_id, m.channel_id, m.thread_id order by m.created_at
          range between interval '${sql.raw(POLL_WINDOW)}' preceding and current row) as n
        from ${lines} and m.meta->'notice'->>'kind' = 'follow_up'
      ) t where t.n >= ${POLL_TIMES} group by t.agent`),
  );
  for (const p of polls) {
    const a = byId.get(p.agent);
    if (a) await agentProblem("polling", a, dayOf(p.since), new Date(p.since));
  }

  // mention_nowhere: a teammate named where it isn't, and nothing handed to it since.
  const missed = rowsOf<{ agent: string; since: string }>(
    await db.execute(sql`select m.author_agent_id as agent, min(m.created_at) as since from ${lines}
        and jsonb_typeof(m.meta->'unreachedAgents') = 'array' and jsonb_array_length(m.meta->'unreachedAgents') > 0
        and m.created_at < ${at} - interval '${sql.raw(MENTION_GRACE)}'
        and exists (select 1 from agents t where t.org_id = m.org_id and t.archived_at is null
          and t.handle in (select jsonb_array_elements_text(m.meta->'unreachedAgents'))
          and not exists (select 1 from agent_consultations c where c.org_id = m.org_id
            and c.asker_agent_id = m.author_agent_id and c.target_agent_id = t.id and c.created_at >= m.created_at))
      group by m.author_agent_id`),
  );
  for (const m of missed) {
    const a = byId.get(m.agent);
    if (a) await agentProblem("mention_nowhere", a, dayOf(m.since), new Date(m.since));
  }

  // plan_limit: one account's limit stopping two agents or more today. Blocking while one still waits on it.
  const limits = rowsOf<AccountNameRow & { id: string; by: string | null; since: string; blocking: boolean }>(
    await db.execute(sql`select ma.id, ma.kind, ma.label, ma.provider, ma.plan, ma.email, ma.created_by as "ownerId",
        ma.created_by as by, min(m.created_at) as since,
        exists (select 1 from agent_runs r join agents w on w.id = r.agent_id
          where r.org_id = ${orgId} and w.brain_account_id = ma.id and r.status = 'waiting_input'
            and coalesce(r.state, r.transcript)->'waitingForBrain'->>'code' = 'plan_limit') as blocking
      from messages m
      join agents a on a.id = m.author_agent_id
      join machine_accounts ma on ma.id = a.brain_account_id and ma.org_id = ${orgId}
      where m.org_id = ${orgId} and m.author_agent_id = any(${ids}::uuid[]) and m.created_at > ${day}
        and m.deleted_at is null and m.meta->'usageWait'->>'code' = 'plan_limit'
      group by ma.id, ma.kind, ma.label, ma.provider, ma.plan, ma.email, ma.created_by
      having count(distinct m.author_agent_id) >= 2`),
  );
  for (const p of limits)
    out.push({
      cause: "plan_limit",
      id: p.id,
      name: accountDisplayName(p),
      ownName: accountDisplayName(p, p.by),
      episode: dayOf(p.since),
      since: new Date(p.since),
      ripe: true,
      to: p.by,
      orElse: "configure",
      source: { accountId: p.id },
      ...(p.blocking ? { blocking: true as const } : {}),
    });

  // always_candidate: approved again and again by the same person this week, never refused, "Aprovar sempre" offered.
  const always = rowsOf<{ agent: string; tool: string; by: string; since: string }>(
    await db.execute(sql`select ap.agent_id as agent, ap.tool, ap.decided_by_user_id as by, min(ap.decided_at) as since
      from approvals ap
      where ap.org_id = ${orgId} and ap.status = 'approved' and ap.decided_by_user_id is not null
        and ap.decided_at > ${at} - interval '7 days'
        and not exists (select 1 from approvals r where r.org_id = ap.org_id and r.agent_id = ap.agent_id
          and r.tool = ap.tool and r.status = 'refused' and r.decided_at > ${at} - interval '7 days')
      group by ap.agent_id, ap.tool, ap.decided_by_user_id
      having count(*) >= ${ALWAYS_TIMES} and bool_or(ap.approve_always is not null)`),
  );
  for (const c of always) {
    const a = byId.get(c.agent);
    if (!a) continue;
    out.push({
      cause: "always_candidate",
      id: `${a.id}:${c.tool}`,
      name: `${a.name} (${c.tool})`,
      // Told once: a person who keeps approving by hand chose to.
      episode: c.tool,
      since: new Date(c.since),
      ripe: true,
      to: c.by,
      needs: "approve_actions",
      source: { agentId: a.id },
    });
  }

  // routines_orphaned: the dashboard routines of an agent archived lately, still paused by it. Their widgets say it,
  // no inbox does (`notifyRoutinePaused` leaves a widget's to its widget); other routines' people heard it then.
  const orphans = rowsOf<{ id: string; name: string; since: string }>(
    await db.execute(sql`select a.id, a.name, a.archived_at as since from routines rt
      join agents a on a.id = rt.agent_id and a.org_id = rt.org_id
      where rt.org_id = ${orgId} and rt.deleted_at is null and not rt.active and rt.paused_reason = 'agent_archived'
        and rt.target->>'type' = 'widget' and a.archived_at > ${at} - interval '7 days'
        and a.archived_at < ${at} - interval '${sql.raw(ORPHAN_GRACE)}'
      group by a.id, a.name, a.archived_at`),
  );
  for (const o of orphans)
    out.push({
      cause: "routines_orphaned",
      id: o.id,
      name: o.name,
      episode: String(new Date(o.since).getTime()),
      since: new Date(o.since),
      ripe: true,
      to: null,
      orElse: "manage_routines",
      source: { agentId: o.id },
    });

  return out;
}
