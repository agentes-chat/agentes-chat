import { readableTitles } from "../artifacts";
import { accountablePerson, runAuthorityById } from "../authority";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import type { ToolContext, ToolDefinition, ToolSource } from "../tools/types";
import {
  endMeeting,
  MEETING_BRIEF_CHARS,
  MEETING_FILES,
  type MeetingsEngine,
  meetingIn,
  meetingPage,
  meetingWays,
  startMeeting,
} from "./meetings";

export const JOIN_MEETING_TOOL = "join_meeting";
export const LEAVE_MEETING_TOOL = "leave_meeting";

/**
 * `join_meeting` and `leave_meeting`: the agent goes to a meeting held elsewhere when someone gives it the link. Asked by
 * a person it goes at once; anything else (a routine, another agent on its own) waits for a person's yes. It acts with
 * that person's permissions, never its own. Listed only where a way in is on.
 */
export function createMeetingToolSource(deps: MeetingsEngine): ToolSource {
  const settings = deps.meetings;
  const join = (sensitive: boolean, guest: boolean): ToolDefinition => ({
    name: JOIN_MEETING_TOOL,
    description: `Go to a Google Meet, Teams or Zoom meeting outside agentes.chat, when someone asks you to join one and gives its link. ${
      guest
        ? "`way`: guest (you ask to be let in, as yourself) or browser (the person presents you from the meeting in their own browser). Leave it out unless they said which."
        : "The person presents you from the meeting in their own browser."
    } In there you know only your name, your role, \`brief\` and \`files\`, and people from outside hear you: put in \`brief\` only what they asked you to know or say in this meeting, in their words, never what you know from the workspace.`,
    scope: "",
    sensitive,
    inputSchema: {
      type: "object",
      properties: {
        link: { type: "string", maxLength: 2000 },
        ...(guest ? { way: { type: "string", enum: ["guest", "browser"] } } : {}),
        brief: { type: "string", maxLength: MEETING_BRIEF_CHARS },
        files: {
          type: "array",
          items: { type: "string", minLength: 36, maxLength: 36 },
          maxItems: MEETING_FILES,
          description: "Ids of files they gave you for this meeting.",
        },
      },
      required: ["link"],
      additionalProperties: false,
    },
    // Never the link: it may carry the meeting's passcode, and a card is read by everyone in the conversation.
    describe: () => ({ title: "Join an outside meeting" }),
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
      const personId = await askedBy(ctx);
      if (!settings || !personId) {
        return { content: "Only a person can send you to a meeting: ask one here to do it.", isError: true };
      }
      const link = String(input.link ?? "");
      const ways = await meetingWays(deps, ctx.orgId);
      const files = Array.isArray(input.files) ? input.files.map(String) : [];
      const start = (way: "guest" | "browser") =>
        startMeeting(deps, personId, ctx.orgId, ctx.channelId, {
          agentId: ctx.agentId,
          way,
          link,
          brief: typeof input.brief === "string" ? input.brief : "",
          fileIds: files,
        });
      try {
        const way = input.way === "guest" || input.way === "browser" ? input.way : null;
        const card = await start(way ?? "guest").catch((error) => {
          const other = !way && error instanceof ConflictError && error.code === "meeting.guest_off" && ways.browser;
          if (!other) throw error;
          return start("browser");
        });
        return {
          content:
            card.way === "guest"
              ? "You asked to join. A card here says when they let you in. Tell them in a few words that someone in the meeting has to admit you."
              : `Ready, but you aren't in the meeting yet: they open ${meetingPage(settings, card.meetingId)} in Chrome or Edge on a computer and present that tab in the meeting. Tell them so in a few words, with that address.`,
          data: { meetingId: card.meetingId, way: card.way },
        };
      } catch (error) {
        return refused(error);
      }
    },
  });
  const leave: ToolDefinition = {
    name: LEAVE_MEETING_TOOL,
    description: "Leave the outside meeting you are in from this conversation, when someone asks you to.",
    scope: "",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    describe: () => ({ title: "Leave the meeting" }),
    async execute(_input, ctx) {
      const meeting = await meetingIn(ctx.db, ctx.orgId, ctx.channelId, ctx.agentId);
      if (!meeting) return { content: "You aren't in an outside meeting from here now." };
      await endMeeting(deps, meeting.id, "asked_to_leave");
      return { content: "You left the meeting." };
    },
  };
  return {
    name: "meetings",
    async tools(ctx, run) {
      if (!settings) return [];
      if (await meetingIn(ctx.db, ctx.orgId, ctx.channelId, ctx.agentId)) return [leave];
      const ways = await meetingWays(deps, ctx.orgId);
      if (!ways.browser && ways.guest.length === 0) return [];
      const authority = await run?.authority;
      return [join(authority?.kind !== "person", ways.guest.length > 0)];
    },
  };
}

/** Whom the agent goes for: who asked, who approved it, or who answers for the routine it works in. */
const askedBy = async (ctx: ToolContext) =>
  ctx.approvedBy ?? accountablePerson(await runAuthorityById(ctx.db, ctx.orgId, ctx.runId));

function refused(error: unknown) {
  if (
    error instanceof ConflictError ||
    error instanceof ForbiddenError ||
    error instanceof ValidationError ||
    error instanceof NotFoundError
  ) {
    return { content: `${error.message} Say so in a few words.`, isError: true, data: { code: error.code } };
  }
  throw error;
}
