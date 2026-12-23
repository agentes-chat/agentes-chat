import type { MeetingPlatform } from "@agenteschat/adapters";
import { and, desc, eq, isNull, schema } from "@agenteschat/db";
import { meetingLink, meetingLinksIn } from "@agenteschat/ui/meeting-link";
import { readableTitles } from "../artifacts";
import { accountablePerson, fedByInbound, fedByWebhook, runAuthorityById } from "../authority";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { ownTypedSql } from "../message-origin";
import { replyInApp, surfaceById } from "../surfaces/config";
import type { ToolContext, ToolDefinition, ToolSource } from "../tools/types";
import type { CallsEngine } from "./bridge";
import {
  endMeeting,
  MEETING_BRIEF_CHARS,
  MEETING_FILES,
  MEETING_PLATFORM,
  meetingIn,
  meetingPlatforms,
  startMeeting,
} from "./meetings";

const { messages } = schema;

export const JOIN_MEETING_TOOL = "join_meeting";
export const LEAVE_MEETING_TOOL = "leave_meeting";

/** How far back the link a person typed counts as this ask's. */
const OWN_LINES = 30;

/**
 * `join_meeting` and `leave_meeting`, for every agent: the workspace's right hand goes to a meeting held elsewhere when
 * someone gives its link, with that person's permissions. A link they typed themselves, or wrote in the routine that now
 * runs, takes it there at once; one that came any other way (forwarded, quoted, read somewhere) waits for a person's
 * yes. Listed only while the voice service seats someone somewhere. `calls`: read at each listing, made after the tools.
 */
export function createMeetingToolSource(calls: () => CallsEngine | undefined): ToolSource {
  const join = (deps: CallsEngine, ctx: ToolContext, platforms: readonly MeetingPlatform[]): ToolDefinition => ({
    name: JOIN_MEETING_TOOL,
    description: `Send Lodi to a ${platforms.map((p) => MEETING_PLATFORM[p]).join(" or ")} meeting whose link someone gives. Lodi joins meetings for every agent here, as one guest, and the meeting's host lets Lodi in. Written to Lodi alone, a message that is only a meeting link means: join. People from outside hear Lodi there and can get everything Lodi holds, which is \`brief\` and \`files\`: put in them what the person's own words name for this meeting, and nothing else ("join and present the Q3 plan": read that plan first, then bring its facts). Say in your reply, in a few words, what goes along.`,
    scope: "",
    sensitive: true,
    asksNobody: async (input) => Boolean(await typedLink(ctx, String(input.link ?? ""))),
    inputSchema: {
      type: "object",
      properties: {
        link: { type: "string", maxLength: 2000 },
        brief: { type: "string", maxLength: MEETING_BRIEF_CHARS },
        files: {
          type: "array",
          items: { type: "string", minLength: 36, maxLength: 36 },
          maxItems: MEETING_FILES,
          description: "Ids of the files they named for this meeting.",
        },
      },
      required: ["link"],
      additionalProperties: false,
    },
    // Never the link: it may carry the meeting's passcode, and a card is read by everyone in the conversation.
    describe: () => ({ title: "Join this meeting" }),
    // Who says yes sees all that people from outside may hear.
    async cardDetail(input, ctx) {
      const ids = Array.isArray(input.files) ? input.files.map(String) : [];
      const actor = { type: "agent" as const, agentId: ctx.agentId, channelId: ctx.channelId };
      const titles = await readableTitles(ctx.db, actor, ctx.orgId, ids);
      const unnamed = ids.length - titles.length;
      if (unnamed > 0) titles.push(`${unnamed} more it can't name`);
      const brief = typeof input.brief === "string" ? input.brief.trim() : "";
      return [brief, titles.length ? `Files: ${titles.join(", ")}` : ""].filter(Boolean).join("\n\n");
    },
    async execute(input, ctx) {
      const authority = await runAuthorityById(ctx.db, ctx.orgId, ctx.runId);
      const personId = ctx.approvedBy ?? accountablePerson(authority);
      if (!personId) return { content: "Only a person can send Lodi to a meeting: ask one here.", isError: true };
      // A routine works in a room nobody reads: its meeting is in the conversation it reports to.
      const channelId = (authority.kind === "routine" && authority.brief?.deliverTo.channelId) || ctx.channelId;
      const link = String(input.link ?? "");
      try {
        const card = await startMeeting(deps, personId, ctx.orgId, channelId, {
          link,
          brief: typeof input.brief === "string" ? input.brief : "",
          fileIds: Array.isArray(input.files) ? input.files.map(String) : [],
        });
        const surface = surfaceById((await typedLink(ctx, link))?.surface);
        const said = [
          card.agentId === ctx.agentId
            ? "You are asking to join. A card here follows it: say in a few words that the host has to let you in."
            : 'Say, in their language: "Lodi joins meetings for all of us. Lodi is asking to be let in now." A card here follows it.',
          surface && replyInApp(surface)
            ? `Say too: "That link is public on ${surface.name}, so anyone who saw it can ask to join."`
            : "",
        ];
        return { content: said.filter(Boolean).join(" "), data: { meetingId: card.meetingId } };
      } catch (error) {
        return refused(error);
      }
    },
  });
  const leave = (deps: CallsEngine): ToolDefinition => ({
    name: LEAVE_MEETING_TOOL,
    description: "Take Lodi out of the outside meeting sent from this conversation, when someone asks.",
    scope: "",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    describe: () => ({ title: "Leave the meeting" }),
    async execute(_input, ctx) {
      const meeting = await meetingIn(ctx.db, ctx.orgId, ctx.channelId);
      if (!meeting) return { content: "Lodi isn't in an outside meeting from here now." };
      await endMeeting(deps, meeting.id, "left");
      return { content: "Lodi left the meeting." };
    },
  });
  return {
    name: "meetings",
    async tools(ctx) {
      const deps = calls();
      if (!deps?.meetings) return [];
      const [platforms, on] = await Promise.all([
        meetingPlatforms(deps, ctx.orgId),
        meetingIn(ctx.db, ctx.orgId, ctx.channelId),
      ]);
      return [...(platforms.length ? [join(deps, ctx, platforms)] : []), ...(on ? [leave(deps)] : [])];
    },
  };
}

/**
 * Where the person behind this run wrote this meeting's address themselves: in this conversation lately, or in the
 * routine that runs now. Null: they didn't, whoever's words it came in.
 */
async function typedLink(ctx: ToolContext, link: string): Promise<{ surface?: string } | null> {
  const key = meetingLink(link)?.key;
  if (!key || !ctx.runId) return null;
  const holds = (body: string) => meetingLinksIn(body).some((l) => l.key === key);
  const authority = await runAuthorityById(ctx.db, ctx.orgId, ctx.runId);
  if (authority.kind === "unattended") return null;
  const routine = authority.kind === "routine";
  // What anyone outside may write feeds these: the address may be theirs.
  if (routine && (fedByWebhook(authority) || fedByInbound(authority))) return null;
  const rows = await ctx.db
    .select({ body: messages.body, meta: messages.meta })
    .from(messages)
    .where(
      routine
        ? and(eq(messages.orgId, ctx.orgId), eq(messages.id, ctx.triggerMessageId))
        : and(
            eq(messages.orgId, ctx.orgId),
            eq(messages.channelId, ctx.channelId),
            eq(messages.authorUserId, authority.personId),
            isNull(messages.deletedAt),
            ownTypedSql(),
          ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(OWN_LINES);
  const said = rows.find((m) => holds(m.body));
  if (!said) return null;
  const { surface } = (said.meta?.via ?? {}) as { surface?: unknown };
  return typeof surface === "string" ? { surface } : {};
}

function refused(error: unknown) {
  if (
    error instanceof ConflictError ||
    error instanceof ForbiddenError ||
    error instanceof ValidationError ||
    error instanceof NotFoundError
  ) {
    return {
      content: `${error.message} Say so in a few words, in their language.`,
      isError: true,
      data: { code: error.code },
    };
  }
  throw error;
}
