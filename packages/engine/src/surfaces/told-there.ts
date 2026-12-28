import { and, type Database, desc, type Executor, eq, isNotNull, isNull, schema, sql } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import { waitsOnPerson } from "../app-answers";
import { rootMessageId } from "../authority";
import { requireChannelAccess } from "../channels";
import { zoneOf } from "../context";
import { zonedParts } from "../cron";
import { isMediaAfterReply } from "../media";
import { inMillisecondOf, readMarkFor } from "../message-place";
import { quietForPeople } from "../notification-producers";
import { enqueue } from "../outbox";
import { runReadOutsideById } from "../outside";
import { personLocale, triggerPerson } from "../requester";
import { isRightHand, isRightHandId } from "../right-hand";
import type { ToolContext, ToolDefinition, ToolOutput } from "../tools/types";
import { surfaceOfMessage, surfaceOn } from "./config";
import { activeLinkOf } from "./links";
import { inQuietHours, type NudgeSettings, nudgeOf } from "./nudge";
import { promptName } from "./outside-posts";
import { outsideChatOf, queueSurfaceRelay, RELAY_PER_PAIR_DAY } from "./relay";

/**
 * Told on one's own outside chat (ADR 0187 §17): what a person asked, in their own words, to hear of there also goes to
 * their own linked chat when it is told. The wish is kept with what tells it: on a routine's or a
 * reminder's `target`, or on the message that asked (`meta`) for what comes back to that request (a follow-up, work
 * handed to an agent). It names the link it was made for, so it ends with that link, and with what carries it.
 */

const { agentRuns, agents, channelReads, channels, messages, organizationMembers, routineRuns, routines } = schema;
const { surfaceDeliveries } = schema;

export interface ToldThere {
  /** Whose chat: who asked, and nobody else's. */
  userId: string;
  linkId: string;
  /** Turned off, kept so turning it back on (Undo) restores what the person asked for and nothing more. */
  off?: true;
}

const KEY = "toldThere";
export const TOLD_THERE_JOB = "surface.told_there";

/** The wish kept in a routine's `target` or a message's `meta`, turned off or not; null without a well-formed one. */
export function toldThereIn(holder: unknown): ToldThere | null {
  const w = (holder as Record<string, unknown> | null | undefined)?.[KEY] as Partial<ToldThere> | undefined;
  if (typeof w?.userId !== "string" || typeof w.linkId !== "string") return null;
  return { userId: w.userId, linkId: w.linkId, ...(w.off === true ? { off: true as const } : {}) };
}

/** `target` with this wish alone: whatever wish it came with, from a client or a copy, is dropped. */
export function withToldThere(target: object, wish: ToldThere | null): Record<string, unknown> {
  const { [KEY]: _dropped, ...rest } = target as Record<string, unknown>;
  return wish ? { ...rest, [KEY]: wish } : rest;
}

const LINK_WAY =
  "show them the one way to link it with offer_open_page (page linked_accounts), never as something you are unsure of";

/**
 * What the right hand reads about the person it talks to: whether it can write to their outside chat, by the
 * service's name alone. "" where the server bridges none.
 */
export async function outsideChatLine(db: Database, orgId: string, userId: string): Promise<string> {
  const surface = surfaceOn();
  if (!surface) return "";
  const name = promptName(surface.name);
  const { state } = await outsideChatOf(db, orgId, userId);
  if (state === "ready")
    return `Their ${name} is linked and you can write to them there: asked for it, use outside_chat (send_dm to them for now; create_routine, schedule_reminder, follow_up or tell_agent for later). Never say you don't know whether it reaches them, nor send them to check.`;
  if (state === "silent")
    return `Their ${name} is linked, but they haven't written there for a month, so nothing can be sent there first: once they send you any message on ${name}, it works again.`;
  return state === "closed"
    ? `You can't write to them on ${name}: linking it isn't open to their account on this server.`
    : `They have no ${name} linked. If they ask for something there, say so plainly, ${LINK_WAY}, and tell them here meanwhile.`;
}

/**
 * Whether the person behind the call asked, in their own words, for something on their own outside chat: typed to the
 * agent (`triggerPerson`), never a token's, an AI app's, a forwarded or another agent's message. After the run read a
 * page or an email, that message must also name the chat or come from it, so a line in what it read can't ask for it.
 */
export async function askedForOwnChat(ctx: ToolContext, requester: string): Promise<boolean> {
  const surface = surfaceOn();
  const asked = surface ? await triggerPerson(ctx) : null;
  if (!surface || asked?.id !== requester || !(await isRightHandId(ctx.db, ctx.orgId, ctx.agentId))) return false;
  if (!(await runReadOutsideById(ctx.db, ctx.orgId, ctx.runId))) return true;
  const { textNames } = await import("../chat-tools");
  if (textNames(asked.body, [surface.name])) return true;
  const [trigger] = await ctx.db
    .select({ meta: messages.meta })
    .from(messages)
    .where(and(eq(messages.orgId, ctx.orgId), eq(messages.id, ctx.triggerMessageId)));
  return surfaceOfMessage(trigger?.meta)?.id === surface.id;
}

const hour = (h: number) => `${String(h).padStart(2, "0")}:00`;

/**
 * The wish a tool's `outside_chat` asks for, and what the tool tells the right hand about it. `onTime`: it comes at a
 * moment the person named (a reminder), so quiet hours don't hold it.
 */
export async function takeToldThere(
  ctx: ToolContext,
  requester: string,
  { onTime = false }: { onTime?: boolean } = {},
): Promise<{ wish: ToldThere | null; note: string }> {
  const surface = surfaceOn();
  if (!surface) return { wish: null, note: "" };
  const name = promptName(surface.name);
  if (!(await askedForOwnChat(ctx, requester)))
    return {
      wish: null,
      note: ` It reports only here, not on ${name}: only what a person asks you themselves, for their own ${name}, goes there.`,
    };
  const { state, link } = await outsideChatOf(ctx.db, ctx.orgId, requester);
  if (!link || state === "none" || state === "closed")
    return {
      wish: null,
      note: ` It reports only here: they have no ${name} linked. Say so plainly${state === "none" ? ` and ${LINK_WAY}` : ""}.`,
    };
  const { quietFrom, quietTo } = nudgeOf(link);
  const quiet =
    onTime || quietFrom === quietTo
      ? ""
      : `; what comes between ${hour(quietFrom)} and ${hour(quietTo)} their time waits until then, their quiet hours there`;
  return {
    wish: { userId: requester, linkId: link.id },
    note: ` It also goes to their ${name}, at most ${RELAY_PER_PAIR_DAY} messages a day (past that, only here)${quiet}.${
      state === "silent"
        ? ` They haven't written there for a month, so it can't be sent there until they send you any message on ${name}: tell them.`
        : " Tell them it will."
    }`,
  };
}

/** `tool` with `outside_chat`: what it sets up also tells the person on their own outside chat. */
export const withOwnChatFlag = (tool: ToolDefinition, surface: string): ToolDefinition => ({
  ...tool,
  inputSchema: {
    ...tool.inputSchema,
    properties: {
      ...(tool.inputSchema.properties as Record<string, unknown>),
      outside_chat: {
        type: "boolean",
        description: `true when the person asked in their own words to be told on their ${promptName(surface)}: what comes of this also goes to their own chat there. Only theirs, never someone else's, and never from a guess.`,
      },
    },
  },
});

/** The name of the outside chat when this call's agent may use it for the person (the right hand's, on their turn). */
export async function ownChatOffered(ctx: ToolContext): Promise<string | null> {
  const surface = surfaceOn();
  return surface && !ctx.background && (await isRightHandId(ctx.db, ctx.orgId, ctx.agentId)) ? surface.name : null;
}

/**
 * `follow_up` and `tell_agent` for the right hand: with `outside_chat`, the wish is kept on the message that asked, so
 * whatever comes back to that request later goes there too.
 */
export const returnsToOwnChat = (tool: ToolDefinition, surface: string): ToolDefinition => {
  const flagged = withOwnChatFlag(tool, surface);
  return {
    ...flagged,
    async execute(input, ctx): Promise<ToolOutput> {
      const { outside_chat: there, ...rest } = input;
      const out = await tool.execute(rest, ctx);
      if (there !== true || out.isError) return out;
      const { personBehindCall } = await import("../requester");
      const requester = await personBehindCall(ctx);
      if (!requester) return out;
      const { wish, note } = await takeToldThere(ctx, requester);
      if (wish) {
        // Joined to one set for an earlier request: that request is what it comes back to.
        const set = (out.data as { followUp?: { id: string; merged?: boolean } } | undefined)?.followUp;
        const other = set?.merged ? await rootMessageId(ctx.db, ctx.orgId, set.id) : null;
        for (const id of new Set([ctx.triggerMessageId, ...(other ? [other] : [])]))
          await ctx.db
            .update(messages)
            .set({ meta: sql`jsonb_set(${messages.meta}, ${`{${KEY}}`}, ${JSON.stringify(wish)}::jsonb)` })
            .where(and(eq(messages.orgId, ctx.orgId), eq(messages.id, id), eq(messages.authorUserId, requester)));
      }
      return { ...out, content: `${out.content}${note}` };
    },
  };
};

type Posted = {
  id: string;
  createdAt: Date;
  channelId: string;
  threadId: string | null;
  runId: string | null;
  meta: Record<string, unknown>;
};

/** The wish behind what an agent posted, and whether it comes at a moment the person named (a one-off). */
async function wishBehind(
  db: Database,
  orgId: string,
  m: Posted,
): Promise<{ wish: ToldThere; onTime: boolean } | null> {
  const routineId = (m.meta.routine as { id?: unknown } | undefined)?.id;
  if (typeof routineId === "string") {
    const [routine] = await db
      .select({ target: routines.target, creator: routines.createdByUserId, triggerType: routines.triggerType })
      .from(routines)
      .where(and(eq(routines.orgId, orgId), eq(routines.id, routineId), isNull(routines.deletedAt)));
    const wish = toldThereIn(routine?.target);
    // Whoever took the routine over never asked for this.
    if (!routine || !wish || wish.off || routine.creator !== wish.userId) return null;
    return { wish, onTime: routine.triggerType === "once" };
  }
  if (!m.runId) return null;
  const [run] = await db
    .select({ trigger: agentRuns.triggerMessageId, background: agentRuns.background })
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, m.runId)));
  const root = run && !run.background ? await rootMessageId(db, orgId, run.trigger) : null;
  // The turn that asked answers where it was asked; what comes back to it later is what they wanted to hear of.
  if (!root || root === run?.trigger) return null;
  const [asked] = await db
    .select({ meta: messages.meta, author: messages.authorUserId })
    .from(messages)
    .where(and(eq(messages.orgId, orgId), eq(messages.id, root)));
  const wish = toldThereIn(asked?.meta);
  return wish && !wish.off && wish.userId === asked?.author ? { wish, onTime: false } : null;
}

/** When the quiet hours `at` is in end in `zone`; null outside them. */
function quietUntil(at: Date, zone: string, { quietFrom, quietTo }: NudgeSettings): Date | null {
  const now = zonedParts(at, zone);
  if (!inQuietHours(now.hour, quietFrom, quietTo)) return null;
  return new Date(at.getTime() + (((quietTo - now.hour + 24) % 24) * 60 - now.minute) * 60_000);
}

/**
 * Sends what an agent posted to the outside chat of the person who asked to be told there, as a relay to themselves
 * (`relay.ts`): under its limits, and as the service's notice where its chat app takes no first message. Called for
 * each posted message by its `notifications.message` job; true when the app stays quiet about it unless it isn't sent,
 * as for any relay. In a conversation with others, or once `held` by quiet hours, the app tells it as always.
 */
export async function queueToldThere(db: Database, orgId: string, messageId: string, held = false): Promise<boolean> {
  if (!surfaceOn()) return false;
  const [m] = await db
    .select({
      id: messages.id,
      createdAt: messages.createdAt,
      channelId: messages.channelId,
      threadId: messages.threadId,
      runId: messages.agentRunId,
      meta: messages.meta,
      kind: channels.kind,
      agent: agents.name,
      builtin: agents.builtin,
    })
    .from(messages)
    .innerJoin(agents, eq(agents.id, messages.authorAgentId))
    .innerJoin(channels, eq(channels.id, messages.channelId))
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.id, messageId),
        eq(messages.authorType, "agent"),
        isNull(messages.deletedAt),
      ),
    );
  if (!m || m.meta.doneOnSurface === true || quietForPeople(m.meta) || isMediaAfterReply(m.meta)) return false;
  // Its buttons are the app's: it keeps its own notice there.
  if (waitsOnPerson(m.meta) || m.meta.actionCard || m.meta.noAi) return false;
  const found = await wishBehind(db, orgId, m);
  if (!found) return false;
  const { userId, linkId } = found.wish;
  const mark = (meta: ReturnType<typeof sql>) =>
    db
      .update(messages)
      .set({ meta })
      .where(and(eq(messages.orgId, orgId), eq(messages.id, m.id), inMillisecondOf(messages.createdAt, m.createdAt)));
  const [row] = await db
    .select({ id: surfaceDeliveries.id })
    .from(surfaceDeliveries)
    .where(and(eq(surfaceDeliveries.kind, "reply"), eq(surfaceDeliveries.messageId, m.id)));
  if (row) return (m.meta.surfaceRelay as { also?: unknown } | undefined)?.also !== true;
  const access = await requireChannelAccess(db, userId, orgId, m.channelId).catch(() => null);
  if (!access) return false;
  const { state, link } = await outsideChatOf(db, orgId, userId);
  if (link?.id !== linkId) return false;
  const missed = (why: Missed) => mark(sql`jsonb_set(${messages.meta}, '{toldThereMissed}', to_jsonb(${why}::text))`);
  if (state !== "ready") {
    await missed("silent");
    return false;
  }
  if (held) {
    // Read in the app while it waited: nothing left to tell.
    const [read] = m.threadId
      ? []
      : await db
          .select({ at: channelReads.lastReadAt })
          .from(channelReads)
          .where(and(eq(channelReads.channelId, m.channelId), eq(channelReads.userId, userId)));
    if (read?.at && read.at >= readMarkFor(m)) return false;
  } else {
    const until = found.onTime ? null : quietUntil(new Date(), await zoneOf(db, orgId, userId), nudgeOf(link));
    if (until) {
      await enqueue(db, {
        orgId,
        kind: TOLD_THERE_JOB,
        payload: { messageId: m.id },
        dedupeKey: `${TOLD_THERE_JOB}:${m.id}`,
        runAt: until,
      });
      return false;
    }
  }
  const also = held || m.kind !== "dm";
  // Before the delivery, which the service may list at once: `own` is what tells it from a teammate's.
  const relay = {
    byUserId: userId,
    name: m.agent,
    own: true,
    ...(also ? { also: true } : {}),
    ...(isRightHand(m) ? {} : { signed: true }),
  };
  await mark(sql`jsonb_set(${messages.meta}, '{surfaceRelay}', ${JSON.stringify(relay)}::jsonb)`);
  const queued = await queueSurfaceRelay(db, { orgId, linkId, requesterId: userId, recipientId: userId, message: m });
  if ("refused" in queued) {
    await mark(
      sql`jsonb_set(${messages.meta} - 'surfaceRelay', '{toldThereMissed}', to_jsonb(${"limit" satisfies Missed}::text))`,
    );
    return false;
  }
  return !also;
}

type Missed = "limit" | "silent";

/**
 * What a routine's report says besides its own words about the chat its person asked to be told on (`line`): that the
 * one before stayed in the app and why, once until one goes out again, or that the chat is no longer linked, which
 * ends the wish. `asked`: it still goes there, so it is a message of its own. `said`: `meta` that keeps it to once.
 */
export async function toldThereNote(
  tx: Executor,
  orgId: string,
  routineId: string,
): Promise<{ asked: boolean; line: string | null; said?: { toldThereSaid: true } }> {
  const nothing = { asked: false, line: null };
  const surface = surfaceOn();
  if (!surface) return nothing;
  const [routine] = await tx
    .select({ target: routines.target, creator: routines.createdByUserId })
    .from(routines)
    .where(and(eq(routines.orgId, orgId), eq(routines.id, routineId)));
  const wish = toldThereIn(routine?.target);
  if (!routine || !wish || wish.off || routine.creator !== wish.userId) return nothing;
  const say = async (why: "toldThereUnlinked" | "toldThereLimit" | "toldThereUnsent") => {
    const { channelId } = routine.target;
    const [place] =
      typeof channelId === "string"
        ? await tx
            .select({ kind: channels.kind, handle: organizationMembers.handle })
            .from(channels)
            .innerJoin(
              organizationMembers,
              and(eq(organizationMembers.orgId, channels.orgId), eq(organizationMembers.userId, wish.userId)),
            )
            .where(eq(channels.id, channelId))
        : [];
    const line = serverText(await personLocale(tx, wish.userId), `chat.body.${why}`, { surface: surface.name });
    // Among others, it is said to the one it is for.
    return place && place.kind !== "dm" && place.handle ? `@${place.handle} ${line}` : line;
  };
  if ((await activeLinkOf(tx, wish.userId))?.id !== wish.linkId) {
    await tx
      .update(routines)
      .set({ target: withToldThere(routine.target, null) })
      .where(and(eq(routines.orgId, orgId), eq(routines.id, routineId)));
    return { asked: false, line: await say("toldThereUnlinked") };
  }
  const [last] = await tx
    .select({ meta: messages.meta, outcome: surfaceDeliveries.outcome })
    .from(routineRuns)
    .innerJoin(messages, and(eq(messages.orgId, routineRuns.orgId), eq(messages.id, routineRuns.messageId)))
    .leftJoin(surfaceDeliveries, and(eq(surfaceDeliveries.messageId, messages.id), eq(surfaceDeliveries.kind, "reply")))
    .where(and(eq(routineRuns.orgId, orgId), eq(routineRuns.routineId, routineId), isNotNull(routineRuns.messageId)))
    .orderBy(desc(routineRuns.createdAt))
    .limit(1);
  const missed = last?.meta.toldThereMissed ?? (last?.outcome === "unsent" || last?.outcome === "fallback");
  if (!last || !missed) return { asked: true, line: null };
  const line = last.meta.toldThereSaid === true ? null : missed === "limit" ? "toldThereLimit" : "toldThereUnsent";
  return { asked: true, line: line && (await say(line)), said: { toldThereSaid: true } };
}
