import { and, eq, schema } from "@agenteschat/db";
import { typedPersonBehindCall } from "./requester";
import type { ToolContext, ToolDefinition, ToolSource } from "./tools/types";

const { messages } = schema;

/**
 * Hanging up a call on the Charm (ADR 0295, "Ligação"). A call is turns of the person's DM with the agent, each said
 * on the Charm with the call's id in `meta.via`. Only those turns list `end_call`. The tool asks for nothing on the
 * Charm itself: the run's reply carries `meta.endsCall` (`takeMemoryUpdates` in executor.ts), and the server that
 * holds the call hangs up once that reply is heard (`apps/server/src/realtime/gadgets.ts`). Nothing in the reply's
 * words ever controls the call.
 */

export const END_CALL_TOOL = "end_call";

/** Who wanted the call over: the person asked, or the agent saw the conversation was done. */
export type CallEnder = "person" | "agent";

/** The call a person's message was said in, from its `meta.via` (the Charm and the call's id), or null. */
export function charmCallOf(meta: Record<string, unknown> | null | undefined) {
  const via = meta?.via as { gadgetId?: unknown; callId?: unknown } | undefined;
  return typeof via?.gadgetId === "string" && typeof via.callId === "string"
    ? { gadgetId: via.gadgetId, callId: via.callId }
    : null;
}

/** What a reply says about the call it answers (`meta.endsCall`, set by `end_call`), or null. */
export function endsCallOf(meta: Record<string, unknown> | null | undefined): CallEnder | null {
  const by = (meta?.endsCall as { by?: unknown } | undefined)?.by;
  return by === "person" || by === "agent" ? by : null;
}

/** The trigger of the run, when it is a turn of a Charm call the person said themselves. */
async function callTurn(ctx: ToolContext) {
  const person = await typedPersonBehindCall(ctx).catch(() => null);
  if (!person) return null;
  const [trigger] = await ctx.db
    .select({ meta: messages.meta, author: messages.authorUserId })
    .from(messages)
    .where(and(eq(messages.orgId, ctx.orgId), eq(messages.id, ctx.triggerMessageId)));
  return trigger?.author === person ? charmCallOf(trigger.meta as Record<string, unknown>) : null;
}

/** `end_call`: listed only in a turn of a call on the person's Charm. */
export function createEndCallToolSource(): ToolSource {
  const tool: ToolDefinition = {
    name: END_CALL_TOOL,
    description:
      "Hang up the voice call the person is having with you on their Charm. When they ask to hang up or end the call ('pode desligar', 'tchau, pode encerrar'), call it with by: person, and nothing else is needed. On your own (by: agent) only when the conversation is over: you already told them how what they asked turned out, and your reply asks them nothing. Then write a short spoken goodbye as your reply, with no question: the call ends once it is heard, and stays open if they speak again within a few seconds. Never write a marker or code about the call in your reply.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        by: {
          type: "string",
          enum: ["person", "agent"],
          description: "person: they asked to hang up. agent: you end it, the conversation being over.",
        },
      },
      required: ["by"],
      additionalProperties: false,
    },
    describe: () => ({ title: "Hang up the call" }),
    async execute(input, ctx) {
      if (!(await callTurn(ctx))) return { content: "There is no Charm call in this turn.", isError: true };
      const by: CallEnder = input.by === "agent" ? "agent" : "person";
      return {
        content:
          by === "person"
            ? "The call ends after your reply is heard. Write only a short goodbye."
            : "The call ends after your reply is heard, unless your reply asks something. Write only a short goodbye, with no question.",
        data: { endCall: { by } },
      };
    },
  };
  return { name: "charm-call", tools: async (ctx) => ((await callTurn(ctx)) ? [tool] : []) };
}
