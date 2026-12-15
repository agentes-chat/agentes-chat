import { and, type SQL, schema, sql } from "@agenteschat/db";
import { confidentialThreadSql } from "../confidential";

import { channelMaySql } from "../permissions";
import { visibleMessageSql } from "../personal-agents/activity";
import { personalReachSql } from "../personal-agents/reach";

const { messages, channelMembers } = schema;

/** Standing access only. A one-message invitation must never grant timeline or channel access. */
export const externalReadsSql = (agentId: SQL, channelId: SQL): SQL<boolean> =>
  sql<boolean>`exists (select 1 from ${channelMembers} xr
    where xr.channel_id = ${channelId} and xr.agent_id = ${agentId})`;

/**
 * Whether the conversation a question or a note to an external agent came from (ADR 0283 §13) still lets it read:
 * resolved now, in the same statement as the content, never from what was stored when it was asked. The source is a
 * conversation (`channelId`) and, when there is one, the message the asking chain started from (`messageId`): it must
 * still be there, in that conversation, not deleted and outside a confidential thread by its current root (a message
 * moved into a confidential thread since is out). False with no conversation.
 */
export const originReadableSql = (agentId: SQL, origin: { orgId: SQL; channelId: SQL; messageId: SQL }): SQL<boolean> =>
  sql<boolean>`(${origin.channelId} is not null
    and exists (select 1 from ${schema.channels} oc where oc.id = ${origin.channelId} and oc.org_id = ${origin.orgId}
      and oc.archived_at is null)
    and ${externalReadsSql(agentId, origin.channelId)}
    and (${origin.messageId} is null or exists (select 1 from ${schema.messages} om
      where om.org_id = ${origin.orgId} and om.id = ${origin.messageId} and om.channel_id = ${origin.channelId}
        and om.deleted_at is null and coalesce(om.meta ->> 'confidential', '') <> 'true'
        and not ${confidentialThreadSql(origin.orgId, sql`coalesce(om.thread_id, om.id)`)})))`;

/**
 * A message the agent reads only while every conversation it may carry words from allows it (ADR 0283 §13): each copy
 * another agent made for it (`meta.consultation`, a question, a note or a mention's note) carries all its sources
 * (`meta.consultation.origins`), and an answer delivered as a notice carries its answering run's (`meta.noticeOrigins`); it
 * is readable only while `originReadableSql` holds for every one. One marked as a consultation without sources is
 * never read (fail closed). Any other message: true.
 */
export const consultationMessageReadableSql = (agentId: SQL, message: { orgId: SQL; meta: SQL }): SQL<boolean> => {
  const allReadable = (origins: SQL) => sql`not exists (select 1 from jsonb_array_elements(${origins}) xo
      where not ${originReadableSql(agentId, {
        orgId: message.orgId,
        channelId: sql`nullif(xo ->> 'channelId', '')::uuid`,
        messageId: sql`nullif(xo ->> 'messageId', '')::uuid`,
      })})`;
  return sql<boolean>`((not (${message.meta} ? 'consultation') or (
      jsonb_typeof(${message.meta} -> 'consultation' -> 'origins') = 'array'
      and jsonb_array_length(${message.meta} -> 'consultation' -> 'origins') > 0
      and ${allReadable(sql`${message.meta} -> 'consultation' -> 'origins'`)}))
    and (not (${message.meta} ? 'noticeOrigins') or (jsonb_typeof(${message.meta} -> 'noticeOrigins') = 'array'
      and ${allReadable(sql`${message.meta} -> 'noticeOrigins'`)})))`;
};

/**
 * What it may not read: a deleted message, a notice for an agent, a confidential thread's words. A thread is
 * confidential by its row (`confidential_threads`, on the root the message is under now), the one record that says so
 * at once: a message's own `meta.confidential` comes with its seal, which a message written while the mark committed
 * or moved into the thread since gets only at the daily pass (`sealStragglers`). The flag is checked too.
 */
const readableAlways = (
  requester: string | null,
) => sql`${messages.deletedAt} is null and ${messages.meta} -> 'notice' is null
  and ${visibleMessageSql(requester)}
  and coalesce(${messages.meta} ->> 'confidential', '') <> 'true'
  and not ${confidentialThreadSql(sql`${messages.orgId}`, sql`coalesce(${messages.threadId}, ${messages.id})`)}`;

/**
 * What it may read, for this agent: `readableAlways`, and a question or a note another agent sent it only while the
 * conversation it came from still allows it (ADR 0283 §13, `consultationMessageReadableSql`).
 */
export const externalReadable = (agentId: string, requester: string | null = null) =>
  and(
    readableAlways(requester),
    requester === null
      ? undefined
      : sql`${messages.authorAgentId} = ${agentId}::uuid and ${messages.meta}->'approval'->>'requester_id' = ${requester}`,
    consultationMessageReadableSql(sql`${agentId}::uuid`, {
      orgId: sql`${messages.orgId}`,
      meta: sql`${messages.meta}`,
    }),
  ) as SQL;

/** A retained, explicit mention by the current owner grants only this original message.
 * Re-evaluate on delivery, read and reply. Neither a reply in the same thread nor a moved message qualifies.
 * The called channel follows the same reach rule as a native personal run, without expanding to its history.
 */
export const personalInvocationSql = (agentId: SQL) => sql<boolean>`exists (
  select 1 from ${schema.externalAgentWakes} iw
  join ${schema.agents} ia on ia.id = iw.agent_id and ia.org_id = iw.org_id
  join ${schema.channels} ic on ic.id = iw.channel_id and ic.org_id = iw.org_id
  join ${channelMembers} im on im.channel_id = ic.id and im.org_id = ic.org_id and im.user_id = ia.owner_user_id
  where iw.org_id = ${messages.orgId} and iw.agent_id = ${agentId}
    and iw.message_id = ${messages.id} and iw.channel_id = ${messages.channelId}
    and iw.thread_root_id is not distinct from ${messages.threadId}
    and ic.archived_at is null
    -- A DM wake is classified by conversation even when its owner's explicit mention invited the agent.
    and ((iw.reason = 'mention' and ic.kind = 'channel')
      or (iw.reason = 'dm' and ic.kind = 'dm' and ic.dm_key like 'u:%|u:%'))
    and ia.external and ia.deleted_at is null and ia.admin_hold_at is null and ia.operator_hold_at is null
    and ${messages.authorType} = 'person' and ${messages.authorUserId} = ia.owner_user_id
    and ia.id = any(${messages.mentionedAgentIds}) and ${messages.editedAt} is null
    and ${messages.audience} is null and ${readableAlways(null)}
    and ${personalReachSql("ia", "ic", sql`array[ic.id]`)}
    and ${channelMaySql(sql`ic.org_id`, sql`ic.id`, sql`ia.owner_user_id`, "talk_to_agents")}
    and ${channelMaySql(sql`ic.org_id`, sql`ic.id`, sql`ia.owner_user_id`, "post")}
)`;
