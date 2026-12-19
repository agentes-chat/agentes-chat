import { charmRecordingTranscript, makeCharmRecordingTasks } from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { apiError, errorResponse } from "../../http/errors";
import { CallRecapCard } from "./call-schemas";
import { type AppDeps, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const tags = ["Charm"];
const RecordingParams = OrgParams.extend({ recordingId: z.uuid() });
const READS = { limit: 120, windowMs: 60_000 };
const ACTIONS = { limit: 60, windowMs: 60_000 };
const tooMany = { 429: errorResponse("Too many (`rate_limited`)") };

const RecordingLine = z
  .object({ startMs: z.number().int(), endMs: z.number().int(), text: z.string().max(20_000) })
  .openapi("CharmRecordingLine");
const RecordingTranscript = z.object({ items: z.array(RecordingLine).max(5_000) }).openapi("CharmRecordingTranscript");
/** The card a recording's minutes carry (`meta.charmRecap`): a call's recap card, named by its recording. */
const CharmRecapCard = CallRecapCard.omit({ callId: true })
  .extend({ recordingId: z.uuid(), summary: z.string().max(4000) })
  .openapi("CharmRecapCard");

/**
 * A Charm recording's minutes (ADR 0320): what was said, for whoever reads the DM they were posted in, and "Make
 * tasks" on them, as on a call's recap.
 */
export function charmRecordingRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const allowed = async (key: string, userId: string, limit: { limit: number; windowMs: number }) =>
    (await deps.adapters.rateLimiter.consume(`charm-rec:${key}:${userId}`, limit)).allowed;
  const slow = (c: Parameters<typeof apiError>[0]) => apiError(c, 429, "rate_limited", "Slow down");

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/charm-recordings/{recordingId}/transcript",
      tags,
      security,
      summary: "What a Charm recording heard, for someone who reads the conversation its minutes are in",
      request: { params: RecordingParams },
      responses: { 200: json(RecordingTranscript), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, recordingId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("read", user.id, READS))) return slow(c);
      return c.json({ items: await charmRecordingTranscript(deps.db, user.id, orgId, recordingId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/charm-recordings/{recordingId}/tasks",
      tags,
      security,
      summary: "Make a task of each action item on a recording's minutes (once)",
      description: "A second press, from any device, gets the card the first one made.",
      request: { params: RecordingParams },
      responses: { 200: json(CharmRecapCard), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, recordingId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("tasks", user.id, ACTIONS))) return slow(c);
      const card = await makeCharmRecordingTasks(
        { db: deps.db, pubsub: deps.adapters.pubsub },
        user.id,
        orgId,
        recordingId,
      );
      return c.json(card, 200);
    },
  );

  return app;
}
