import { and, type Executor, eq, gt, isNull, or, schema, sql } from "@agenteschat/db";
import { asksPerson } from "./app-answers";
import { runAuthorityById } from "./authority";
import { endsAsking } from "./brakes";
import type { requireChannelAccess } from "./channels";
import { deliverNotice } from "./delivery";
import { firstNames } from "./device-resolve";
import { eligibleChannelAgents } from "./dispatch";
import { personAgentDmKey, requireDmWriter } from "./dms";
import { ForbiddenError } from "./errors";
import { cutTextEnd } from "./format";
import { MEDIA_AFTER_KEY } from "./media";
import { PLACE_KEPT_MS } from "./message-place";
import type { Message } from "./messages";
import { isAgentsTalk } from "./notices";
import { can } from "./organizations";
import { carriesOutside } from "./outside";
import { closedRefusal } from "./standing";
import { promptName } from "./surfaces/outside-posts";
import { quotedUntrusted } from "./untrusted";

const { messages } = schema;

type Access = Pick<Awaited<ReturnType<typeof requireChannelAccess>>, "channel" | "membership">;

/** How much of the question the notice quotes: its end, where the question is. */
const QUOTE_CHARS = 300;

/** A 👍 in any skin tone: an outside chat sends the person's own. */
export const isThumbsUp = (reaction: string) =>
  reaction === "+1" || reaction.replace(/\p{Emoji_Modifier}|\uFE0F/gu, "") === "👍";

/**
 * A person's 👍 on an agent's question is their yes (ADR 0131): the agent goes on, for that person, as if they had
 * written it. Only for the one the question was put to, while it is still open, and once per question, whoever
 * reacts again: the mark (`meta.goAheadBy`) is written in the transaction that starts the work. Never for a card
 * (`asksPerson`): an approval, a secret or a choice is answered on the card alone. Null when it is no yes. Publish
 * with `publishDelivery` after the commit.
 */
export async function goAheadOn(
  tx: Executor,
  message: Message,
  userId: string,
  { channel, membership }: Access,
): Promise<Awaited<ReturnType<typeof deliverNotice>> | null> {
  const { orgId, channelId, threadId, authorAgentId: agentId, meta } = message;
  if (message.authorType !== "agent" || !agentId || meta.notice || isAgentsTalk(meta) || asksPerson(meta)) return null;
  if (!endsAsking(message.body)) return null;
  if (closedRefusal(membership.standing) || !can(membership, "post")) return null;
  if (!(await wasAsked(tx, message, agentId, userId, channel))) return null;
  if (await dmRefused(tx, orgId, { channel, membership })) return null;
  if ((await eligibleChannelAgents(tx, orgId, channelId, [agentId], { requesterUserId: userId })).length === 0)
    return null;
  if (await answeredSince(tx, message, agentId, userId)) return null;
  const [marked] = await tx
    .update(messages)
    .set({ meta: sql`${messages.meta} || ${JSON.stringify({ goAheadBy: userId })}::jsonb` })
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.id, message.id),
        isNull(messages.deletedAt),
        sql`not (${messages.meta} ? 'goAheadBy')`,
      ),
    )
    .returning({ id: messages.id });
  if (!marked) return null;
  const name = promptName((await firstNames(tx, [userId])).get(userId) ?? "") || "The person";
  return deliverNotice(tx, {
    orgId,
    agentId,
    channelId,
    threadId,
    hop: 0,
    stretchId: null,
    notice: {
      kind: "thumbs_up",
      from: name,
      text: `${name} reacted 👍 to your message ${quotedUntrusted(cutTextEnd(message.body.trim(), QUOTE_CHARS), QUOTE_CHARS)}: that is their yes to what you asked there.`,
      refs: { personId: userId, messageId: message.id },
    },
    trigger: channel.kind === "dm" ? "dm" : "mention",
    readOutside: carriesOutside(meta),
    ...(message.agentRunId ? { forRunId: message.agentRunId } : {}),
    // Beside the question: a thread under the notice would hang from a line nobody sees.
    after: { threadRootId: threadId ?? message.id, replyInThread: false },
  });
}

/**
 * Whether the question was put to this person: the person of the agent's DM; elsewhere the people it names, or, when
 * it names nobody, whoever the agent was answering. One that names only agents is theirs to answer.
 */
async function wasAsked(tx: Executor, message: Message, agentId: string, userId: string, channel: Access["channel"]) {
  if (channel.kind === "dm" && channel.dmKey === personAgentDmKey(userId, agentId)) return true;
  if (message.mentionedUserIds.length > 0) return message.mentionedUserIds.includes(userId);
  if (message.mentionedAgentIds.length > 0) return false;
  if (typeof message.meta.forUserId === "string") return message.meta.forUserId === userId;
  if (!message.agentRunId) return false;
  return (await runAuthorityById(tx, message.orgId, message.agentRunId)).personId === userId;
}

const dmRefused = (tx: Executor, orgId: string, { channel, membership }: Access) =>
  requireDmWriter(tx, orgId, membership, channel).then(
    () => false,
    (error) => {
      if (error instanceof ForbiddenError) return true;
      throw error;
    },
  );

/** Whether that person or the agent posted there since (by id, the order of posting): the talk went on without the 👍. */
async function answeredSince(tx: Executor, message: Message, agentId: string, userId: string) {
  const [later] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, message.orgId),
        eq(messages.channelId, message.channelId),
        // The thread under a question of the main timeline is about it too.
        message.threadId
          ? eq(messages.threadId, message.threadId)
          : or(isNull(messages.threadId), eq(messages.threadId, message.id)),
        gt(messages.createdAt, new Date(message.createdAt.getTime() - PLACE_KEPT_MS)),
        gt(messages.id, message.id),
        or(eq(messages.authorUserId, userId), eq(messages.authorAgentId, agentId)),
        isNull(messages.deletedAt),
        sql`not (${messages.meta} ? 'notice')`,
        // Its own sticker or GIF after the question is part of it (`isMediaAfterReply`).
        sql`${messages.meta}->>${MEDIA_AFTER_KEY}::text is null`,
      ),
    )
    .limit(1);
  return Boolean(later);
}
