import { type Database, rowsOf, sql } from "@agenteschat/db";
import { caches } from "./cache";
import { personAgentDmKey } from "./dms";
import { cutText } from "./format";
import { accountInUse } from "./standing";

/** Up to this many people are named in every prompt; past it, those the agent has a DM with come first. */
export const PEOPLE_IN_PROMPT = 15;

export type PersonHere = { name: string; handle: string | null; dm: boolean; lastAt: Date | null; total: number };

/**
 * The workspace's people as "# People here" names them: the ones the agent has a DM with first (latest message
 * first), then the rest by when they joined, at most `PEOPLE_IN_PROMPT`, each row carrying how many there are. Only
 * accounts in use, as `findMember` finds them; names and handles only, never what was said.
 */
export function peopleHere(db: Database, orgId: string, agentId: string): Promise<PersonHere[]> {
  return caches.agents.getOrLoad(`${orgId}:${agentId}:people`, async () => {
    const rows = rowsOf<{
      name: string;
      handle: string | null;
      dm: boolean;
      last_at: string | Date | null;
      total: number | string;
    }>(
      await db.execute(sql`with dms as (
          select c.id, c.dm_key from channel_members cm
          join channels c on c.id = cm.channel_id and c.org_id = cm.org_id
          where cm.org_id = ${orgId}::uuid and cm.agent_id = ${agentId}::uuid and c.kind = 'dm' and c.deleted_at is null)
        select users.name, om.handle, d.id is not null as dm,
          (select m.created_at from messages m where m.org_id = ${orgId}::uuid and m.channel_id = d.id
            order by m.created_at desc limit 1) as last_at,
          count(*) over () as total
        from organization_members om
        join users on users.id = om.user_id
        left join dms d on d.dm_key = ${personAgentDmKey("", agentId)} || om.user_id
        where om.org_id = ${orgId}::uuid and ${accountInUse}
        order by (d.id is null), last_at desc nulls last, om.created_at
        limit ${PEOPLE_IN_PROMPT}`),
    );
    return rows.map((r) => ({
      name: r.name,
      handle: r.handle,
      dm: r.dm,
      lastAt: r.last_at ? new Date(r.last_at) : null,
      total: Number(r.total),
    }));
  }) as Promise<PersonHere[]>;
}

const personLine = (p: PersonHere) => {
  const dm = p.dm ? `your DM${p.lastAt ? `, last message ${p.lastAt.toISOString().slice(0, 10)}` : ""}` : "";
  const marks = [p.handle ? `@${p.handle}` : "", dm].filter(Boolean);
  return `${cutText(p.name, 60)}${marks.length > 0 ? ` (${marks.join("; ")})` : ""}`;
};

/**
 * "# People here" for the system prompt, beside "# Your team": the workspace's people by name and @handle, marked
 * where the agent already has a DM with them, so a person named only by a pronoun is found among them.
 */
export function peoplePrompt(people: PersonHere[]) {
  const total = people[0]?.total ?? 0;
  if (total === 0) return "";
  const names = people.map(personLine).join(", ");
  const list =
    total > people.length
      ? `${people.length} of the ${total} people in this workspace, those you have a DM with first: ${names}. \`send_dm\` finds anyone else by name.`
      : `People in this workspace: ${names}.`;
  return `# People here\n${list}\nA person meant without a name ("her", "him", "ela", "ele") is one of them: someone in this conversation, else someone you already have a DM with. Ask who only when more than one fits.`;
}
