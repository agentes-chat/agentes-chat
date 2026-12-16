import { and, eq, isNull, schema, sql } from "@agenteschat/db";

const { artifacts: a, messages: m } = schema;
export const attachedFileSql = (agentId: string) =>
  and(
    eq(a.orgId, m.orgId),
    eq(a.channelId, m.channelId),
    eq(a.kind, "file"),
    isNull(a.deletedAt),
    sql`(${a.threadId} is null or ${a.threadId}=coalesce(${m.threadId},${m.id}))`,
    sql`(${m.meta}->'artifacts') @> jsonb_build_array(jsonb_build_object('id',${a.id},'version',${a.currentVersion}))`,
    sql`(${a.agentBase} is distinct from 'none' or ${agentId}::uuid = any(${a.agentViewIds}) or ${agentId}::uuid = any(${a.agentEditIds}) or (${a.createdByType}='agent' and ${a.createdById}=${agentId}))`,
  );
