import { createHash } from "node:crypto";
import { and, type Database, eq, type SQL, schema, sql } from "@agenteschat/db";
import { ForbiddenError, NotFoundError } from "../errors";
import { channelMaySql } from "../permissions";
import { personalReachSql } from "../personal-agents/reach";
import type { ExternalAgentPrincipal } from "./principal";
import { activeT3Access, bindingWhere, verifiedT3Connection } from "./t3";
import { requireT3Delivery } from "./t3-oauth";
import { type ExternalTrafficDeps, postAsExternalAgent } from "./traffic";

const { externalAgentWakes: w } = schema;
const missing = () => new NotFoundError("Conversation not found", "external_agent.channel");

// No invitation is implied by the existence of a binding. Only explicit standing choices
// and the owner's own agent DM survive without a request reference.
export function standingT3Channel(p: ExternalAgentPrincipal, channel: SQL) {
  return sql<boolean>`exists(select 1 from ${schema.agents} ta join ${schema.channels} tc on tc.org_id=ta.org_id
 where ta.id=${p.agentId}::uuid and ta.org_id=${p.orgId}::uuid and tc.id=${channel}
 and tc.deleted_at is null and tc.archived_at is null
 and (tc.dm_key='a:' || ta.id::text || '|u:' || ta.owner_user_id or
 (ta.reach->'contextVersion'='1'::jsonb and (tc.kind='channel' or (tc.kind='dm' and tc.dm_key like 'u:%|u:%'))))
 and ${personalReachSql("ta", "tc", sql`array[]::uuid[]`)}
 and ${channelMaySql(sql`ta.org_id`, sql`tc.id`, sql`ta.owner_user_id`, "talk_to_agents")})`;
}

export async function requestAccess(db: Database, p: ExternalAgentPrincipal, request: string, wake?: string) {
  const [row] = await db
    .select({ id: w.id })
    .from(w)
    .where(and(eq(w.orgId, p.orgId), eq(w.agentId, p.agentId), eq(w.messageId, request)));
  if (!row || (wake && row.id !== wake)) throw missing();
  const access = await activeT3Access(db, p, row.id);
  if (!access) throw missing();
  return access;
}

export async function personalConnection(db: Database, p: ExternalAgentPrincipal) {
  const connection = await verifiedT3Connection(db, p);
  if (!connection?.personal) throw missing();
  return connection;
}

export async function replyFromT3(
  deps: ExternalTrafficDeps,
  p: ExternalAgentPrincipal,
  args: {
    message_id: string;
    questionnaire?: import("./traffic").ExternalPostInput["questionnaire"];
    text: string;
    interim?: boolean;
    idempotency_key: string;
    wake_id?: string;
  },
) {
  const { db } = deps;
  const initial = await requestAccess(db, p, args.message_id, args.wake_id);
  await personalConnection(db, p);
  const b = schema.t3Bindings;
  const key = createHash("sha256")
    .update(JSON.stringify(["t3-update", initial.id, args.idempotency_key]))
    .digest("hex");
  return postAsExternalAgent(
    deps,
    p,
    {
      replyTo: args.message_id,
      questionnaire: args.questionnaire,
      text: args.text,
      interim: args.interim,
      idempotencyKey: key,
    },
    async (tx) => {
      const [current] = await tx.select().from(b).where(bindingWhere(initial.binding)).for("update");
      if (!current) throw missing();
      const access = await requestAccess(tx, p, args.message_id, initial.id);
      if (access.active && !args.interim)
        throw new ForbiddenError(
          "The bridge sends the first final answer. Use interim for progress or follow up after that turn.",
        );
      await requireT3Delivery(tx, current, access.proof);
    },
  );
}

export async function listT3Channels(db: Database, p: ExternalAgentPrincipal) {
  const { binding, proof } = await personalConnection(db, p);
  const c = schema.channels;
  const conversations = await db
    .select({ id: c.id, kind: c.kind, name: sql<string | null>`case when ${c.kind}='channel' then ${c.name} end` })
    .from(c)
    .where(and(eq(c.orgId, p.orgId), standingT3Channel(p, sql`${c.id}`)))
    .orderBy(c.id)
    .limit(200);
  const end = await personalConnection(db, p);
  if (end.binding.generation !== binding.generation || end.proof.link !== proof.link) throw missing();
  return { conversations };
}
