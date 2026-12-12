import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, desc, eq, gte, inArray, isNull, lt, or, schema, sql } from "@agenteschat/db";
import { noteOnMessage, publishMessageActions } from "../agent-actions";
import { editsAgentSql, seesAgentDetailsSql } from "../audience";
import { recordAudit } from "../audit";
import { caches } from "../cache";
import { ConflictError, NotFoundError } from "../errors";
import { can, requirePermission } from "../organizations";
import { enqueueIndex } from "../search";
import { restoreSkillSnapshot, type SkillSnapshot } from "../skill-updates";
import { requireAgentSkillChange } from "../skills";
import { channelReaderSql } from "../task-access";
import { listProposals } from "./proposals";

const { agentActions, agents, skills, contextItems, users } = schema;
type Period = { start: Date; end: Date };

/**
 * An agent's direct skill improvements have a versioned receipt instead of a proposal. Read that same record for
 * history, the card and Undo. Neither a requested installation nor a refresh from a link is something it learned.
 */
export async function skillImprovements(
  db: Database,
  actorId: string,
  orgId: string,
  options: { ids?: string[]; agentId?: string; applied?: Period; acceptedOnly?: boolean } = {},
) {
  if (options.ids?.length === 0) return [];
  const member = await requirePermission(db, actorId, orgId, "read");
  const actor = sql`${actorId}::text`;
  const created = eq(agentActions.kind, "skill.created");
  const { applied } = options;
  const rows = await db
    .select({
      id: agentActions.id,
      agentId: agents.id,
      agentName: agents.name,
      skillId: skills.id,
      name: skills.name,
      kind: agentActions.kind,
      at: agentActions.createdAt,
      undoneAt: agentActions.undoneAt,
      undoneBy: agentActions.undoneByUserId,
      undoneByName: users.name,
      // The scheduled job only needs ids. Never duplicate skill bodies in the DM or send them to a model.
      files: sql<string[] | null>`${agentActions.params}->'files'`,
      before: applied ? sql<string>`''` : sql<string>`coalesce(${agentActions.before}->>'body', '')`,
      after: applied ? sql<string>`''` : sql<string>`coalesce(${agentActions.after}->>'body', ${skills.description})`,
      undoable: sql<boolean>`${agentActions.undoneAt} is null and ${skills.deletedAt} is null
      and not ${skills.locked} and ${agents.archivedAt} is null and
      coalesce(case when ${created} then ${skills.version} = 1 and ${skills.ownerAgentId} = ${agentActions.agentId}
        and not ${skills.defaultForNewAgents} and not ${skills.titleByPerson}
        and not exists (select 1 from agent_skills x where x.org_id = ${orgId} and x.skill_id = ${skills.id}
          and x.agent_id <> ${agentActions.agentId} and x.enabled)
        and not exists (select 1 from routines r where r.org_id = ${orgId} and r.active and r.deleted_at is null
          and strpos(r.prompt, ${skills.slug}) > 0)
      else ${skills.version}::text = ${agentActions.after}->>'version'
        and ${skills.body} = ${agentActions.after}->>'body' end, false)`,
    })
    .from(agentActions)
    .innerJoin(skills, and(eq(skills.orgId, orgId), sql`${skills.id}::text = ${agentActions.targetId}`))
    .innerJoin(agents, and(eq(agents.orgId, orgId), eq(agents.id, agentActions.agentId)))
    .innerJoin(schema.channels, and(eq(schema.channels.orgId, orgId), eq(schema.channels.id, agentActions.channelId)))
    .leftJoin(users, eq(users.id, agentActions.undoneByUserId))
    .where(
      and(
        eq(agentActions.orgId, orgId),
        eq(agentActions.targetType, "skill"),
        isNull(agents.deletedAt),
        isNull(agents.builtin),
        or(
          and(created, sql`jsonb_array_length(${agentActions.after}->'noteIds') > 0`),
          and(
            eq(agentActions.kind, "skill.updated"),
            sql`${agentActions.params}->>'fromLink' is distinct from 'true'
          and ${agentActions.before}->>'version' is not null and ${agentActions.after}->>'version' is not null`,
          ),
        ),
        or(isNull(skills.deletedAt), sql`${agentActions.undoneAt} is not null`),
        // Personal skills stay with their person even for administrators. A team skill follows its editor rights.
        or(
          eq(skills.ownerUserId, actorId),
          and(
            isNull(skills.ownerUserId),
            can(member, "manage_agents")
              ? undefined
              : and(eq(skills.origin, "agent"), eq(skills.ownerAgentId, agents.id), editsAgentSql("agents", actor)),
          ),
        ),
        seesAgentDetailsSql("agents", actor),
        or(
          and(eq(schema.channels.kind, "channel"), eq(schema.channels.visibility, "public")),
          channelReaderSql(sql`${agentActions.channelId}`, actor),
        ),
        options.ids ? inArray(agentActions.id, options.ids) : undefined,
        options.agentId ? eq(agentActions.agentId, options.agentId) : undefined,
        applied || options.acceptedOnly ? isNull(agentActions.undoneAt) : undefined,
        applied ? and(gte(agentActions.createdAt, applied.start), lt(agentActions.createdAt, applied.end)) : undefined,
      ),
    )
    .orderBy(desc(agentActions.createdAt), desc(agentActions.id))
    .limit(200);
  return rows;
}

/**
 * Undo a particular improvement from history, even after the short undo on the original message expired. The
 * version, receipt and source notes move together. No other action gains a longer undo window.
 */
export async function undoSkillImprovement(
  deps: { db: Database; pubsub?: PubSub },
  actorId: string,
  orgId: string,
  id: string,
) {
  const { db } = deps;
  const changed = () => new ConflictError("The skill changed since this improvement.", "proposal.changed");
  const receipt = await db.transaction(async (tx) => {
    const as = tx as unknown as Database;
    const [action] = await tx
      .select()
      .from(agentActions)
      .where(
        and(
          eq(agentActions.orgId, orgId),
          eq(agentActions.id, id),
          eq(agentActions.targetType, "skill"),
          inArray(agentActions.kind, ["skill.created", "skill.updated"]),
        ),
      )
      .for("update");
    if (!action) return null;
    const [skill] = await tx
      .select()
      .from(skills)
      .where(and(eq(skills.orgId, orgId), eq(skills.id, action.targetId)))
      .for("update");
    if (!skill) throw new NotFoundError("Skill not found");
    await requireAgentSkillChange(as, actorId, orgId, skill);
    const [view] = await skillImprovements(as, actorId, orgId, { ids: [id] });
    if (!view) throw new NotFoundError("Improvement not found");
    if (action.undoneAt) throw new ConflictError("Already undone", "proposal.undone");
    if (!view.undoable) throw changed();
    const now = new Date();
    if (action.kind === "skill.created") {
      const noteIds = action.after?.noteIds as string[];
      await tx.update(skills).set({ deletedAt: now, updatedAt: now }).where(eq(skills.id, skill.id));
      // Only untouched, archived source notes can come back. Keep the refusal through the next daily pass.
      const restored = await tx
        .update(contextItems)
        .set({ status: "active", proposedAt: now, updatedAt: now })
        .where(
          and(
            eq(contextItems.orgId, orgId),
            inArray(contextItems.id, noteIds),
            eq(contextItems.status, "archived"),
            isNull(contextItems.supersededBy),
          ),
        )
        .returning({ id: contextItems.id });
      for (const item of restored) await enqueueIndex(tx, { orgId, kind: "context_item", sourceId: item.id });
    } else {
      const before = action.before as SkillSnapshot;
      const prior = skill.lastUpdate?.version === skill.version ? skill.lastUpdate.prior : null;
      await restoreSkillSnapshot(as, skill, before);
      await tx
        .update(skills)
        .set({ lastUpdate: null, ...(prior ? { editedSinceSource: prior.edited, linkBase: prior.linkBase } : {}) })
        .where(eq(skills.id, skill.id));
    }
    await tx.update(agentActions).set({ undoneAt: now, undoneByUserId: actorId }).where(eq(agentActions.id, id));
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "agent_action.undone",
      target: { type: "agent_action", id },
      details: { kind: action.kind, targetType: "skill", targetId: skill.id, agentId: action.agentId },
    });
    return action;
  });
  if (!receipt) return false;
  caches.contextPresence.delete(`${orgId}:`);
  await noteOnMessage(db, receipt, actorId, "undo").catch(() => {});
  if (receipt.messageId) await publishMessageActions(deps, orgId, receipt.messageId).catch(() => {});
  return true;
}

/** Most recent highlights, letting every agent speak once before another of the same agent's changes. */
export async function improvementIds(db: Database, actorId: string, orgId: string, applied: Period) {
  const proposals = await listProposals(db, actorId, orgId, { applied });
  const skills = await skillImprovements(db, actorId, orgId, { applied });
  const all = [
    ...proposals.flatMap((r) => (r.undoable && r.decidedAt ? [{ id: r.id, agentId: r.agentId, at: r.decidedAt }] : [])),
    ...skills.filter((r) => r.undoable),
  ].sort((a, b) => b.at.getTime() - a.at.getTime() || b.id.localeCompare(a.id));
  const first = new Set<string | null>();
  const highlights: string[] = [];
  for (const row of all) {
    if (first.has(row.agentId)) continue;
    first.add(row.agentId);
    highlights.push(row.id);
    if (highlights.length === 5) break;
  }
  for (const row of all) {
    if (highlights.length === 5) break;
    if (!highlights.includes(row.id)) highlights.push(row.id);
  }
  return highlights;
}
