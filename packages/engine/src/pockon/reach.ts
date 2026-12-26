import { and, type Executor, eq, isNull, schema, sql } from "@agenteschat/db";
import { canTalkTo, speakerFor } from "../audience";
import { typedPersonBehindCall } from "../requester";
import type { ToolDefinition, ToolSource } from "../tools/types";

const { agents, appGrants, pockonLinks } = schema;

export const CALL_ME_ON_POCKON_TOOL = "call_me_on_pockon";

/** The person's connected Pockons here, when this agent may talk to them. */
async function linksOf(db: Executor, orgId: string, userId: string, agentId: string) {
  const links = await db
    .select({ grantId: pockonLinks.grantId })
    .from(pockonLinks)
    .innerJoin(appGrants, and(eq(appGrants.id, pockonLinks.grantId), isNull(appGrants.revokedAt)))
    .where(and(eq(pockonLinks.orgId, orgId), eq(pockonLinks.userId, userId)));
  if (!links.length) return [];
  const [agent] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.id, agentId)));
  return agent && canTalkTo(agent, userId, await speakerFor(db, orgId, userId)) ? links : [];
}

/**
 * `call_me_on_pockon`: the person asks this agent, in their own words, to reach them on their Pockon while they are
 * away, or to stop. It keeps since when, on their connection. Nothing has to turn it off when they are back: what they
 * write to the agent in the app is newer than that (`heldFrom`). Listed only for a person with a Pockon connected.
 */
export function createPockonToolSource(): ToolSource {
  const tool: ToolDefinition = {
    name: CALL_ME_ON_POCKON_TOOL,
    description:
      "Only when the person talking to you asks it in their own words. Their Pockon is their pocket gadget with a voice: 'Pockon', 'gadget', 'aparelho' all name it. on: true when they want you to reach them there while they are away ('estou saindo, me chame pelo gadget', 'call me on my Pockon'). on: false when they ask you to stop. While on, what you say and ask in your direct messages with them also goes to their Pockon and stays in the app. It ends by itself when they write to you in the app again. Never turn it on or off by yourself.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: { on: { type: "boolean", description: "true: reach them on the Pockon. false: stop." } },
      required: ["on"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: input.on === false ? "Stop calling on the Pockon" : "Call on the Pockon" }),
    async execute(input, ctx) {
      const person = await typedPersonBehindCall(ctx);
      if (!person) return { content: "Only the person, in their own words, can ask this.", isError: true };
      const links = await linksOf(ctx.db, ctx.orgId, person, ctx.agentId);
      if (!links.length) return { content: "This person has no Pockon connected here.", isError: true };
      const on = input.on !== false;
      await ctx.db
        .update(pockonLinks)
        .set({
          reach: on
            ? sql`${pockonLinks.reach} || jsonb_build_object(${ctx.agentId}::text, clock_timestamp())`
            : sql`${pockonLinks.reach} - ${ctx.agentId}::text`,
        })
        .where(and(eq(pockonLinks.orgId, ctx.orgId), eq(pockonLinks.userId, person)));
      return {
        content: on
          ? "On: what you say and ask in your direct messages with them now also goes to their Pockon, until they ask you to stop or write to you in the app again. Tell them so in a few words. If they asked from a channel, send what you find to their direct messages."
          : "Off: your words stay in the app.",
      };
    },
  };
  return {
    name: "pockon",
    tools: async (ctx) => {
      const person = await typedPersonBehindCall(ctx).catch(() => null);
      return person && (await linksOf(ctx.db, ctx.orgId, person, ctx.agentId)).length ? [tool] : [];
    },
  };
}
