import {
  type CallsEngine,
  ConflictError,
  getMeeting,
  leaveMeeting,
  MEETING_BRIEF_CHARS,
  MEETING_FILES,
  type MeetingsEngine,
  meetingWays,
  presenterMediaStep,
  showMeetingFile,
  startMeeting,
} from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { apiError, errorResponse } from "../../http/errors";
import { CallMediaRequest, CallMediaResponse } from "./call-schemas";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const tags = ["Meetings"];
const MeetingParams = OrgParams.extend({ meetingId: z.uuid() });
const Platform = z.enum(["meet", "teams", "zoom"]);
const Way = z.enum(["browser", "guest"]);
const Iso = z.string().max(40);

export const MEETING_REASONS = [
  "not_admitted",
  "refused_by_host",
  "refused_by_platform",
  "sign_in_needed",
  "check_needed",
  "bots_blocked",
  "removed",
  "meeting_ended",
  "asked_to_leave",
  "alone",
  "time_limit",
  "lost",
  "page_changed",
  "left",
] as const;
export const MEETING_STATES = ["starting", "waiting", "in", "ended"] as const;

export const CallMeeting = z
  .object({
    v: z.literal(1),
    meetingId: z.uuid(),
    callId: z.uuid(),
    agentId: z.uuid(),
    byUserId: z.string().max(64).nullable(),
    way: Way,
    platform: Platform.nullable(),
    state: z.enum(MEETING_STATES),
    reason: z.enum(MEETING_REASONS).nullable().openapi({ description: "Why it ended; null until then." }),
    shownFileId: z.uuid().nullable().openapi({ description: "The file people in the meeting see now." }),
    keepTranscript: z.boolean(),
    startedAt: Iso,
    joinedAt: Iso.nullable().openapi({ description: "When the agent got in and could hear the meeting." }),
    endedAt: Iso.nullable(),
  })
  .openapi("CallMeeting", {
    description:
      "An agent in a meeting held elsewhere. Its card's message carries this as `meta.callMeeting`, replaced by each `call_meeting.updated` event. Never the meeting's address or what the agent was told.",
  });

const MeetingWays = z
  .object({
    browser: z.boolean().openapi({ description: "A person may present an agent from their own browser." }),
    guest: z.array(Platform).openapi({ description: "Where an agent may ask to join as a guest." }),
  })
  .openapi("MeetingWays");

const MeetingStart = z
  .object({
    agentId: z.uuid(),
    way: Way,
    link: z.string().max(2000).optional().openapi({ description: "Needed for `guest`." }),
    brief: z.string().max(MEETING_BRIEF_CHARS).optional().openapi({
      description:
        "What the agent is told of the meeting: with its files, all it knows there. People there may hear it.",
    }),
    fileIds: z.array(z.uuid()).max(MEETING_FILES).optional(),
    keepTranscript: z.boolean().optional(),
  })
  .openapi("MeetingStart");

const STARTS = { limit: 10, windowMs: 60_000 };
const ACTIONS = { limit: 60, windowMs: 60_000 };
const READS = { limit: 120, windowMs: 60_000 };
/** The same as a person's own media steps. */
const MEDIA_STEPS = { limit: 20, windowMs: 1000 };
const tooMany = { 429: errorResponse("Too many (`rate_limited`)") };

/**
 * Agents in meetings held elsewhere (Google Meet, Teams, Zoom): one agent a meeting, as a call of its own in the
 * conversation. Off (409 `meeting.off`) while this server or its voice service offers no way in.
 */
export function meetingRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const engine = (): MeetingsEngine => {
    const calls: CallsEngine | undefined = deps.extras?.calls;
    if (!calls) throw new ConflictError("Agents can't join outside meetings on this server yet.", "meeting.off");
    return calls;
  };
  const allowed = async (key: string, userId: string, limit: { limit: number; windowMs: number }) =>
    (await deps.adapters.rateLimiter.consume(`meetings:${key}:${userId}`, limit)).allowed;
  const slow = (c: Parameters<typeof apiError>[0]) => apiError(c, 429, "rate_limited", "Slow down");

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/meetings/ways",
      tags,
      security,
      summary: "How an agent can join an outside meeting here now",
      request: { params: OrgParams },
      responses: { 200: json(MeetingWays), ...errors, ...tooMany },
    }),
    async (c) => {
      if (!(await allowed("read", c.get("user").id, READS))) return slow(c);
      const calls: CallsEngine | undefined = deps.extras?.calls;
      const ways = calls ? await meetingWays(calls, c.req.valid("param").orgId) : { browser: false, guest: [] };
      return c.json(ways, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/channels/{channelId}/meetings",
      tags,
      security,
      summary: "Bring an agent to an outside meeting",
      description:
        "Needs `bring_agents_out` (403 `meeting.forbidden`). 400 `meeting.link`: not a Google Meet, Teams or Zoom " +
        "meeting. 409: `meeting.off`, `meeting.browser_off`, `meeting.guest_off` (not as a guest there: present it from " +
        "a browser), `meeting.already_there`, `meeting.guest_busy`, `meeting.call_live` (a call is on in this " +
        "conversation), `meeting.voice_capped`, `meeting.busy`.",
      request: { params: OrgParams.extend({ channelId: z.uuid() }), body: body(MeetingStart) },
      responses: { 201: json(CallMeeting), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("start", user.id, STARTS))) return slow(c);
      return c.json(await startMeeting(engine(), user.id, orgId, channelId, c.req.valid("json")), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/meetings/{meetingId}",
      tags,
      security,
      summary: "An agent's outside meeting, for who reads its conversation",
      request: { params: MeetingParams },
      responses: { 200: json(CallMeeting), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, meetingId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("read", user.id, READS))) return slow(c);
      return c.json(await getMeeting(engine(), user.id, orgId, meetingId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/meetings/{meetingId}/leave",
      tags,
      security,
      summary: "Take the agent out of the meeting (safe twice)",
      request: { params: MeetingParams },
      responses: { 200: json(CallMeeting), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, meetingId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("act", user.id, ACTIONS))) return slow(c);
      return c.json(await leaveMeeting(engine(), user.id, orgId, meetingId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/meetings/{meetingId}/file",
      tags,
      security,
      summary: "Show one file to everyone in the meeting, or stop showing it",
      description:
        "The person's yes for that file in that meeting. Only who could give it a public link may (403 " +
        "`artifact.sharing_forbidden`); only a document, spreadsheet, slides or canvas (400 `meeting.file_kind`).",
      request: { params: MeetingParams, body: body(z.object({ fileId: z.uuid().nullable() })) },
      responses: { 200: json(CallMeeting), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, meetingId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("act", user.id, ACTIONS))) return slow(c);
      const { fileId } = c.req.valid("json");
      return c.json(await showMeetingFile(engine(), user.id, orgId, meetingId, fileId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/meetings/{meetingId}/media/steps",
      tags,
      security,
      summary: "A step of the meeting's own media session, from who presents it in their browser",
      description:
        "It sends the meeting's sound (`mic`) and hears agents only. Opening it marks the agent as in the meeting. The " +
        "presenter's own microphone is their own session, as in any call.",
      request: { params: MeetingParams, body: body(CallMediaRequest) },
      responses: { 200: json(CallMediaResponse), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, meetingId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed(`steps:${meetingId}`, user.id, MEDIA_STEPS))) return slow(c);
      return c.json(await presenterMediaStep(engine(), user.id, orgId, meetingId, c.req.valid("json")), 200);
    },
  );

  return app;
}
