import { channelTopic, recorderTopic } from "@agenteschat/adapters";
import {
  type CallsEngine,
  guestMediaStep,
  MEETING_CHANGED,
  meetingAuth,
  meetingCard,
  meetingSession,
  NotFoundError,
} from "@agenteschat/engine";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import { apiError, issueParams } from "../http/errors";
import { CallMediaRequest } from "./app/call-schemas";
import type { AppDeps } from "./app/context";

const PING_MS = 15_000;
const SESSIONS = { limit: 30, windowMs: 60_000 };
const MEDIA_STEPS = { limit: 20, windowMs: 1000 };

const bearer = (c: Context) => /^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1] ?? "";

/**
 * The page a guest in an outside meeting plays into it (`/meeting/<id>` in the web app, opened by the voice service):
 * its own routes under `/api/meeting/v1`, opened only by the meeting's secret (`Authorization: Bearer`). Cookies open
 * nothing here, and the secret opens nothing else. It names nobody of the workspace but the agent, and stops working
 * once the meeting or its call ends.
 */
export function registerMeetingRoutes(api: OpenAPIHono, deps: AppDeps) {
  const engine = (): CallsEngine => {
    const calls = deps.extras?.calls;
    if (!calls) throw new NotFoundError("Calls aren't on for this server", "call.unavailable");
    return calls;
  };
  const allowed = async (key: string, token: string, limit: { limit: number; windowMs: number }) =>
    (await deps.adapters.rateLimiter.consume(`meeting-${key}:${token.slice(0, 36)}`, limit)).allowed;

  api.use("/meeting/v1/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });

  api.get("/meeting/v1/session", async (c) => {
    const token = bearer(c);
    if (!(await allowed("session", token, SESSIONS))) return apiError(c, 429, "rate_limited", "Slow down");
    return c.json(await meetingSession(engine(), token), 200);
  });

  api.post("/meeting/v1/media", async (c) => {
    const token = bearer(c);
    if (!(await allowed("media", token, MEDIA_STEPS))) return apiError(c, 429, "rate_limited", "Slow down");
    const parsed = CallMediaRequest.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return apiError(c, 400, "invalid_request", issue?.message ?? "Invalid request", issueParams(issue));
    }
    return c.json(await guestMediaStep(engine(), token, parsed.data), 200);
  });

  // `ready`, then `meeting` each time it changes (a file shown, its end), and `ended` last.
  api.get("/meeting/v1/events", async (c) => {
    const token = bearer(c);
    if (!(await allowed("session", token, SESSIONS))) return apiError(c, 429, "rate_limited", "Slow down");
    const { call } = await meetingAuth(engine(), token);
    return streamSSE(c, async (stream) => {
      const ended = Promise.withResolvers<void>();
      let written = Promise.resolve();
      const send = (event: string, data: unknown) => {
        written = written.then(() => stream.writeSSE({ event, data: JSON.stringify(data) })).catch(ended.resolve);
      };
      const end = () => {
        send("ended", {});
        void written.finally(ended.resolve);
      };
      const offMeeting = deps.adapters.pubsub.subscribe(recorderTopic(call.id), (e) => {
        if (e.type !== MEETING_CHANGED) return;
        send("meeting", e.meeting);
        if ((e.meeting as { state?: string }).state === "ended") end();
      });
      const offCall = deps.adapters.pubsub.subscribe(channelTopic(call.channelId), (e) => {
        if (e.type === "call.ended" && (e.call as { id?: string } | undefined)?.id === call.id) end();
      });
      const ping = setInterval(() => {
        written = written.then(() => stream.write(": ping\n\n")).then(() => {}, ended.resolve);
      }, PING_MS);
      stream.onAbort(ended.resolve);
      // Read again now that it listens: a change just before that is in it, and an end just before it isn't missed.
      const now = await meetingAuth(engine(), token).catch(() => null);
      if (now) send("ready", meetingCard(now.meeting));
      else end();
      await ended.promise;
      clearInterval(ping);
      offMeeting();
      offCall();
    });
  });
}
