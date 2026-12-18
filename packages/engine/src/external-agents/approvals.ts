import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, eq, isNull, schema, sql } from "@agenteschat/db";
import { z } from "zod";
import { changeOperation, lockOperation } from "../agent-hub/operation-store";
import { canTalkTo, speakerOf } from "../audience";
import { isChannelMember, requireChannelAccess } from "../channels";
import { sha256 } from "../crypto";
import { ConflictError, ForbiddenError, NotFoundError } from "../errors";
import { publishMessageCreated } from "../events";
import { messageView, parseMentionHandles } from "../messages";
import { can } from "../organizations";
import { enqueue } from "../outbox";
import { heldMessageSql } from "../personal-agents/admit";
import { standingRefusal } from "../standing";
import { redactCredentials } from "../tool-detail";
import { principalStillLive } from "./events";
import type { ExternalAgentPrincipal } from "./principal";
import { externalReadable, externalReadsSql } from "./reach";

const { externalApprovals: approvals, messages, agents } = schema;
type Row = typeof approvals.$inferSelect;
type Scope = Pick<Row, "orgId" | "agentId">;
type Deps = { db: Database; pubsub: PubSub };
export const EXPIRE_EXTERNAL_APPROVAL = "external_agent.expire_approval";
export const operationIdSchema = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/);
const plain = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((s) => !!s.trim() && !s.includes("\0") && redactCredentials(s) === s);
export const approvalSchema = z.strictObject({
  operation_id: operationIdSchema,
  title: plain(120),
  preview: plain(5000),
  role_ids: z.array(z.uuid().toLowerCase()).min(1).max(32),
});
export type Proposal = z.infer<typeof approvalSchema>;
const operation = (p: Scope, id: string) =>
  and(eq(approvals.orgId, p.orgId), eq(approvals.agentId, p.agentId), eq(approvals.operationId, id));
const conflict = () => new ConflictError("This action is no longer available. Prepare a new action.");
async function live(db: Database, p: ExternalAgentPrincipal) {
  if (!p.scopes.includes("write") || !(await principalStillLive(db, p))) throw new ForbiddenError();
}
async function readable(db: Database, p: Scope, id: string, requester: string | null = null) {
  const [m] = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.id, id),
        eq(messages.orgId, p.orgId),
        externalReadable(p.agentId, requester),
        sql`not ${heldMessageSql(sql`${messages}`)}`,
        externalReadsSql(sql`${p.agentId}::uuid`, sql`${messages.channelId}`),
      ),
    )
    .for("update");
  if (!m) throw new NotFoundError();
  return m;
}
export async function approvalRequest(db: Database, p: Scope, id: string, roles?: string[], managed = false) {
  const source = await readable(db, p, id);
  const actor = source.authorUserId;
  if (!actor || source.authorType !== "person" || source.origin !== "app" || source.meta.readOutside === true)
    throw new ForbiddenError();
  const { membership, channel } = await requireChannelAccess(db, actor, p.orgId, source.channelId, { fresh: true });
  const privateChannel = channel.kind === "dm" || (channel.kind === "channel" && channel.visibility === "private");
  const [agent] = await db
    .select()
    .from(agents)
    .where(
      and(
        eq(agents.id, p.agentId),
        eq(agents.orgId, p.orgId),
        eq(agents.external, true),
        isNull(agents.archivedAt),
        isNull(agents.deletedAt),
        isNull(agents.adminHoldAt),
      ),
    );
  if (
    !agent ||
    !can(membership, "post") ||
    !can(membership, "talk_to_agents") ||
    !canTalkTo(agent, actor, speakerOf(membership)) ||
    !(await isChannelMember(db, p.orgId, channel.id, actor)) ||
    (await standingRefusal(db, p.orgId, p.agentId, { fresh: true }))
  )
    throw new ForbiddenError();
  if (managed || roles) {
    const w = schema.externalAgentWakes;
    const [wake] = await db
      .select({ cancelled: w.cancelledAt })
      .from(w)
      .where(and(eq(w.orgId, p.orgId), eq(w.agentId, p.agentId), eq(w.messageId, id)))
      .for("share");
    if (wake?.cancelled) throw new ForbiddenError();
  }
  if (managed && source.editedAt) throw new ForbiddenError();
  if (roles && (!privateChannel || !roles.some((id) => membership.roleIds.includes(id)) || source.editedAt))
    throw new ForbiddenError();
  const root = source.threadId ? await readable(db, p, source.threadId) : source;
  // A managed operation must not run on words that changed under the person: their request (above) and a root a
  // person or an agent wrote. An integration's root mirrors the source system's record and is re-synced by design
  // (ADR 0295), so its edits are not checked: the person approves the operation's exact target and arguments, bound by
  // its digest, never the root's text.
  const mirrored = root.authorType === "app" && root.origin === "integration";
  if ((managed && root.editedAt && !mirrored) || root.threadId || root.channelId !== source.channelId)
    throw new ForbiddenError();
  // An automatic forum assignment or participation in a thread is not a direct request.
  // A revision never renews the invocation behind an existing wake, even in a direct conversation.
  let addressed = channel.kind === "dm" && !source.editedAt;
  if (channel.kind === "channel" && !source.editedAt && source.mentionedAgentIds.includes(p.agentId)) {
    const handles = parseMentionHandles(source.body);
    addressed = handles.includes(agent.handle.toLowerCase());
    const replyId = (source.meta.replyTo as { messageId?: string } | undefined)?.messageId;
    if (!handles.length && agent.wakeOnReply && replyId) {
      const target = await readable(db, p, replyId);
      addressed = target.channelId === channel.id && target.authorType === "agent" && target.authorAgentId === agent.id;
    }
  }
  return {
    access: { actor_id: actor, role_ids: membership.roleIds, channel_id: channel.id, private: privateChannel },
    request: {
      channel_kind: channel.kind === "channel" ? channel.layout : channel.kind,
      linked_case:
        channel.layout === "forum" &&
        (mirrored || !!(root.meta.forum as { externalId?: string } | undefined)?.externalId),
      addressed,
    },
    postId: root.id,
    threadId: source.threadId ?? (channel.kind === "dm" ? null : source.id),
  };
}
export async function getRequestAccess(db: Database, p: ExternalAgentPrincipal, id: string) {
  return db.transaction(async (tx) => {
    const { access, request } = await approvalRequest(tx as Database, p, id);
    const w = schema.externalAgentWakes;
    const [wake] = await tx
      .select({ cancelled: w.cancelledAt })
      .from(w)
      .where(
        and(
          eq(w.orgId, p.orgId),
          eq(w.agentId, p.agentId),
          eq(w.messageId, id),
          eq(w.requesterUserId, access.actor_id),
        ),
      );
    return { ...access, ...request, ...(wake ? { cancelled: !!wake.cancelled } : {}) };
  });
}

// Keep the preview on the message alone so deleting it erases the words.
const digest = (title: string, preview: string) => sha256(JSON.stringify([title, preview]));
export async function prepareApproval(
  db: Database,
  p: ExternalAgentPrincipal,
  sourceMessageId: string,
  channelId: string,
  threadId: string | null,
  input: Proposal,
  managedUntil?: Date,
  approverRoleId?: string,
) {
  await live(db, p);
  const { access, postId, threadId: expected } = await approvalRequest(db, p, sourceMessageId, input.role_ids);
  if (channelId !== access.channel_id || threadId !== expected) throw conflict();
  const { operation_id, title, preview, role_ids } = input;
  if (!managedUntil && (await lockOperation(db, { orgId: p.orgId, agentId: p.agentId, operationId: operation_id })))
    throw conflict();
  const [prior] = await db.select().from(approvals).where(operation(p, operation_id));
  const hash = digest(title, preview);
  if (prior) {
    if (prior.managed || managedUntil) throw conflict();
    if (
      prior.sourceMessageId !== sourceMessageId ||
      prior.channelId !== channelId ||
      prior.postId !== postId ||
      prior.requesterId !== access.actor_id ||
      prior.digest !== hash ||
      prior.roleIds.join() !== role_ids.join()
    )
      throw conflict();
    return { duplicate: prior.messageId, requester: prior.requesterId } as const;
  }
  const expiresAt = managedUntil ?? new Date(Date.now() + 900_000);
  return {
    meta: {
      operation_id,
      title,
      preview,
      requester_id: access.actor_id,
      ...(approverRoleId ? { approver_role_id: approverRoleId } : {}),
      expires_at: expiresAt.toISOString(),
      status: "pending",
    },
    async save(messageId: string) {
      await db.insert(approvals).values({
        orgId: p.orgId,
        agentId: p.agentId,
        channelId,
        postId,
        sourceMessageId,
        messageId,
        requesterId: access.actor_id,
        roleIds: role_ids,
        approverRoleId,
        digest: hash,
        operationId: operation_id,
        managed: !!managedUntil,
        expiresAt,
      });
      if (!managedUntil)
        await enqueue(db, { orgId: p.orgId, kind: EXPIRE_EXTERNAL_APPROVAL, payload: { messageId }, runAt: expiresAt });
    },
  } as const;
}

async function requireReviewer(db: Database, row: Row, userId: string) {
  if (!row.approverRoleId) {
    if (userId !== row.requesterId) throw new NotFoundError();
    return;
  }
  const { mayReview } = await import("../agent-hub/core");
  if (
    !row.managed ||
    row.requesterId === userId ||
    !(await mayReview(db, row, userId, row.channelId, row.approverRoleId))
  )
    throw new ForbiddenError();
}

export async function validateApproval(db: Database, row: Row) {
  const { access, postId, threadId } = await approvalRequest(db, row, row.sourceMessageId, row.roleIds, row.managed);
  const reply = await readable(db, row, row.messageId, row.requesterId);
  const card = reply.meta.approval as Record<string, unknown> | undefined;
  if (
    access.actor_id !== row.requesterId ||
    access.channel_id !== row.channelId ||
    postId !== row.postId ||
    reply.channelId !== row.channelId ||
    reply.threadId !== threadId ||
    reply.authorAgentId !== row.agentId ||
    reply.editedAt ||
    card?.operation_id !== row.operationId ||
    card.requester_id !== row.requesterId ||
    (card.approver_role_id ?? null) !== row.approverRoleId ||
    card.status !== row.status ||
    card.expires_at !== row.expiresAt.toISOString() ||
    typeof card.title !== "string" ||
    typeof card.preview !== "string" ||
    digest(card.title, card.preview) !== row.digest
  )
    throw new ForbiddenError();
  if (row.status === "approved") {
    if (!row.decidedBy) throw new ForbiddenError();
    await requireReviewer(db, row, row.decidedBy);
  }
  return { role_ids: access.role_ids, title: card.title, preview: card.preview };
}

// Every transition holds the operation lock. Check the deadline again after waiting for message locks.
export async function transitionApproval(
  db: Database,
  row: Row,
  status: "expired" | "approved" | "rejected" | "claimed" | "completed" | "failed" | "unknown",
  decisionUserId?: string,
) {
  const [changed] = await db
    .update(approvals)
    .set({
      status,
      ...(status === "expired"
        ? {}
        : status === "claimed"
          ? { claimedAt: new Date() }
          : row.status === "pending"
            ? { decidedBy: decisionUserId, decidedAt: new Date() }
            : { finishedAt: new Date() }),
    })
    .where(
      and(
        operation(row, row.operationId),
        eq(approvals.status, row.status),
        row.status === "claimed"
          ? undefined
          : status === "expired"
            ? sql`${approvals.expiresAt} <= clock_timestamp()`
            : sql`${approvals.expiresAt} > clock_timestamp()`,
      ),
    )
    .returning({ id: approvals.messageId });
  if (!changed) throw conflict();
  const meta =
    row.managed && status !== "approved"
      ? sql`jsonb_set(${messages.meta},'{approval,preview}','""'::jsonb)`
      : messages.meta;
  const [message] = await db
    .update(messages)
    .set({ meta: sql`jsonb_set(${meta},'{approval,status}',to_jsonb(${status}::text))` })
    .where(
      and(
        eq(messages.orgId, row.orgId),
        eq(messages.channelId, row.channelId),
        eq(messages.id, row.messageId),
        eq(messages.authorAgentId, row.agentId),
        isNull(messages.deletedAt),
        sql`${messages.meta}->'approval'->>'operation_id' = ${row.operationId}`,
      ),
    )
    .returning();
  return message ? messageView(message) : null;
}
async function publish(deps: Deps, message: ReturnType<typeof messageView> | null) {
  if (message) await publishMessageCreated(deps.pubsub, message, { activity: false });
}
export async function expireExternalApproval(deps: Deps, orgId: string, messageId: string) {
  const message = await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(approvals)
      .where(and(eq(approvals.orgId, orgId), eq(approvals.messageId, messageId)))
      .for("update");
    if (!row || row.managed || !["pending", "approved"].includes(row.status)) return null;
    return transitionApproval(tx as Database, row, "expired");
  });
  await publish(deps, message);
}
const reviewRevision = (row: Row) =>
  sha256(
    JSON.stringify([
      row.orgId,
      row.agentId,
      row.channelId,
      row.messageId,
      row.requesterId,
      row.approverRoleId,
      row.operationId,
      row.digest,
      row.expiresAt,
    ]),
  );

export async function watchExternalReviews(db: Database, orgId: string, userId: string) {
  const rows = await db
    .select()
    .from(approvals)
    .where(
      and(
        eq(approvals.orgId, orgId),
        eq(approvals.status, "pending"),
        eq(approvals.requesterId, userId),
        isNull(approvals.approverRoleId),
        sql`${approvals.expiresAt} > now()`,
      ),
    )
    .limit(12);
  const items = [];
  for (const row of rows) {
    try {
      await requireChannelAccess(db, userId, orgId, row.channelId);
      const card = await validateApproval(db, row);
      if (card.preview.length > 600) continue;
      items.push({
        orgId,
        agentId: row.agentId,
        channelId: row.channelId,
        id: row.messageId,
        operation: row.operationId,
        tool: row.operationId,
        content: card.preview,
        title: card.title,
        expiresAt: row.expiresAt.toISOString(),
        revision: reviewRevision(row),
      });
    } catch (error) {
      if (!(error instanceof ForbiddenError || error instanceof NotFoundError || error instanceof ConflictError))
        throw error;
    }
  }
  return items;
}

export async function decideExternalApproval(
  deps: Deps,
  input: {
    orgId: string;
    channelId: string;
    messageId: string;
    userId: string;
    operation_id: string;
    decision: "approve" | "reject";
    revision?: string;
  },
) {
  const status = input.decision === "approve" ? "approved" : "rejected";
  const message = await deps.db.transaction(async (tx) => {
    // Lock in the same order as claim. An approval must not race a policy change.
    const [target] = await tx
      .select()
      .from(approvals)
      .where(and(eq(approvals.orgId, input.orgId), eq(approvals.messageId, input.messageId)));
    if (
      !target ||
      target.channelId !== input.channelId ||
      target.operationId !== input.operation_id ||
      (!target.approverRoleId && target.requesterId !== input.userId)
    )
      throw new NotFoundError();
    if (target.managed) {
      const installs = schema.agentHubInstallations;
      await tx
        .select({ id: installs.agentId })
        .from(installs)
        .where(and(eq(installs.orgId, target.orgId), eq(installs.agentId, target.agentId)))
        .for("share");
    }
    const op = target.managed ? await lockOperation(tx as Database, target) : null;
    const [row] = await tx
      .select()
      .from(approvals)
      .where(
        and(
          eq(approvals.orgId, input.orgId),
          eq(approvals.channelId, input.channelId),
          eq(approvals.messageId, input.messageId),
          eq(approvals.operationId, input.operation_id),
        ),
      )
      .for("update");
    if (!row) throw new NotFoundError();
    if (input.revision !== undefined && (row.approverRoleId || reviewRevision(row) !== input.revision))
      throw conflict();
    await requireReviewer(tx as Database, row, input.userId);
    if (row.status !== "pending") throw conflict();
    await validateApproval(tx as Database, row);
    if (row.managed) {
      if (
        op?.state !== "pending_approval" ||
        op.requesterId !== row.requesterId ||
        op.messageId !== row.sourceMessageId
      )
        throw conflict();
      if (status === "approved") {
        const { revalidateDecision } = await import("../agent-hub/operations");
        await revalidateDecision(tx as Database, op, row.approverRoleId);
      }
      await changeOperation(tx as Database, op, status === "approved" ? "ready" : "cancelled", undefined, input.userId);
    }
    return transitionApproval(tx as Database, row, status, input.userId);
  });
  await publish(deps, message);
  return { status };
}
export async function claimApproval(deps: Deps, p: ExternalAgentPrincipal) {
  const claimed = await deps.db.transaction(async (tx) => {
    const db = tx as Database;
    await live(db, p);
    const candidates = await db
      .select()
      .from(approvals)
      .where(
        and(
          eq(approvals.orgId, p.orgId),
          eq(approvals.agentId, p.agentId),
          eq(approvals.status, "approved"),
          eq(approvals.managed, false),
          sql`${approvals.expiresAt}>clock_timestamp()`,
        ),
      )
      .orderBy(approvals.decidedAt)
      .for("update", { skipLocked: true });
    for (const row of candidates) {
      if (row.decidedBy !== row.requesterId) continue;
      try {
        const content = await validateApproval(db, row);
        const message = await transitionApproval(db, row, "claimed");
        return {
          message,
          approval: {
            operation_id: row.operationId,
            requester_id: row.requesterId,
            approver_id: row.decidedBy,
            channel_id: row.channelId,
            post_id: row.postId,
            message_id: row.messageId,
            source_message_id: row.sourceMessageId,
            ...content,
          },
        };
      } catch (error) {
        if (!(error instanceof ForbiddenError || error instanceof NotFoundError || error instanceof ConflictError))
          throw error;
      }
    }
    return null;
  });
  if (claimed) await publish(deps, claimed.message);
  return { approval: claimed?.approval ?? null };
}
export async function finishApproval(
  deps: Deps,
  p: ExternalAgentPrincipal,
  id: string,
  status: "completed" | "failed" | "unknown",
) {
  const message = await deps.db.transaction(async (tx) => {
    await live(tx as Database, p);
    const [row] = await tx.select().from(approvals).where(operation(p, id)).for("update");
    if (!row) throw new NotFoundError();
    if (row.managed) throw new NotFoundError();
    if (row.status === status) return null;
    if (row.status !== "claimed") throw conflict();
    return transitionApproval(tx as Database, row, status);
  });
  await publish(deps, message);
  return { status };
}
