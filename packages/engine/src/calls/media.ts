import { type MediaInput, VoiceServiceError } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import { ConflictError, ForbiddenError, ValidationError } from "../errors";
import { type CallsDeps, callFor, PERSON_PUBLISH, personName, personSeated } from "./calls";
import {
  MEETING_NAME,
  MEETING_PUBLISH,
  type MeetingRow,
  type MeetingsEngine,
  meetingAuth,
  meetingIdentity,
  meetingJoined,
  presentedMeeting,
} from "./meetings";
import { recorderAuth } from "./recordings";
import type { MediaRequest, MediaResponse } from "./types";

const { callMeetings, callParticipants } = schema;

/**
 * One step of a person's media session in an `sfu` call (ADR 0298): checked here (the call is live and the person is
 * in it or on the way), then handed to the voice service, which owns the media server and refuses any track outside this call.
 * `call.media_gone`: the service no longer knows the session, so the device opens a new one.
 */
export async function callMediaStep(
  deps: CallsDeps & Pick<MeetingsEngine, "meetings">,
  userId: string,
  orgId: string,
  callId: string,
  request: MediaRequest,
): Promise<MediaResponse> {
  const { call } = await callFor(deps, userId, orgId, callId);
  if (call.state !== "live") throw new ConflictError("This call has ended", "call.ended");
  const [me] = await deps.db
    .select({ state: callParticipants.state })
    .from(callParticipants)
    .where(and(eq(callParticipants.callId, call.id), eq(callParticipants.userId, userId)));
  // A join on its way (`joining`) takes its steps too: its first `open` is how it reaches the call.
  if (me?.state !== "in" && me?.state !== "joining") throw new ForbiddenError("You aren't in this call", "call.not_in");
  const answer = await mediaStep(deps, call, {
    identity: `u:${userId}`,
    name: await personName(deps.db, userId),
    publish: (await onlyWatches(deps, call, userId)) ? NOTHING : PERSON_PUBLISH,
    request,
  });
  if (answer.op === "open") await personSeated(deps, call, userId);
  return answer;
}

const NOTHING = { audio: false, video: false, screen: false } as const;

/**
 * Whether this person only watches the call: it is a meeting with people from outside, who would hear the agent answer
 * what is said to it here. The one person heard is who presents it from their browser: they are in that meeting too.
 */
async function onlyWatches(
  deps: CallsDeps & Pick<MeetingsEngine, "meetings">,
  call: { orgId: string; id: string },
  userId: string,
) {
  if (!deps.meetings) return false;
  const [meeting] = await deps.db
    .select({ way: callMeetings.way, byUserId: callMeetings.byUserId })
    .from(callMeetings)
    .where(and(eq(callMeetings.orgId, call.orgId), eq(callMeetings.callId, call.id)))
    .limit(1);
  return meeting !== undefined && !(meeting.way === "browser" && meeting.byUserId === userId);
}

/** A step of the meeting's own media session from the browser of who presents it (`browser`). */
export async function presenterMediaStep(
  deps: MeetingsEngine,
  userId: string,
  orgId: string,
  meetingId: string,
  request: MediaRequest,
): Promise<MediaResponse> {
  const { meeting, call } = await presentedMeeting(deps, userId, orgId, meetingId);
  const answer = await meetingStep(deps, call, meeting, request);
  // Its sound is opened only once the person said the agent is on everyone's screen: from here on it hears them.
  if (answer.op === "open") await meetingJoined(deps, meeting.id);
  return answer;
}

/** A step of the meeting's own media session from a guest's page, opened by its secret (`guest`). */
export async function guestMediaStep(deps: CallsDeps, token: string, request: MediaRequest): Promise<MediaResponse> {
  const { meeting, call } = await meetingAuth(deps, token);
  return meetingStep(deps, call, meeting, request);
}

const agentsOnly = <T extends { identity: string }>(list: T[]) => list.filter((x) => x.identity.startsWith("a:"));

/**
 * The meeting's session sends the meeting's sound and hears agents alone: what people of the workspace say in the call
 * never reaches the meeting, nor does who they are.
 */
async function meetingStep(
  deps: CallsDeps,
  call: { orgId: string; id: string },
  meeting: Pick<MeetingRow, "id">,
  request: MediaRequest,
): Promise<MediaResponse> {
  const { op } = request;
  if (op === "agent_camera" || (op === "subscribe" && agentsOnly(request.tracks).length !== request.tracks.length)) {
    throw new ForbiddenError("A meeting only hears its agent", "meeting.media");
  }
  const answer = await mediaStep(deps, call, {
    identity: meetingIdentity(meeting.id),
    name: MEETING_NAME,
    publish: MEETING_PUBLISH,
    request,
  });
  if (answer.op !== "open" && answer.op !== "state") return answer;
  return {
    ...answer,
    members: answer.members.filter((m) => m.startsWith("a:")),
    tracks: agentsOnly(answer.tracks),
    marks: Object.fromEntries(Object.entries(answer.marks ?? {}).filter(([who]) => who.startsWith("a:"))),
  };
}

/** The hidden recording view's media steps: receive-only, opened by the recording's secret while it is live. */
export async function recorderMediaStep(deps: CallsDeps, token: string, request: MediaRequest): Promise<MediaResponse> {
  const { recording, call } = await recorderAuth(deps, token);
  return await mediaStep(deps, call, {
    identity: `r:${recording.id}`,
    name: "",
    publish: { audio: false, video: false, screen: false },
    request,
  });
}

async function mediaStep(
  deps: CallsDeps,
  call: { orgId: string; id: string },
  input: MediaInput,
): Promise<MediaResponse> {
  try {
    return await deps.voice.media(call.orgId, call.id, input);
  } catch (error) {
    if (!(error instanceof VoiceServiceError)) throw error;
    if (error.status === 404) throw new ConflictError("The call's media was reset, reconnecting", "call.media_gone");
    if (error.code === "media_replaced") {
      throw new ConflictError("You joined this call from another device", "call.media_replaced");
    }
    if (error.code === "call_full") {
      throw new ConflictError("This call has as many people as it can take", "call.media_full");
    }
    if (error.status === 409) throw new ConflictError("Another media step is still running", "call.media_busy");
    if (error.status >= 400 && error.status < 500) {
      throw new ValidationError("The media server refused this step", "call.media_refused");
    }
    // The service or its media server failed (5xx) or is unreachable: `call.service_down`, the device rebuilds.
    throw error;
  }
}
