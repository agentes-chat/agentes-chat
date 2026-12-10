import {
  activateJevProvider,
  checkJevProvider,
  isAgentesCloud,
  type JevProviderView,
  listJevProviders,
  NotFoundError,
  pinnedOwner,
  removeJevProvider,
  saveJevProvider,
  ValidationError,
} from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { apiError, errorResponse } from "../../http/errors";
import { type AppDeps, body, createAppRouter, errors, json, requireSession, security } from "./context";

const tags = ["System"];

/**
 * A third-party provider that speaks TypeSafe's `/v1/systemone` protocol (ADR 0295): Laya's own `laya-serve`,
 * LiteLLM's route, or any other server that answers the same shapes. The installation's owner adds one in
 * Settings; every workspace on the server is then decided by it.
 *
 * Only the installation's pinned owner, and never on agentes.chat's own servers (ADR 0073 §8).
 */
const Provider = z
  .object({
    name: z.string().trim().min(1).max(60).openapi({
      description: 'Its name in Settings: "Laya (local)", "LiteLLM".',
    }),
    baseUrl: z.string().trim().min(1).max(500).openapi({
      description:
        'Where it is: "http://127.0.0.1:8000", "https://decision.internal". "/v1/systemone" is appended to it.',
    }),
    model: z.string().trim().min(1).max(200).openapi({
      description:
        'The model it answers with, sent as the request\'s `model`: "multilingual", "english", "typed-decisions" for Laya.',
    }),
    hasKey: z.boolean().openapi({ description: "Whether it wants a key." }),
    keyHint: z.string().nullable().openapi({
      description: "Its key's last 4 characters. The key itself is never returned.",
    }),
    active: z.boolean().openapi({ description: "Whether Jev is called on this one. One at a time." }),
  })
  .openapi("JevProvider");

const Providers = z.array(Provider).openapi("JevProviders");

/**
 * A provider's own reading: how its last call went, the same words as a Jev key's (`jev-key.ts`). `unchecked` is a
 * call that said nothing about the key (the request's own fault), `invalid` a key it refuses, `down` an address that
 * doesn't answer.
 */
const ProviderCheck = Provider.extend({
  state: z.enum(["unchecked", "ok", "invalid", "no_credit", "rate_limited", "down"]).openapi({
    description: "What the last call said: `ok` answers, `invalid` refuses the key, `down` doesn't answer.",
  }),
}).openapi("JevProviderCheck");

const ProviderInput = z.object({
  name: z.string().trim().min(1).max(60),
  baseUrl: z.string().trim().min(1).max(500),
  model: z.string().trim().min(1).max(200),
  apiKey: z.string().trim().max(512).optional().openapi({
    description:
      "Its key, when it wants one (Laya's own server does not). Leave it out to keep the key it has now; send an empty one to remove it.",
  }),
});

/** Limits checking providers through this server, so it can't test them in bulk. */
const WRITES = { limit: 10, windowMs: 60_000 };

const notFound = "404 for everyone but the installation's pinned owner (ADR 0073), and on agentes.chat itself.";
const tooMany = { 429: errorResponse("Too many tries (`rate_limited`)") };

/** The installation's Jev providers: the third-party servers that speak the systemone protocol (ADR 0295). */
export function jevProviderRoutes(deps: AppDeps) {
  const { db, config } = deps;
  const app = createAppRouter(deps);
  app.use("/jev/providers", requireSession(deps.auth));
  app.use("/jev/providers/*", requireSession(deps.auth));

  const ownerOnly = async (userId: string) => {
    if (isAgentesCloud(config.PUBLIC_URL) || (await pinnedOwner(db)) !== userId) throw new NotFoundError();
  };
  const allowed = async (userId: string) =>
    (await deps.adapters.rateLimiter.consume(`jev-provider:${userId}`, WRITES)).allowed;
  const keyWrappers = [deps.adapters.keyWrapper, ...deps.adapters.legacyKeyWrappers];
  const view = (p: {
    name: string;
    baseUrl: string;
    model: string;
    hasKey: boolean;
    keyHint: string | null;
    active: boolean;
  }): JevProviderView => ({
    name: p.name,
    baseUrl: p.baseUrl,
    model: p.model,
    hasKey: p.hasKey,
    keyHint: p.keyHint,
    active: p.active,
  });

  app.openapi(
    createRoute({
      method: "get",
      path: "/jev/providers",
      tags,
      summary: "The third-party providers that speak the systemone protocol",
      description: notFound,
      security,
      responses: { 200: json(Providers), 401: errors[401], 404: errors[404] },
    }),
    async (c) => {
      await ownerOnly(c.get("user").id);
      const providers = await listJevProviders(db, keyWrappers);
      return c.json(providers.map(view), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/jev/providers",
      tags,
      summary: "Add or replace a provider, and call Jev on it",
      description: `${notFound} Its key is sealed like every other secret and never returned; leave it out to keep the key it has now, or send an empty one for a provider that wants none. Recorded in every workspace's audit log.`,
      security,
      request: { body: body(ProviderInput) },
      responses: {
        200: json(Provider),
        ...errors,
        422: errorResponse("The address, the model or the key isn't right (`jev_provider_invalid`)"),
        ...tooMany,
      },
    }),
    async (c) => {
      const user = c.get("user").id;
      await ownerOnly(user);
      if (!(await allowed(user))) return apiError(c, 429, "rate_limited", "Too many tries. Wait a minute.");
      const input = c.req.valid("json");
      try {
        const provider = await saveJevProvider({
          db,
          keyWrapper: deps.adapters.keyWrapper,
          keyWrappers,
          name: input.name,
          baseUrl: input.baseUrl,
          model: input.model,
          apiKey: input.apiKey,
          actor: { type: "person", id: user },
        });
        return c.json(view(provider), 200);
      } catch (error) {
        // An address, a model or a key that isn't right is said under the field that was wrong.
        if (error instanceof ValidationError && error.code === "jev_provider_invalid") {
          return apiError(c, 422, error.code, error.message);
        }
        throw error;
      }
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/jev/providers/:name/activate",
      tags,
      summary: "Call Jev on this provider",
      description: `${notFound} One at a time: the one that was active stops being it.`,
      security,
      request: { params: z.object({ name: z.string().min(1).max(60) }) },
      responses: { 200: json(Provider), 401: errors[401], 404: errors[404], ...tooMany },
    }),
    async (c) => {
      const user = c.get("user").id;
      await ownerOnly(user);
      if (!(await allowed(user))) return apiError(c, 429, "rate_limited", "Too many tries. Wait a minute.");
      const provider = await activateJevProvider({
        db,
        name: c.req.valid("param").name,
        actor: { type: "person", id: user },
      });
      return c.json(provider, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/jev/providers/:name/check",
      tags,
      summary: "Check that the provider answers and accepts its key",
      description: `${notFound} A tiny real call (about 50 tokens). An answer that says nothing about the key leaves its state as it was.`,
      security,
      request: { params: z.object({ name: z.string().min(1).max(60) }) },
      responses: { 200: json(ProviderCheck), 401: errors[401], 404: errors[404], ...tooMany },
    }),
    async (c) => {
      const user = c.get("user").id;
      await ownerOnly(user);
      if (!(await allowed(user))) return apiError(c, 429, "rate_limited", "Too many tries. Wait a minute.");
      const name = c.req.valid("param").name;
      const providers = await listJevProviders(db, keyWrappers);
      const provider = providers.find((p) => p.name === name);
      if (!provider) throw new NotFoundError();
      // The same fetch Jev's own calls go out with, so a test's fake provider answers here too.
      const state = await checkJevProvider(provider, { fetch: deps.extras?.jevFetch });
      return c.json({ ...view(provider), state }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/jev/providers/:name",
      tags,
      summary: "Remove a provider",
      description: `${notFound} The active one goes too: Jev falls back to TypeSafe. Recorded in every workspace's audit log.`,
      security,
      request: { params: z.object({ name: z.string().min(1).max(60) }) },
      responses: { 200: json(Providers), 401: errors[401], 404: errors[404], ...tooMany },
    }),
    async (c) => {
      const user = c.get("user").id;
      await ownerOnly(user);
      if (!(await allowed(user))) return apiError(c, 429, "rate_limited", "Too many tries. Wait a minute.");
      await removeJevProvider({
        db,
        name: c.req.valid("param").name,
        actor: { type: "person", id: user },
      });
      const providers = await listJevProviders(db, keyWrappers);
      return c.json(providers.map(view), 200);
    },
  );

  return app;
}
