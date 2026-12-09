import { type BlobStoreResolver, chatActivityTopic, type PubSub } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, inArray, isNull, or, schema, sql } from "@agenteschat/db";
import { ARTIFACT_TRASH_DAYS, purgeMessageArtifacts } from "./artifacts";
import { recordAudit } from "./audit";
import { UUID } from "./authority";
import { stopRun } from "./cancel";
import { managesChannel, requireChannelAccess } from "./channels";
import { ConflictError, ForbiddenError, NotFoundError } from "./errors";
import { publishChannelEvent, publishListChanged, publishUserEvent } from "./events";
import { readableBody, voiceOf } from "./message-preview";
import { fileIdsOf, getMessage, type Message, messageView } from "./messages";
import { can } from "./organizations";
import { enqueue, enqueueBatch } from "./outbox";
import { ACTIVE_RUN_STATUSES } from "./run-inbox";
import { autoThreadTitle } from "./threads";
import { dropMessageVoice } from "./voice";

const { messages, artifacts, artifactVersions, contextItems, contextProposals, searchDocuments, threads } = schema;

export const MESSAGE_CLEANUP_JOB = "message.cleanup";

/**
 * Files created here by the sender and only attached to this message. A file with another live attachment, a
 * separate sharing audience, a folder or newer versions belongs to the Drive as well and keeps its own lifecycle.
 */
async function removeAttachments(tx: Executor, m: Message, now: Date): Promise<string[]> {
  const ids = fileIdsOf(m.meta).filter((id) => UUID.test(id));
  if (!ids.length) return [];
  const owned =
    m.authorType === "person" && m.authorUserId
      ? and(eq(artifacts.createdByType, "person"), eq(artifacts.createdById, m.authorUserId))
      : m.authorType === "agent" && m.authorAgentId && m.agentRunId
        ? and(
            eq(artifacts.createdByType, "agent"),
            eq(artifacts.createdById, m.authorAgentId),
            sql`exists (select 1 from ${artifactVersions} v where v.org_id = ${artifacts.orgId}
              and v.artifact_id = ${artifacts.id} and v.version = 1 and v.run_id = ${m.agentRunId}::uuid)`,
          )
        : null;
  if (!owned) return [];
  const gone = await tx
    .update(artifacts)
    .set({
      deletedAt: new Date(now.getTime() - ARTIFACT_TRASH_DAYS * 86_400_000 - 1000),
      title: "",
      excerpt: "",
    })
    .where(
      and(
        eq(artifacts.orgId, m.orgId),
        eq(artifacts.channelId, m.channelId),
        inArray(artifacts.id, ids),
        owned,
        eq(artifacts.share, "conversation"),
        isNull(artifacts.folderId),
        isNull(artifacts.conversationChannelId),
        isNull(artifacts.deletedAt),
        eq(artifacts.currentVersion, 1),
        or(eq(artifacts.kind, "file"), eq(artifacts.inDrive, false)),
        sql`not exists (select 1 from ${messages} other
          where other.org_id = ${m.orgId}::uuid and other.id <> ${m.id}::uuid and other.deleted_at is null
          and other.meta->'artifacts' @> jsonb_build_array(jsonb_build_object('id', ${artifacts.id}::text)))`,
      ),
    )
    .returning({ id: artifacts.id });
  return gone.map((row) => row.id);
}

/** Deletes one message for everyone who can read the conversation, with no age limit. */
export async function deleteMessage(deps: { db: Database; pubsub: PubSub }, userId: string, orgId: string, id: string) {
  const { db, pubsub } = deps;
  const found = await getMessage(db, orgId, id);
  if (!found) throw new NotFoundError("Message not found");
  const { channel, membership } = await requireChannelAccess(db, userId, orgId, found.channelId);
  if (
    found.authorUserId !== userId &&
    !can(membership, "administrator") &&
    !(channel.kind === "channel" && (await managesChannel(db, membership, userId, channel))) &&
    !(channel.kind === "dm" && found.authorType === "agent")
  ) {
    throw new ForbiddenError();
  }

  const now = new Date();
  const result = await db.transaction(async (tx) => {
    const attachments = fileIdsOf(found.meta).filter((file) => UUID.test(file));
    if (attachments.length) {
      await tx
        .select({ id: artifacts.id })
        .from(artifacts)
        .where(and(eq(artifacts.orgId, orgId), inArray(artifacts.id, attachments)))
        .orderBy(artifacts.id)
        .for("update");
    }
    const rootId = found.threadId ?? id;
    if (found.threadId) {
      // Thread assessment locks its sources in this order before writing an inferred title.
      await tx
        .select({ id: messages.id })
        .from(messages)
        .where(and(eq(messages.orgId, orgId), inArray(messages.id, [id, rootId])))
        .orderBy(messages.id)
        .for("update");
    }
    const [deleted] = await tx
      .update(messages)
      .set({ deletedAt: now, body: "", meta: { messageDeleted: true }, mentionedUserIds: [], mentionedAgentIds: [] })
      .where(and(eq(messages.orgId, orgId), eq(messages.id, id), isNull(messages.deletedAt)))
      .returning();
    if (!deleted) {
      const current = await getMessage(tx, orgId, id);
      if (!current) throw new NotFoundError("Message not found");
      return { message: messageView(current), files: [], users: [], rangeRoots: [] };
    }

    const files = await removeAttachments(tx, found, now);
    const voiceId = voiceOf(found.meta)?.clipId;
    const clipId = voiceId && UUID.test(voiceId) ? voiceId : undefined;
    if (clipId) {
      await tx
        .update(schema.voiceClips)
        .set({ text: null, status: "dropped", peaks: [] })
        .where(and(eq(schema.voiceClips.orgId, orgId), eq(schema.voiceClips.id, clipId)));
    }

    // Remove stored excerpts in quotes. The reply's own words and the rest of its sources still belong to its author.
    await tx.execute(sql`update ${messages} set meta =
      (case when meta->'replyTo'->>'messageId' = ${id} then meta - 'replyTo' else meta end)
      || case when jsonb_typeof(meta->'quotes') = 'array' then jsonb_build_object('quotes', coalesce(
        (select jsonb_agg(q.value order by q.ordinality) from jsonb_array_elements(meta->'quotes') with ordinality q
          where q.value->'source'->>'messageId' is distinct from ${id}), '[]'::jsonb)) else '{}'::jsonb end
      where org_id = ${orgId}::uuid and channel_id = ${found.channelId}::uuid and
        (meta->'replyTo'->>'messageId' = ${id} or meta->'quotes' @> jsonb_build_array(
          jsonb_build_object('source', jsonb_build_object('messageId', ${id}::text))))`);

    const items = await tx
      .delete(contextItems)
      .where(
        and(
          eq(contextItems.orgId, orgId),
          or(
            sql`${id}::uuid = any(${contextItems.sourceIds})`,
            sql`${contextItems.evidence} @> jsonb_build_array(jsonb_build_object('ref', ${id}::text))`,
            and(
              eq(contextItems.kind, "thread_summary"),
              eq(contextItems.scopeType, "thread"),
              eq(contextItems.scopeId, found.threadId ?? id),
            ),
            and(
              eq(contextItems.kind, "period_summary"),
              sql`${found.channelId}::uuid = any(${contextItems.channelIds})`,
            ),
          ),
        ),
      )
      .returning({ id: contextItems.id });
    const itemIds = items.map((item) => item.id);
    if (itemIds.length) {
      await tx
        .update(contextProposals)
        .set({ status: "stale", proposedText: "", diff: "", rationale: "" })
        .where(
          and(
            eq(contextProposals.orgId, orgId),
            eq(contextProposals.status, "pending"),
            sql`${contextProposals.itemIds} && ${`{${itemIds.join(",")}}`}::uuid[]`,
          ),
        );
    }
    // An inferred title can repeat any line of its thread. A name explicitly chosen by a person is a separate edit.
    const [thread] = await tx
      .update(threads)
      .set({
        title: sql`case when ${threads.titleAuto} then null else ${threads.title} end`,
        resolvedSuggestedAt: null,
      })
      .where(and(eq(threads.orgId, orgId), eq(threads.rootMessageId, rootId)))
      .returning({ titleAuto: threads.titleAuto });
    if (found.threadId && thread?.titleAuto) {
      await tx
        .update(messages)
        .set({ meta: sql`${messages.meta} #- '{threadStart,title}'` })
        .where(and(eq(messages.orgId, orgId), eq(messages.id, rootId), sql`${messages.meta} ? 'threadStart'`));
    }

    // A range thread's marker can also have copied its first source into its own message body.
    // Older markers have no provenance field, so recognize the exact generated excerpt at the range boundary.
    const rangeRoots = await tx
      .update(messages)
      .set({
        body: "",
        meta: sql`case when ${threads.titleAuto}
          then ${messages.meta} #- '{threadStart,title}' else ${messages.meta} end`,
      })
      .from(threads)
      .where(
        and(
          eq(threads.orgId, orgId),
          eq(messages.orgId, orgId),
          eq(messages.id, threads.rootMessageId),
          isNull(messages.deletedAt),
          or(
            sql`${messages.meta}->'threadStart'->>'autoTitleSourceId' = ${id}`,
            and(
              eq(threads.titleAuto, true),
              eq(threads.contextFirstMessageId, id),
              sql`${messages.meta} ? 'threadStart' and not (${messages.meta}->'threadStart' ? 'autoTitleSourceId')`,
              eq(messages.body, autoThreadTitle(readableBody(found.body, found.meta))),
            ),
          ),
        ),
      )
      .returning({ id: messages.id, channelId: messages.channelId });
    if (rangeRoots.length) {
      await tx
        .update(threads)
        .set({ title: null, resolvedSuggestedAt: null })
        .where(
          and(
            eq(threads.orgId, orgId),
            eq(threads.titleAuto, true),
            inArray(
              threads.rootMessageId,
              rangeRoots.map((root) => root.id),
            ),
          ),
        );
    }

    await tx
      .delete(schema.messagePins)
      .where(and(eq(schema.messagePins.orgId, orgId), eq(schema.messagePins.messageId, id)));
    await tx
      .delete(schema.messageReactions)
      .where(and(eq(schema.messageReactions.orgId, orgId), eq(schema.messageReactions.messageId, id)));
    const users = await tx
      .delete(schema.notifications)
      .where(
        and(
          eq(schema.notifications.orgId, orgId),
          or(
            sql`${schema.notifications.source}->>'messageId' = ${id}`,
            sql`${schema.notifications.latest}->>'messageId' = ${id}`,
          ),
        ),
      )
      .returning({ id: schema.notifications.id, userId: schema.notifications.userId });

    const refs = [
      { kind: "message", sourceId: id },
      ...rangeRoots.map((root) => ({ kind: "message", sourceId: root.id })),
      ...files.map((sourceId) => ({ kind: "file", sourceId })),
      ...itemIds.map((sourceId) => ({ kind: "context_item", sourceId })),
    ];
    await tx.delete(searchDocuments).where(
      and(
        eq(searchDocuments.orgId, orgId),
        inArray(
          searchDocuments.sourceId,
          refs.map((ref) => ref.sourceId),
        ),
      ),
    );
    await enqueueBatch(
      tx,
      refs.map((payload) => ({ kind: "search.index", orgId, payload })),
    );
    await enqueue(tx, {
      kind: MESSAGE_CLEANUP_JOB,
      orgId,
      payload: { id, files, ...(clipId ? { clipId } : {}) },
      maxAttempts: 240,
    });
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: userId },
      action: "message.deleted",
      target: { type: "message", id },
      channelId: found.channelId,
      details: { files: files.length },
    });
    return { message: messageView(deleted), files, users, rangeRoots };
  });

  await publishChannelEvent(pubsub, { type: "message.deleted", channelId: found.channelId, message: result.message });
  for (const root of result.rangeRoots) {
    await publishChannelEvent(pubsub, {
      type: "thread.updated",
      channelId: root.channelId,
      threadId: root.id,
      change: "context",
    });
  }
  // The app may still hold this conversation's last line even without an open channel subscription.
  await pubsub
    .publish(chatActivityTopic, {
      type: "channel.message_deleted",
      channelId: found.channelId,
      threadId: found.threadId,
      deletedMessage: result.message,
    })
    .catch(() => undefined);
  for (const artifactId of result.files) {
    await publishChannelEvent(pubsub, { type: "artifact.deleted", channelId: found.channelId, artifactId });
  }
  if (result.files.length) await publishListChanged(pubsub, orgId, "artifacts");
  // Each person's inbox is private, even to the other readers of the conversation.
  for (const user of result.users)
    await publishUserEvent(pubsub, orgId, user.userId, { type: "notification.removed", id: user.id });
  await publishListChanged(pubsub, orgId, "memory");
  return result.message;
}

/** External blob deletion retries from the outbox. Database read paths are closed before the worker runs. */
export async function cleanDeletedMessage(
  deps: { db: Database; pubsub?: PubSub; blobs?: BlobStoreResolver },
  orgId: string,
  input: { id: string; files: string[]; clipId?: string },
) {
  const m = await getMessage(deps.db, orgId, input.id);
  if (!m?.deletedAt) return;
  const { agentRuns } = schema;
  const runs = await deps.db
    .select()
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.orgId, orgId),
        eq(agentRuns.triggerMessageId, input.id),
        inArray(agentRuns.status, [...ACTIVE_RUN_STATUSES]),
      ),
    );
  for (const run of runs) {
    await stopRun(deps, orgId, run, null, { type: "system", reason: "message_deleted" }).catch((error: unknown) => {
      if (!(error instanceof ConflictError) || error.code !== "run_finished") throw error;
    });
  }
  if (!input.files.length && !input.clipId) return;
  if (!deps.blobs) throw new Error("Message storage cleanup is unavailable");
  const storage = { db: deps.db, blobs: deps.blobs };
  await purgeMessageArtifacts(storage, orgId, input.files);
  if (input.clipId) await dropMessageVoice(storage, orgId, input.clipId);
}
