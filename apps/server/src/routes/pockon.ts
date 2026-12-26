import {
  type AppPrincipal,
  answerFromPockon,
  appPrincipal,
  authenticateAppBearer,
  decideCardFromPockon,
  decideFromPockon,
  decideProposalFromPockon,
  lastWithPockon,
  linkPockon,
  POCKON_LIMITS,
  type PockonDeps,
  pockonAgents,
  sayFromPockon,
  stopFromPockon,
  touchGrant,
  unlinkPockon,
} from "@agenteschat/engine";
import { OpenAPIHono, z } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import { apiError, domainErrorResponse } from "../http/errors";
import type { AppDeps } from "./app/context";

type Env = { Variables: { person: AppPrincipal } };

const Link = z.object({
  events: z.object({ url: z.url(), secret: z.string().startsWith("whsec_").max(200) }).nullable(),
});
const Ask = z.object({
  gadget: z.object({ id: z.string().min(1).max(100), name: z.string().max(100) }),
  data: z.discriminatedUnion("op", [
    z.object({ op: z.literal("agents") }),
    z.object({
      op: z.literal("say"),
      agent: z.uuid(),
      text: z.string().max(POCKON_LIMITS.text),
      key: z.string().min(1).max(40),
    }),
    z.object({ op: z.literal("decide"), id: z.uuid(), yes: z.boolean() }),
    z.object({ op: z.literal("create"), id: z.uuid(), yes: z.boolean() }),
    z.object({
      op: z.literal("answer"),
      id: z.uuid(),
      answers: z
        .array(
          z.object({
            pick: z.number().int().min(0).max(20).optional(),
            text: z.string().max(POCKON_LIMITS.text).optional(),
          }),
        )
        .min(1)
        .max(10),
    }),
    z.object({ op: z.literal("card"), id: z.uuid(), yes: z.boolean() }),
    z.object({ op: z.literal("last"), agent: z.uuid() }),
    z.object({ op: z.literal("stop"), agent: z.uuid() }),
  ]),
});

/** How often one connection may ask: a person talking, never a loop. */
const RATE = { limit: 60, windowMs: 60_000 };

/**
 * `/api/pockon` (ADR 0341): what a Pockon service asks for the person who connected it, with the bearer token of
 * their grant (ADR 0119), never a cookie. PUT connects, DELETE disconnects, POST passes on what the plugin asked, and
 * GET tells who speaks, so the person can pick a voice for each agent.
 */
export function registerPockon(api: OpenAPIHono, deps: AppDeps) {
  const pockon: PockonDeps = {
    db: deps.db,
    pubsub: deps.adapters.pubsub,
    keyWrappers: [deps.adapters.keyWrapper],
    judge: deps.extras?.context?.judge,
    talker: deps.extras?.talker,
    gifs: deps.adapters.gifs,
    gateway: deps.extras?.context?.gateway,
    resolveHost: deps.extras?.resolveHost,
    artifacts: deps.extras?.artifacts,
    wake: deps.wakeWorkers,
  };
  const r = new OpenAPIHono<Env>();
  r.use("*", bodyLimit({ maxSize: 16 * 1024, onError: (c) => apiError(c, 413, "too_large", "Body too large") }));
  r.use("*", async (c, next) => {
    const row = await authenticateAppBearer(deps.db, c.req.header("authorization"));
    if (row) {
      const { allowed } = await deps.adapters.rateLimiter.consume(`pockon:${row.grant.id}`, RATE);
      if (!allowed) return apiError(c, 429, "rate_limited", "Too many requests");
    }
    const person = row && (await appPrincipal(deps.db, row));
    if (!person) {
      c.header("www-authenticate", 'Bearer error="invalid_token"');
      return apiError(c, 401, "unauthorized", "Connect again");
    }
    if (person.refusal && c.req.method !== "DELETE") return apiError(c, 403, "forbidden", person.refusal);
    c.set("person", person);
    await touchGrant(deps.db, person.grantId);
    await next();
  });
  r.onError((error, c) => {
    const known = domainErrorResponse(error, c);
    if (known) return known;
    deps.log?.error("pockon request failed", { error });
    return apiError(c, 500, "internal_error", "Something went wrong in agentes.chat. Try again in a moment.");
  });

  r.put("/", async (c) => {
    const body = Link.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return apiError(c, 400, "invalid", "Invalid request");
    const { events } = body.data;
    if (events) await linkPockon(pockon, c.get("person"), events);
    else await unlinkPockon(deps.db, c.get("person"));
    return c.body(null, 204);
  });
  r.delete("/", async (c) => {
    await unlinkPockon(deps.db, c.get("person"));
    return c.body(null, 204);
  });
  r.get("/", async (c) => {
    const { agents } = await pockonAgents(deps.db, c.get("person"));
    return c.json({ speakers: agents.map(({ id, name }) => ({ id, name })) });
  });
  r.post("/", async (c) => {
    const body = Ask.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return apiError(c, 400, "invalid", "Invalid request");
    const { gadget, data } = body.data;
    const person = c.get("person");
    if (data.op === "agents") return c.json(await pockonAgents(deps.db, person));
    if (data.op === "say") return c.json(await sayFromPockon(pockon, person, gadget, data));
    if (data.op === "create") return c.json(await decideProposalFromPockon(pockon, person, data.id, data.yes));
    if (data.op === "answer") return c.json(await answerFromPockon(pockon, person, gadget, data.id, data.answers));
    if (data.op === "card") return c.json(await decideCardFromPockon(pockon, person, data.id, data.yes));
    if (data.op === "last") return c.json(await lastWithPockon(pockon, person, data.agent));
    if (data.op === "stop") return c.json(await stopFromPockon(pockon, person, data.agent));
    return c.json(await decideFromPockon(pockon, person, data.id, data.yes));
  });
  api.route("/pockon", r);
}
