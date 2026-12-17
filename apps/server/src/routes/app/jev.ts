import {
  decryptCredential,
  isAgentesCloud,
  type JevKey,
  type JevKeyView,
  jevMonth,
  NotFoundError,
  pinnedOwner,
  requirePermission,
  ValidationError,
} from "@agenteschat/engine";
import { nanoUsdToUsd } from "@agenteschat/providers";
import { createRoute, z } from "@hono/zod-openapi";
import { apiError, errorResponse } from "../../http/errors";
import { type AppDeps, body, createAppRouter, errors, json, requireSession, security } from "./context";

const tags = ["System"];

const Jev = z
  .object({
    source: z.enum(["env", "settings"]).nullable().openapi({
      description:
        "`env`: `TYPESAFE_API_KEY`, or `JEV_PROVIDER` naming another server, read-only here. `settings`: chosen here. Null: none.",
    }),
    provider: z.enum(["typesafe", "cloudflare", "local"]).openapi({
      description:
        "Who answers Jev's questions (ADR 0314): TypeSafe's Jev, Cloudflare's Clef on Workers AI, or a server of the installation's own.",
    }),
    via: z.enum(["typesafe", "openrouter"]).nullable().openapi({
      description:
        "Who the key is from: Jev is called and paid through TypeSafe, or through OpenRouter with an OpenRouter key. Null: no key, or a saved one this server can't open.",
    }),
    hint: z.string().nullable().openapi({ description: "The key's last 4 characters. The key is never returned." }),
    server: z.string().nullable().openapi({
      description:
        "Where another provider answers: the Cloudflare account ID, or the server's address. Null on TypeSafe.",
    }),
    model: z.string().openapi({ description: "The decision model it asks for (`jev-latest`, `clef-flash`, `clef`…)." }),
    state: z.enum(["off", "ok", "invalid", "no_credit"]).openapi({
      description:
        "What its owner can fix: TypeSafe or OpenRouter refused the key, or its account is out of credit. Else `ok`.",
    }),
    month: z
      .object({ decisions: z.number().int(), costUsd: z.number() })
      .openapi({ description: "Jev's calls this month (UTC), every workspace on the server together." }),
  })
  .openapi("JevKey");

const ApiKey = z.union([
  z.object({
    apiKey: z.string().trim().min(8).max(512).openapi({
      description:
        "A TypeSafe key, or an OpenRouter key (`sk-or-…`), checked with a tiny Jev call before it is stored. Printable ASCII with no spaces, else 422 `jev_key_invalid` before any check, like a key that is refused.",
    }),
  }),
  z.object({
    orgId: z.uuid(),
    credentialId: z.uuid().openapi({
      description:
        "An OpenRouter key the workspace already has (Provider keys), copied as Jev's key. Needs `manage_credentials` there; 404 for a key that isn't the workspace's, is revoked or isn't OpenRouter's.",
    }),
  }),
  z.object({
    provider: z.literal("cloudflare"),
    accountId: z.string().trim().max(64).openapi({ description: "The Cloudflare account whose Workers AI runs Clef." }),
    apiToken: z.string().trim().min(8).max(512).openapi({ description: "A token with Workers AI read and edit." }),
    model: z
      .string()
      .trim()
      .max(64)
      .optional()
      .openapi({ description: "`clef-flash` by default, or `clef`, `clef-2`, `clef-omni`." }),
  }),
  z.object({
    provider: z.literal("local"),
    baseURL: z.string().trim().min(1).max(2048).openapi({
      description:
        "A server of the installation's own that answers `POST /v1/systemone` (Ollama: `http://localhost:11434`). Must answer one tiny call before it is stored, else 422 `jev_server_unreachable`.",
    }),
    model: z.string().trim().max(64).optional().openapi({ description: "The model it serves (`clef` by default)." }),
  }),
]);

/** Limits checking keys through this server, so it can't test keys in bulk. */
const WRITES = { limit: 10, windowMs: 60_000 };

const notFound = "404 for everyone but the installation's pinned owner (ADR 0073), and on agentes.chat itself.";
const tooMany = { 429: errorResponse("Too many tries (`rate_limited`)") };

/** The installation's Jev key (ADR 0073): only its pinned owner, and never on agentes.chat's own servers. */
export function jevRoutes(deps: AppDeps) {
  const { db, config } = deps;
  const app = createAppRouter(deps);
  app.use("/jev", requireSession(deps.auth));
  app.use("/jev/*", requireSession(deps.auth));

  const ownerOnly = async (userId: string): Promise<JevKey> => {
    const jev = deps.extras?.jevKey;
    if (!jev || isAgentesCloud(config.PUBLIC_URL) || (await pinnedOwner(db)) !== userId) throw new NotFoundError();
    return jev;
  };
  const allowed = async (userId: string) => (await deps.adapters.rateLimiter.consume(`jev:${userId}`, WRITES)).allowed;
  const withMonth = async (view: JevKeyView) => {
    const month = await jevMonth(db, view.provider);
    return { ...view, month: { decisions: month.decisions, costUsd: nanoUsdToUsd(month.costNanoUsd) } };
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/jev",
      tags,
      summary: "The installation's Jev key: where it comes from, its last 4 characters and its state",
      description: notFound,
      security,
      responses: { 200: json(Jev), 401: errors[401], 404: errors[404] },
    }),
    async (c) => {
      const jev = await ownerOnly(c.get("user").id);
      return c.json(await withMonth(await jev.view()), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/jev",
      tags,
      summary: "Choose who answers Jev's questions: a key, or another server",
      description: `${notFound} A TypeSafe key, an OpenRouter key (pasted, or the workspace's own) that calls the same Jev through OpenRouter, Cloudflare's Clef on Workers AI, or a server of the installation's own (ADR 0314). Each replaces the others. Checked first: a refused key or token is not stored (422 \`jev_key_invalid\`), nor a server that doesn't answer (422 \`jev_server_unreachable\`), nor an account ID, address or model that can't be one (422 \`jev_server_invalid\`). 409 \`jev_key_env\` while \`TYPESAFE_API_KEY\` or \`JEV_PROVIDER\` decides. Recorded in every workspace's audit log, with the key's last 4 characters.`,
      security,
      request: { body: body(ApiKey) },
      responses: {
        200: json(Jev),
        ...errors,
        422: errorResponse(
          "The key or token was refused, or can't be one (`jev_key_invalid`), or the server didn't answer (`jev_server_unreachable`), or a field can't be what it names (`jev_server_invalid`)",
        ),
        ...tooMany,
      },
    }),
    async (c) => {
      const user = c.get("user");
      const jev = await ownerOnly(user.id);
      if (!(await allowed(user.id))) return apiError(c, 429, "rate_limited", "Too many tries. Wait a minute.");
      const input = c.req.valid("json");
      let apiKey: string;
      let from: { orgId: string; credentialId: string } | undefined;
      if ("provider" in input) {
        try {
          return c.json(await withMonth(await jev.saveServer(input, user.id)), 200);
        } catch (error) {
          if (error instanceof ValidationError) return apiError(c, 422, error.code, error.message);
          throw error;
        }
      }
      if ("apiKey" in input) apiKey = input.apiKey;
      else {
        // The workspace's own OpenRouter key: its admins may already spend it, so its owner may hand it to Jev.
        await requirePermission(db, user.id, input.orgId, "manage_credentials");
        const keyWrappers = [deps.adapters.keyWrapper];
        const credential = await decryptCredential(db, keyWrappers, input.orgId, input.credentialId);
        if (credential?.provider !== "openrouter" || credential.options?.endpoint) throw new NotFoundError();
        apiKey = credential.apiKey;
        from = { orgId: input.orgId, credentialId: input.credentialId };
      }
      try {
        return c.json(await withMonth(await jev.save(apiKey, user.id, from)), 200);
      } catch (error) {
        if (error instanceof ValidationError && error.code === "jev_key_invalid") {
          return apiError(c, 422, error.code, error.message);
        }
        throw error;
      }
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/jev/check",
      tags,
      summary: "Check the Jev key again, with TypeSafe or OpenRouter",
      description: `${notFound} An answer that says nothing about the key (a limit, an outage) leaves its state as it was.`,
      security,
      responses: { 200: json(Jev), 401: errors[401], 404: errors[404], ...tooMany },
    }),
    async (c) => {
      const user = c.get("user");
      const jev = await ownerOnly(user.id);
      if (!(await allowed(user.id))) return apiError(c, 429, "rate_limited", "Too many tries. Wait a minute.");
      return c.json(await withMonth(await jev.check()), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/jev",
      tags,
      summary: "Remove the Jev key",
      description: `${notFound} 409 \`jev_key_env\` while \`TYPESAFE_API_KEY\` is set. Recorded in every workspace's audit log.`,
      security,
      responses: { 200: json(Jev), 401: errors[401], 404: errors[404], 409: errors[409] },
    }),
    async (c) => {
      const user = c.get("user");
      const jev = await ownerOnly(user.id);
      return c.json(await withMonth(await jev.remove(user.id)), 200);
    },
  );

  return app;
}
