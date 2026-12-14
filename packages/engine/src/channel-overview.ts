import { type Database, rowsOf, schema, sql } from "@agenteschat/db";
import { channelAudienceSql } from "./channels";
import { quietNoticeSql } from "./notices";
import { can, requirePermission } from "./organizations";
import { visibleMessageSql } from "./personal-agents/activity";
import { heldMessageSql } from "./personal-agents/admit";
import { ROUTINE_ROOM_PREFIX } from "./routine-brief";

const { channels, channelMembers, agents, messages, integrationApps, integrationAppChannels, agentGroups } = schema;

/** An integration app that reads a channel (ADR 0251), and whether it may post there. */
export interface ChannelOverviewApp {
  id: string;
  name: string;
  color: string;
  canPost: boolean;
}

/**
 * One channel of Settings › Channels (ADR 0309): its settings for everyone who manages channels, and what happens inside
 * it only where the reader already reads it (`inside`).
 */
export interface ChannelOverviewRow {
  id: string;
  name: string;
  topic: string;
  layout: "chat" | "forum" | "alerts";
  /** A voice channel (ADR 0298). */
  voice: boolean;
  visibility: "public" | "private";
  /** How many roles a private channel is limited to (ADR 0125); 0 otherwise. */
  audienceRoles: number;
  /** Its sector (ADR 0240); null: in none. */
  sector: { id: string; name: string } | null;
  createdAt: string;
  /** Archived (never deleted: a deleted channel is never listed). */
  archivedAt: string | null;
  isMember: boolean;
  /**
   * The reader reads it, or may join and read it, by the rules of the channel list: public, a member, limited to a
   * role they hold, or an administrator (ADR 0151). Otherwise the counts, the apps and the last activity are null.
   */
  inside: boolean;
  /** People in it; null when not `inside`. */
  people: number | null;
  /** Agents in it (not archived); null when not `inside`. */
  agents: number | null;
  /** The integration apps that read it; null when not `inside`. */
  apps: ChannelOverviewApp[] | null;
  /** When its latest message was written (a thread's reply too, never a quiet notice); null when not `inside` or empty. */
  lastActivityAt: string | null;
}

interface Row {
  id: string;
  name: string;
  topic: string;
  layout: "chat" | "forum" | "alerts";
  voice: boolean | string;
  visibility: "public" | "private";
  roles: number | string;
  group_id: string | null;
  group_name: string | null;
  created_at: Date | string;
  archived_at: Date | string | null;
  is_member: boolean | string;
  inside: boolean | string;
  people: number | string | null;
  agent_count: number | string | null;
  apps: ChannelOverviewApp[] | string | null;
  last_at: Date | string | null;
}

const iso = (v: Date | string) => (v instanceof Date ? v : new Date(v)).toISOString();
const yes = (v: boolean | string | null) => v === true || v === "t" || v === "true";

/**
 * Every channel of the workspace, archived ones too, for who manages channels (`manage_channels`): never a direct
 * conversation, a task's or a file's conversation, a routine's room or a deleted channel. It reads no message's words;
 * what is inside a channel (who is in it, which apps read it, when it was last written in) shows only where the reader
 * reads it already (`inside`), so a private channel they are not in and could not join shows its name and settings
 * alone, as the archived channels' list (`listArchivedChannels`) and `updateChannel` already let them see and change.
 * Each action the screen offers is its own route with its own check: this read grants nothing.
 */
export async function channelOverview(db: Database, actorId: string, orgId: string): Promise<ChannelOverviewRow[]> {
  const membership = await requirePermission(db, actorId, orgId, "manage_channels");
  // Administrators read every channel (ADR 0151); anyone else what the channel list shows them.
  const admin = can(membership, "administrator") ? sql`true` : sql`false`;
  const inside = sql`(c.visibility = 'public' or cm.id is not null or ${admin} or ${channelAudienceSql("c", sql`${actorId}`)})`;
  const rows = rowsOf<Row>(
    await db.execute(sql`select c.id, c.name, c.topic, c.layout, c.voice, c.visibility,
        cardinality(c.audience_role_ids) as roles, c.group_id, g.name as group_name, c.created_at, c.archived_at,
        (cm.id is not null) as is_member, ${inside} as inside,
        case when ${inside} then (select count(*)::int from ${channelMembers} p
          where p.org_id = c.org_id and p.channel_id = c.id and p.user_id is not null) end as people,
        case when ${inside} then (select count(*)::int from ${channelMembers} a join ${agents} ag on ag.id = a.agent_id
          where a.org_id = c.org_id and a.channel_id = c.id and ag.archived_at is null) end as agent_count,
        case when ${inside} then (select coalesce(json_agg(json_build_object('id', ia.id, 'name', ia.name,
            'color', ia.color, 'canPost', iac.can_post) order by lower(ia.name), ia.id), '[]'::json)
          from ${integrationAppChannels} iac join ${integrationApps} ia on ia.id = iac.app_id and ia.org_id = iac.org_id
          where iac.org_id = c.org_id and iac.channel_id = c.id) end as apps,
        case when ${inside} then (select ${messages.createdAt} from ${messages}
          where ${messages.orgId} = c.org_id and ${messages.channelId} = c.id and ${messages.deletedAt} is null
            and not ${quietNoticeSql(sql`${messages.meta}`)} and ${visibleMessageSql(null)}
            and not ${heldMessageSql(sql`${messages}`)}
          order by ${messages.createdAt} desc limit 1) end as last_at
      from ${channels} c
      left join ${channelMembers} cm on cm.org_id = c.org_id and cm.channel_id = c.id and cm.user_id = ${actorId}
      left join ${agentGroups} g on g.id = c.group_id and g.org_id = c.org_id
      where c.org_id = ${orgId}::uuid and c.kind = 'channel' and c.deleted_at is null
        and (c.dm_key is null or left(c.dm_key, ${ROUTINE_ROOM_PREFIX.length}) <> ${ROUTINE_ROOM_PREFIX})
      order by (c.archived_at is not null), lower(c.name), c.id`),
  );
  return rows.map((r) => {
    const seen = yes(r.inside);
    const apps = typeof r.apps === "string" ? (JSON.parse(r.apps) as ChannelOverviewApp[]) : r.apps;
    return {
      id: r.id,
      name: r.name,
      topic: r.topic,
      layout: r.layout,
      voice: yes(r.voice),
      visibility: r.visibility,
      audienceRoles: Number(r.roles ?? 0),
      sector: r.group_id && r.group_name !== null ? { id: r.group_id, name: r.group_name } : null,
      createdAt: iso(r.created_at),
      archivedAt: r.archived_at ? iso(r.archived_at) : null,
      isMember: yes(r.is_member),
      inside: seen,
      people: seen ? Number(r.people ?? 0) : null,
      agents: seen ? Number(r.agent_count ?? 0) : null,
      apps: seen ? (apps ?? []) : null,
      lastActivityAt: seen && r.last_at ? iso(r.last_at) : null,
    };
  });
}
