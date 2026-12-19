import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, gt, isNull, schema, sql } from "@agenteschat/db";
import { personAgentDmKey } from "./dms";
import { publishUserEvent } from "./events";
import { gadgetPeers } from "./gadgets";
import { typedPersonBehindCall } from "./requester";
import type { ToolDefinition, ToolSource } from "./tools/types";

const { channels, gadgetReach, gadgets, messages } = schema;

/**
 * Where an agent's requests reach a person (ADR 0295): the Charm is a way to talk, not a mirror of the chat. A request
 * (an approval, a proposal, a question or a choice, a location) goes to the person's Charm only when their last word
 * in that conversation came from a Charm, or while they asked that agent to call them there ("I'm leaving, call me on
 * the gadget"): this module keeps that second case, one row per person and agent (`gadget_reach`). While on, what the
 * agent asks also stays in the app; answered in one, it leaves the other. It ends when they write to the agent from
 * anywhere but a Charm, or ask it to stop.
 */

/** The user event that says the mode changed for an agent: the Charm shows it under the agent's face. */
export const GADGET_REACH_EVENT = "gadget.reach";

/** A message a person sent from a Charm: the server's `meta.via` names it (`gadgetId`), nothing else does. */
export const sentFromCharm = (meta: Record<string, unknown> | null | undefined) =>
  typeof (meta?.via as { gadgetId?: unknown } | undefined)?.gadgetId === "string";

/**
 * Since when an agent calls this person on their Charm ("call me on the Charm" on), or null. The mode ends on its own
 * once they talk to that agent again anywhere but a Charm: in their DM, or naming it elsewhere, after it was turned on
 * (typing from the computer means they are back). The row is dropped then. The agent also turns it off when asked.
 */
export async function charmReachSince(
  db: Executor,
  orgId: string,
  userId: string,
  agentId: string,
  pubsub?: PubSub,
): Promise<Date | null> {
  const [row] = await db
    .select({ since: gadgetReach.since })
    .from(gadgetReach)
    .where(and(eq(gadgetReach.orgId, orgId), eq(gadgetReach.userId, userId), eq(gadgetReach.agentId, agentId)));
  if (!row) return null;
  const [dm] = await db
    .select({ id: channels.id })
    .from(channels)
    .where(and(eq(channels.orgId, orgId), eq(channels.dmKey, personAgentDmKey(userId, agentId))));
  const [back] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.authorUserId, userId),
        gt(messages.createdAt, row.since),
        isNull(messages.deletedAt),
        sql`${messages.meta}->'via'->>'gadgetId' is null`,
        dm
          ? sql`(${messages.channelId} = ${dm.id} or ${agentId}::uuid = any(${messages.mentionedAgentIds}))`
          : sql`${agentId}::uuid = any(${messages.mentionedAgentIds})`,
      ),
    )
    .limit(1);
  if (!back) return row.since;
  await setCharmReach(db, pubsub, { orgId, userId, agentId, on: false });
  return null;
}

/** Whether an agent calls this person on their Charm now (see `charmReachSince`). */
export const charmReach = async (db: Executor, orgId: string, userId: string, agentId: string, pubsub?: PubSub) =>
  (await charmReachSince(db, orgId, userId, agentId, pubsub)) !== null;

/** Turns the mode on (from now) or off, and tells the person's Charms. */
export async function setCharmReach(
  db: Executor,
  pubsub: PubSub | undefined,
  p: { orgId: string; userId: string; agentId: string; on: boolean },
) {
  const key = and(eq(gadgetReach.orgId, p.orgId), eq(gadgetReach.userId, p.userId), eq(gadgetReach.agentId, p.agentId));
  if (p.on)
    await db
      .insert(gadgetReach)
      .values({ orgId: p.orgId, userId: p.userId, agentId: p.agentId, since: new Date() })
      .onConflictDoUpdate({
        target: [gadgetReach.orgId, gadgetReach.userId, gadgetReach.agentId],
        set: { since: new Date() },
      });
  else await db.delete(gadgetReach).where(key);
  await publishUserEvent(pubsub, p.orgId, p.userId, { type: GADGET_REACH_EVENT, agentId: p.agentId, on: p.on });
}

export const CALL_ME_ON_CHARM_TOOL = "call_me_on_charm";

/**
 * `call_me_on_charm`: the person behind the run asks this agent, in their own words, to reach them on their Charm
 * while they are away ("estou saindo, o que precisar me chame pelo gadget"), or to stop ("voltei"). Listed only for a
 * person with a Charm that this agent may talk to them on.
 */
export function createCharmReachToolSource(deps: { pubsub?: PubSub } = {}): ToolSource {
  const tool: ToolDefinition = {
    name: CALL_ME_ON_CHARM_TOOL,
    description:
      "Only when the person talking to you asks it in their own words. Their Charm is their voice gadget: 'Charm', 'gadget', 'aparelho', 'dispositivo' all name it. on: true when they want you to reach them there for what you need of them ('estou saindo, o que precisar me chama pelo gadget', 'me chama lá pelo Charm'). on: false when they are back or ask you to stop ('voltei', 'pode parar de me chamar pelo Charm'). While on, what you ask of them (approvals, questions, choices, in threads and from background work and missions too) goes to their Charm and also stays in the app; answered in one, it leaves the other. It also ends by itself when they write to you again anywhere but the Charm. Never turn it on or off by yourself.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: { on: { type: "boolean", description: "true: call them on the Charm; false: stop." } },
      required: ["on"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: input.on === false ? "Stop calling on the Charm" : "Call on the Charm" }),
    async execute(input, ctx) {
      const person = await typedPersonBehindCall(ctx);
      if (!person) return { content: "Only the person, in their own words, can ask this.", isError: true };
      if (!(await charmPeer(ctx.db, ctx.orgId, person, ctx.agentId)))
        return { content: "This person has no Charm you can talk to them on.", isError: true };
      const on = input.on !== false;
      await setCharmReach(ctx.db, deps.pubsub, { orgId: ctx.orgId, userId: person, agentId: ctx.agentId, on });
      return {
        content: on
          ? "On: what you ask of them now also goes to their Charm (and stays in the app), until they ask you to stop or write to you again anywhere but the Charm. Tell them so in a few words: if they write to you from the computer again, you stop calling them on the Charm."
          : "Off: your requests stay in the app, where they were asked.",
      };
    },
  };
  return {
    name: "charm-reach",
    tools: async (ctx) => {
      const person = await typedPersonBehindCall(ctx).catch(() => null);
      return person && (await charmPeer(ctx.db, ctx.orgId, person, ctx.agentId)) ? [tool] : [];
    },
  };
}

/** Whether the person has a Charm here on which this agent may talk to them. */
export async function charmPeer(db: Database, orgId: string, userId: string, agentId: string) {
  const [gadget] = await db
    .select()
    .from(gadgets)
    .where(and(eq(gadgets.orgId, orgId), eq(gadgets.userId, userId), isNull(gadgets.deletedAt)))
    .limit(1);
  if (!gadget) return false;
  const peers = await gadgetPeers(db, gadget);
  return peers.some((p) => p.agentId === agentId);
}
