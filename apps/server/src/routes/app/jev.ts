import {
  allowsPrivateEndpoints,
  cloudflareAccountOf,
  decryptCredential,
  isAgentesCloud,
  JEV_PROVIDERS,
  type JevKey,
  type JevKeyView,
  type JevTarget,
  jevMonth,
  jevTargetOf,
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

const Provider = z.enum(JEV_PROVIDERS as [JevTarget["provider"], ...JevTarget["provider"][]]).openapi({
  description:
    "Who serves Jev's decisions (ADR 0073 §11): TypeSafe, OpenRouter, OpenCode Zen (`opencode`), OpenCode Go (`opencode-go`), Command Code, Cloudflare's Workers AI, or an address that speaks TypeSafe's System One API (`other`).",
});
const ModelId = z.string().trim().min(1).max(200);

const Target = z
  .object({
    provider: Provider,
    baseURL: z.string().nullable().openapi({ description: "The address typed for `other`. Null for the others." }),
    accountId: z.string().nullable().openapi({ description: "Cloudflare's account id, for `cloudflare`." }),
    model: z
      .string()
      .nullable()
      .openapi({ description: "The decision model. Null: Jev's default (TypeSafe, OpenRouter)." }),
    visionModel: z
      .string()
      .nullable()
      .openapi({ description: "The model for screenshots. Null: Jev's on TypeSafe and OpenRouter, none elsewhere." }),
    inputPrice: z
      .number()
      .nullable()
      .openapi({ description: "US$ per million input tokens, when the provider reports no cost. Null: unpriced." }),
  })
  .openapi("JevTarget");

/** The target as the owner sees it: Cloudflare's address as its account id. */
const targetView = (t: JevTarget | null) =>
  t && {
    provider: t.provider,
    baseURL: t.provider === "other" ? t.baseURL : null,
    accountId: cloudflareAccountOf(t),
    model: t.model,
    visionModel: t.visionModel,
    inputPrice: t.inputPrice,
  };

/** Who serves it, as typed: checked by `jevTargetOf`. */
const TargetInput = {
  provider: Provider.optional(),
  baseURL: z.string().trim().max(500).nullish(),
  accountId: z.string().trim().max(64).nullish(),
  model: ModelId.nullish(),
  visionModel: ModelId.nullish(),
  inputPrice: z.number().min(0).max(1000).nullish(),
};

const Jev = z
  .object({
    source: z
      .enum(["env", "settings"])
      .nullable()
      .openapi({ description: "`env`: `TYPESAFE_API_KEY`, read-only here. `settings`: added here. Null: none." }),
    via: z.enum(["typesafe", "openrouter"]).nullable().openapi({
      description:
        "Who the key is from: Jev is called and paid through TypeSafe, or through OpenRouter with an OpenRouter key. Null: no key, or a saved one this server can't open.",
    }),
    hint: z.string().nullable().openapi({ description: "The key's last 4 characters. The key is never returned." }),
    state: z.enum(["off", "ok", "invalid", "no_credit"]).openapi({
      description:
        "What its owner can fix: TypeSafe or OpenRouter refused the key, or its account is out of credit. Else `ok`.",
    }),
    month: z
      .object({ decisions: z.number().int(), costUsd: z.number() })
      .openapi({ description: "Jev's calls this month (UTC), every workspace on the server together." }),
    target: Target.nullable().openapi({ description: "Where its calls go and with which model. Null: no key." }),
  })
  .openapi("JevKey");

const ModelList = z
  .object({
    models: z.array(
      z.object({
        id: z.string(),
        label: z.string().optional(),
        images: z.boolean().optional(),
        inputPrice: z.number().optional(),
      }),
    ),
    listed: z.boolean().openapi({ description: "False: the provider lists no decision models here; the id is typed." }),
    status: z.number().int().optional().openapi({ description: "What the provider answered when its list failed." }),
  })
  .openapi("JevModelList");

const ApiKey = z.union([
  z.object({
    apiKey: z.string().trim().min(8).max(512).openapi({
      description:
        "A TypeSafe key, or an OpenRouter key (`sk-or-…`), or the key of the `provider` named, checked with a tiny Jev call before it is stored. Printable ASCII with no spaces, else 422 `jev_key_invalid` before any check, like a key that is refused.",
    }),
    ...TargetInput,
  }),
  z.object({
    orgId: z.uuid(),
    credentialId: z.uuid().openapi({
      description:
        "An OpenRouter key the workspace already has (Provider keys), copied as Jev's key. Needs `manage_credentials` there; 404 for a key that isn't the workspace's, is revoked or isn't OpenRouter's.",
    }),
    model: ModelId.nullish(),
    visionModel: ModelId.nullish(),
  }),
]);

const Models = z.object({
  model: ModelId.nullable(),
  visionModel: ModelId.nullable(),
  inputPrice: z.number().min(0).max(1000).nullable(),
});

const ListInput = z.object({
  provider: Provider,
  baseURL: z.string().trim().max(500).nullish(),
  accountId: z.string().trim().max(64).nullish(),
  apiKey: z.string().trim().min(8).max(512).optional().openapi({
    description: "The key typed. Absent: the saved one, only for the provider and address it is saved for.",
  }),
});

/** Limits checking keys through this server, so it can't test keys in bulk. */
const WRITES = { limit: 10, windowMs: 60_000 };
/** Model lists read while choosing a provider. */
const LISTS = { limit: 30, windowMs: 60_000 };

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
    const month = await jevMonth(db);
    return {
      ...view,
      target: targetView(view.target),
      month: { decisions: month.decisions, costUsd: nanoUsdToUsd(month.costNanoUsd) },
    };
  };
  const net = () => ({ allowPrivate: allowsPrivateEndpoints(config) });
  /** A refusal the owner can fix, in the API's words: a bad address, model or price, or a model the provider refused. */
  const refusals = new Set([
    "jev_key_invalid",
    "jev_endpoint_invalid",
    "jev_model_invalid",
    "jev_price_invalid",
    "jev_provider_invalid",
    "jev_model_refused",
  ]);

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
      summary: "Add or replace the Jev key",
      description: `${notFound} A TypeSafe key, or an OpenRouter key (pasted, or the workspace's own) that calls the same Jev through OpenRouter. Checked first: a refused key is not stored (422 \`jev_key_invalid\`). 409 \`jev_key_env\` while \`TYPESAFE_API_KEY\` is set. Recorded in every workspace's audit log, with the key's last 4 characters.`,
      security,
      request: { body: body(ApiKey) },
      responses: {
        200: json(Jev),
        ...errors,
        422: errorResponse("TypeSafe or OpenRouter refused the key, or it can't be one (`jev_key_invalid`)"),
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
      let target: JevTarget | undefined;
      try {
        if ("apiKey" in input) {
          apiKey = input.apiKey;
          // A provider named (§11); without one, the key's prefix says, as before.
          if (input.provider) target = await jevTargetOf({ ...input, provider: input.provider }, net());
        } else {
          // The workspace's own OpenRouter key: its admins may already spend it, so its owner may hand it to Jev.
          await requirePermission(db, user.id, input.orgId, "manage_credentials");
          const keyWrappers = [deps.adapters.keyWrapper, ...deps.adapters.legacyKeyWrappers];
          const credential = await decryptCredential(db, keyWrappers, input.orgId, input.credentialId);
          if (credential?.provider !== "openrouter" || credential.options?.endpoint) throw new NotFoundError();
          apiKey = credential.apiKey;
          from = { orgId: input.orgId, credentialId: input.credentialId };
          if (input.model || input.visionModel)
            target = await jevTargetOf(
              { provider: "openrouter", model: input.model, visionModel: input.visionModel },
              net(),
            );
        }
        return c.json(await withMonth(await jev.save(apiKey, user.id, from, target)), 200);
      } catch (error) {
        if (error instanceof ValidationError && error.code && refusals.has(error.code)) {
          return apiError(c, 422, error.code, error.message);
        }
        throw error;
      }
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/jev/models",
      tags,
      summary: "Change Jev's models on the same key and provider",
      description: `${notFound} Checked with one call first: a model the provider refuses isn't stored (422 \`jev_model_refused\`). 409 \`jev_key_env\` while \`TYPESAFE_API_KEY\` is set, \`jev_key_none\` without a key.`,
      security,
      request: { body: body(Models) },
      responses: {
        200: json(Jev),
        ...errors,
        422: errorResponse("A model the provider refused, or that can't be one"),
        ...tooMany,
      },
    }),
    async (c) => {
      const user = c.get("user");
      const jev = await ownerOnly(user.id);
      if (!(await allowed(user.id))) return apiError(c, 429, "rate_limited", "Too many tries. Wait a minute.");
      const input = c.req.valid("json");
      try {
        const current = (await jev.view()).target;
        const checked = await jevTargetOf(
          {
            ...input,
            provider: current?.provider ?? "typesafe",
            baseURL: current?.baseURL ?? null,
            accountId: current ? cloudflareAccountOf(current) : null,
          },
          net(),
        );
        return c.json(await withMonth(await jev.setModels(user.id, checked)), 200);
      } catch (error) {
        if (error instanceof ValidationError && error.code && refusals.has(error.code)) {
          return apiError(c, 422, error.code, error.message);
        }
        throw error;
      }
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/jev/models/list",
      tags,
      summary: "The decision models a provider offers for Jev",
      description: `${notFound} Read from the provider's own list (OpenCode's and OpenRouter's need no key). \`listed\` false: it lists none here, and the id is typed.`,
      security,
      request: { body: body(ListInput) },
      responses: { 200: json(ModelList), ...errors, 422: errorResponse("An address that can't be one"), ...tooMany },
    }),
    async (c) => {
      const user = c.get("user");
      const jev = await ownerOnly(user.id);
      // Lists are read as the owner picks a provider: a budget of their own, apart from saving keys.
      if (!(await deps.adapters.rateLimiter.consume(`jev-list:${user.id}`, LISTS)).allowed)
        return apiError(c, 429, "rate_limited", "Too many tries. Wait a minute.");
      const input = c.req.valid("json");
      try {
        const target = await jevTargetOf(input, net(), { listing: true });
        return c.json(await jev.models(target, input.apiKey), 200);
      } catch (error) {
        if (error instanceof ValidationError && error.code && refusals.has(error.code)) {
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
