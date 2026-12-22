import {
  CUSTOM_EMOJI_LIMITS,
  createCustomEmoji,
  customEmojiFile,
  decodeZipBase64,
  deleteCustomEmoji,
  importCustomEmojiZip,
  listCustomEmoji,
  renameCustomEmoji,
} from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { apiError, errorResponse } from "../../http/errors";
import { imageFile } from "../../http/image-file";
import {
  type AppDeps,
  body,
  createAppRouter,
  errors,
  json,
  noContent,
  OrgParams,
  requireSession,
  security,
} from "./context";

const tags = ["Chat"];

/** A picture of `maxBytes` as base64, and a little room. */
const IMAGE_BASE64_CHARS = Math.ceil(CUSTOM_EMOJI_LIMITS.maxBytes / 3) * 4 + 1024;
/** A zip of `zipBytes` as base64: what the import's body may carry (`body-limit.ts` gives it the room). */
export const CUSTOM_EMOJI_ZIP_BASE64_CHARS = Math.ceil(CUSTOM_EMOJI_LIMITS.zipBytes / 3) * 4;
/** Single adds one admin may make: a whole set by hand fits, a script filling the store doesn't. */
const ADDS_PER_PERSON = { limit: 300, windowMs: 60 * 60_000 };
/** Zip imports one admin may make. */
const IMPORTS_PER_PERSON = { limit: 10, windowMs: 60 * 60_000 };

const CustomEmoji = z
  .object({
    id: z.uuid(),
    name: z.string().openapi({ description: "Written `:name:` in words and stored so as a reaction." }),
    url: z.string().openapi({
      description:
        "The picture (`/api/app/organizations/{orgId}/custom-emoji/files/{file}`): the target's for an alias.",
    }),
    animated: z.boolean(),
    aliasOf: z.string().nullable().openapi({ description: "The name it is an alias of; null for a picture." }),
  })
  .openapi("CustomEmoji");

const EmojiParams = OrgParams.extend({ emojiId: z.uuid().openapi({ param: { name: "emojiId", in: "path" } }) });

const ImportItem = z
  .object({
    file: z.string(),
    name: z.string().nullable(),
    status: z.enum(["created", "skipped", "error"]),
    code: z.string().optional(),
    alias: z.literal(true).optional(),
  })
  .openapi("CustomEmojiImportItem");

/**
 * A workspace's own emoji (ADR 0329): the list for every member, adding, renaming, deleting and a zip import for its
 * admins (`configure`), and each picture through the server with the session, cached for good (its name is a hash).
 */
export function customEmojiRoutes(deps: AppDeps) {
  const { db, adapters } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const store = () => ({ db, blobs: adapters.platformBlobs, pubsub: adapters.pubsub });

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/custom-emoji",
      tags,
      security,
      summary: "The workspace's own emoji (members)",
      request: { params: OrgParams },
      responses: { 200: json(z.object({ emoji: z.array(CustomEmoji) })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json({ emoji: await listCustomEmoji(db, c.get("user").id, orgId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/custom-emoji",
      tags,
      security,
      summary: "Add an emoji: a picture or an alias of another (admins)",
      description:
        "`imageBase64`: PNG, GIF, JPEG or WebP, read by its bytes, up to 256 KB and 512×512 (a GIF keeps its frames). `aliasOf`: the name of one of the workspace's emoji. One of the two. 400 `custom_emoji.bad_name`, `custom_emoji.type`, `custom_emoji.too_large`, `custom_emoji.too_big`, `custom_emoji.full`; 404 `custom_emoji.alias_target`; 409 `custom_emoji.name_taken`.",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            name: z.string().min(1).max(70),
            imageBase64: z.string().max(IMAGE_BASE64_CHARS).optional(),
            aliasOf: z.string().min(1).max(70).optional(),
          }),
        ),
      },
      responses: {
        201: json(z.object({ emoji: CustomEmoji })),
        429: errorResponse("Too many emoji added (`rate_limited`)"),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await adapters.rateLimiter.consume(`custom-emoji:${user.id}`, ADDS_PER_PERSON)).allowed) {
        return apiError(c, 429, "rate_limited", "Too many emoji at once. Try again later.");
      }
      return c.json({ emoji: await createCustomEmoji(store(), user.id, orgId, c.req.valid("json")) }, 201);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/custom-emoji/import",
      tags,
      security,
      summary: "Import emoji from a zip (admins)",
      description:
        "A zip of pictures, each file's name the emoji's (`parrot.gif`, Slack's export), with an optional `_aliases.txt` of `alias → target` lines. Each file on its own: `created`, `skipped` (a name the workspace has, a repeated name, a file that isn't a picture) or `error` (a name that can't be one, a picture that isn't valid), with its code. Up to 32 MB and 2,000 files.",
      request: {
        params: OrgParams,
        body: body(z.object({ zipBase64: z.string().min(1).max(CUSTOM_EMOJI_ZIP_BASE64_CHARS) })),
      },
      responses: {
        200: json(
          z.object({
            items: z.array(ImportItem),
            created: z.number().int(),
            skipped: z.number().int(),
            failed: z.number().int(),
          }),
        ),
        429: errorResponse("Too many imports (`rate_limited`)"),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await adapters.rateLimiter.consume(`custom-emoji-import:${user.id}`, IMPORTS_PER_PERSON)).allowed) {
        return apiError(c, 429, "rate_limited", "Too many imports. Try again later.");
      }
      const zip = decodeZipBase64(c.req.valid("json").zipBase64);
      return c.json(await importCustomEmojiZip(store(), user.id, orgId, zip), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/custom-emoji/{emojiId}",
      tags,
      security,
      summary: "Rename an emoji (admins)",
      description: "Words and reactions written with the old name keep it, and show it as text.",
      request: { params: EmojiParams, body: body(z.object({ name: z.string().min(1).max(70) })) },
      responses: { 200: json(z.object({ emoji: CustomEmoji })), ...errors },
    }),
    async (c) => {
      const { orgId, emojiId } = c.req.valid("param");
      const emoji = await renameCustomEmoji(store(), c.get("user").id, orgId, emojiId, c.req.valid("json").name);
      return c.json({ emoji }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/custom-emoji/{emojiId}",
      tags,
      security,
      summary: "Delete an emoji, and a picture's aliases with it (admins)",
      request: { params: EmojiParams },
      responses: { ...noContent, ...errors },
    }),
    async (c) => {
      const { orgId, emojiId } = c.req.valid("param");
      await deleteCustomEmoji(store(), c.get("user").id, orgId, emojiId);
      return c.body(null, 204);
    },
  );

  // A picture, for the workspace's members: named by its bytes' hash, so cached for good.
  app.get("/organizations/:orgId/custom-emoji/files/:file", async (c) => {
    const orgId = c.req.param("orgId");
    if (!z.uuid().safeParse(orgId).success) return apiError(c, 404, "not_found", "Not found");
    return imageFile(
      await customEmojiFile({ db, blobs: adapters.platformBlobs }, c.get("user").id, orgId, c.req.param("file")),
    );
  });

  return app;
}
