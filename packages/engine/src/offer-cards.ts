import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, lte, schema, sql } from "@agenteschat/db";
import { consultationOrigin } from "./consultations";
import { publishMessageCreated } from "./events";
import { heldKey, heldOf, OFFER_CARD_JOB } from "./held-offers";
import { isCardAfterReply, MEDIA_AFTER_KEY } from "./media";
import { getMessage, insertMessage, type Message, messageView, type NewMessage, type PostedMessage } from "./messages";
import { notifyCardWaits } from "./notification-producers";
import { enqueue, type OutboxJob } from "./outbox";
import { replyThreadOf } from "./runs";
import type { ToolContext } from "./tools/types";

const { agentRuns, outbox } = schema;

/**
 * Cards that only offer a step (a screen to open, an app to connect, a change to apply): the run doesn't wait on them,
 * it goes on and writes the reply that speaks of them. So the card is held, and stands right under that reply: posted
 * with it, in its transaction, as a silent part of it (`meta.mediaAfter`). Held in the outbox, so none is lost: a run
 * that ends or waits with no reply gives its cards then (`wakeOffers`), and one still at work after `OFFER_HOLD_MS`
 * gives them by themselves. A posted card never moves. One a run waits on (an approval, a question, a secret) is never
 * held: `postPauseCards`.
 */

/** What follows a card once it is there: its row in the inbox, the older cards it replaces, its outside chat. */
export const OFFER_CARD_FOLLOW_JOB = "offer_card.follow";

/**
 * How long a run at work keeps a card. The reply mostly lands seconds after the card's call; past a minute the person
 * would be waiting on a step they could already take.
 */
export const OFFER_HOLD_MS = 60_000;
/** The outside chat's delivery of the reply is written first, then the card's. */
const FOLLOW_MS = 2000;

type Place = { channelId: string; threadId: string | null };

/** What follows a posted card. JSON: a held card keeps it in its job. */
interface Follow {
  /** It waits in someone's inbox too (`notifyCardWaits`), under `change_request:<what>:<message id>`. */
  waits?: Omit<
    Parameters<typeof notifyCardWaits>[1],
    "orgId" | "messageId" | "channelId" | "threadId" | "agentId" | "groupKey"
  > & {
    what: "card" | "agent" | "action";
  };
  /** The right hand may decide it for this person (`queueRightHandLook`). */
  lookFor?: string | null;
  /** The event proposal it shows (`calendar_proposals.message_id`). */
  calendarProposalId?: string;
}

interface Held {
  runId: string;
  /** Where the run that offers it replies; else where the person asked the agent that asked this one. */
  own: boolean;
  at: Place;
  author: { agentId: string; runId: string; hop: number };
  body: string;
  meta: Record<string, unknown>;
  follow: Follow;
}

type OfferContext = Pick<
  ToolContext,
  "orgId" | "agentId" | "runId" | "channelId" | "threadRootId" | "triggerMessageId" | "replyInThread"
> & { db: Database };

const UNDER_REPLY =
  "The card goes right under your next message (by itself if you are still at work a minute from now): it is the card below it.";

/** The run whose reply the card stands under, at work now; null when no such reply is coming. */
async function holderOf(ctx: OfferContext, at: Place): Promise<{ runId: string; own: boolean } | null> {
  if (!ctx.runId) return null;
  const own =
    at.channelId === ctx.channelId &&
    at.threadId === replyThreadOf({ ...ctx, replyInThread: ctx.replyInThread === true });
  const runId = own ? ctx.runId : (await consultationOrigin(ctx.db, ctx.orgId, ctx.runId))?.runId;
  if (!runId) return null;
  const [run] = await ctx.db.select({ status: agentRuns.status }).from(agentRuns).where(eq(agentRuns.id, runId));
  // An agent that asked another waits for the answer, then replies.
  const replies = run?.status === "running" || (!own && run?.status === "waiting_input");
  return replies ? { runId, own } : null;
}

/**
 * Posts a card that offers a step (`cardPlace` says where), under the reply of the run at work (held till then), or at
 * once when no reply is coming. `where`: what the agent hears of its place, so its words about it are true.
 */
export async function postOffer(
  deps: { pubsub?: PubSub },
  ctx: OfferContext,
  at: Place,
  card: { body: string; meta: Record<string, unknown> } & Follow,
): Promise<{ messageId: string | null; where: string }> {
  const { body, meta, ...follow } = card;
  const [run] = await ctx.db.select({ hop: agentRuns.hop }).from(agentRuns).where(eq(agentRuns.id, ctx.runId));
  const author = { agentId: ctx.agentId, runId: ctx.runId, hop: run?.hop ?? 0 };
  // The record of what an outside chat's turn made at once is no offer.
  const holder = meta.doneOnSurface === true ? null : await holderOf(ctx, at);
  if (holder) {
    const held: Held = {
      ...holder,
      at: { channelId: at.channelId, threadId: at.threadId },
      author,
      body,
      meta,
      follow,
    };
    await enqueue(ctx.db, {
      orgId: ctx.orgId,
      kind: OFFER_CARD_JOB,
      payload: { ...held },
      dedupeKey: `${heldKey(holder.runId)}${Bun.randomUUIDv7()}`,
      runAt: new Date(Date.now() + OFFER_HOLD_MS),
      maxAttempts: 4,
    });
    return { messageId: null, where: holder.own ? UNDER_REPLY : "It goes under the answer they get where they asked." };
  }
  const message = await ctx.db.transaction(async (tx) => {
    const posted = await insertMessage(tx, {
      orgId: ctx.orgId,
      ...at,
      author: { type: "agent", ...author },
      body,
      meta,
    });
    await showProposal(tx, follow, posted);
    return posted;
  });
  if (deps.pubsub) await publishMessageCreated(deps.pubsub, messageView(message));
  await followOffer({ db: ctx.db, pubsub: deps.pubsub }, message, follow);
  return { messageId: message.id, where: "" };
}

/**
 * Posts a run's held cards in the caller's transaction, in the order it offered them, and returns them to announce
 * after the commit (`PostedMessage.after`). Under `reply`: right after it, where it went, saying nothing new to anyone
 * (the reply does). With no `reply`, each is news of its own. `dueBy`: only the ones whose time came.
 */
export async function releaseOffers(
  tx: Executor,
  runId: string,
  reply: Pick<Message, "id" | "channelId" | "threadId" | "createdAt"> | null,
  dueBy?: Date,
): Promise<Message[]> {
  const rows = await tx
    .delete(outbox)
    .where(
      and(
        heldOf(runId),
        // A card for another conversation than this reply's isn't under it: its own time brings it.
        reply
          ? sql`(${outbox.payload}->>'own' = 'true' or ${outbox.payload}->'at'->>'channelId' = ${reply.channelId})`
          : undefined,
        dueBy ? lte(outbox.nextAttemptAt, dueBy) : undefined,
      ),
    )
    .returning({ orgId: outbox.orgId, key: outbox.dedupeKey, payload: outbox.payload });
  rows.sort((a, b) => ((a.key ?? "") < (b.key ?? "") ? -1 : 1));
  const posted: Message[] = [];
  const follows: { messageId: string; follow: Follow }[] = [];
  let last = reply;
  for (const row of rows) {
    const { at, author, body, meta, follow } = row.payload as unknown as Held;
    const message = await insertMessage(tx, {
      orgId: row.orgId as string,
      ...(reply ? { channelId: reply.channelId, threadId: reply.threadId } : at),
      author: { type: "agent", ...author },
      body,
      meta: reply ? { ...meta, [MEDIA_AFTER_KEY]: reply.id } : meta,
      // Apart by a millisecond each: equal times leave the order, and a page's cut, to chance.
      ...(last ? { createdAt: new Date(last.createdAt.getTime() + 1) } : {}),
    });
    await showProposal(tx, follow, message);
    follows.push({ messageId: message.id, follow });
    posted.push(message);
    last = message;
  }
  // One job for them all, in order: a card is put away by the newer one that replaces it, never the other way.
  if (follows.length > 0)
    await enqueue(tx, {
      orgId: posted[0]?.orgId as string,
      kind: OFFER_CARD_FOLLOW_JOB,
      payload: { cards: follows },
      runAt: new Date(Date.now() + FOLLOW_MS),
      maxAttempts: 4,
    });
  return posted;
}

/** An agent's reply, written with the cards its run held right under it. */
export async function insertReplyWithOffers(tx: Executor, input: NewMessage): Promise<PostedMessage> {
  const reply = await insertMessage(tx, input);
  const after = reply.agentRunId ? await releaseOffers(tx, reply.agentRunId, reply) : [];
  return after.length > 0 ? { ...reply, after } : reply;
}

/** Job `OFFER_CARD_JOB`: a held card's time came with no reply. Posted once: the job's row leaves with the message. */
export async function postDueOffers(
  deps: { db: Database; pubsub?: PubSub },
  job: Pick<OutboxJob, "payload" | "nextAttemptAt">,
) {
  // Read cut to milliseconds, and the row keeps microseconds.
  const due = new Date(job.nextAttemptAt.getTime() + 1);
  const { runId } = job.payload as unknown as Held;
  const posted = await deps.db.transaction((tx) => releaseOffers(tx, runId, null, due));
  if (deps.pubsub) for (const m of posted) await publishMessageCreated(deps.pubsub, messageView(m));
}

/** Job `OFFER_CARD_FOLLOW_JOB`. */
export async function followPostedOffer(
  deps: { db: Database; pubsub?: PubSub },
  job: Pick<OutboxJob, "orgId" | "payload">,
) {
  for (const { messageId, follow } of (job.payload as { cards: { messageId: string; follow: Follow }[] }).cards) {
    const message = await getMessage(deps.db, job.orgId as string, messageId);
    if (message && !message.deletedAt) await followOffer(deps, message, follow);
  }
}

async function followOffer(deps: { db: Database; pubsub?: PubSub }, message: Message, follow: Follow) {
  // Loaded on first use: these modules post their cards through this one.
  const [{ agentProposalOf, supersedeOlderProposals }, { supersedeOlderTeams, teamProposalOf }] = await Promise.all([
    import("./agent-proposals"),
    import("./team-proposals"),
  ]);
  const agent = agentProposalOf(message.meta);
  if (agent) await supersedeOlderProposals(deps, message, agent.params.draft.handle);
  if (teamProposalOf(message.meta)) await supersedeOlderTeams(deps, message);
  // Answered already, it waits on nobody.
  const { state } = (message.meta.actionCard ?? {}) as { state?: string };
  const open = state === undefined || state === "pending";
  if (open && follow.waits && message.authorAgentId) {
    const { what, ...waits } = follow.waits;
    await notifyCardWaits(deps, {
      ...waits,
      orgId: message.orgId,
      messageId: message.id,
      channelId: message.channelId,
      threadId: message.threadId,
      agentId: message.authorAgentId,
      groupKey: `change_request:${what}:${message.id}`,
    }).catch(() => {});
  }
  if (open && follow.lookFor) {
    const { queueRightHandLook } = await import("./right-hand-approvals");
    await queueRightHandLook(deps.db, message.orgId, message.id, follow.lookFor);
  }
  // Silent in the app, it still goes out where the reply did.
  if (isCardAfterReply(message.meta)) {
    const { queueSurfaceDelivery } = await import("./surfaces/deliveries");
    await queueSurfaceDelivery(deps.db, message.orgId, message.id);
  }
}

async function showProposal(tx: Executor, { calendarProposalId }: Follow, message: Message) {
  if (!calendarProposalId) return;
  const { showProposalOn } = await import("./calendar");
  await showProposalOn(tx, calendarProposalId, message);
}
