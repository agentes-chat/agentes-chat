import { eq, schema } from "@agenteschat/db";
import { UUID } from "./authority";
import {
  createDriveLink,
  DRIVE_LINK_MAX_MINUTES,
  type DriveLinkTarget,
  inspectDriveLink,
  type PublicLinkDeps,
} from "./drive-links";
import { typedPersonBehindCall } from "./requester";
import type { ToolContext, ToolDefinition, ToolSource } from "./tools/types";
import { quotedUntrusted } from "./untrusted";

const actor = (ctx: ToolContext) => ({
  type: "agent" as const,
  agentId: ctx.agentId,
  channelId: ctx.channelId,
  runId: ctx.runId,
});
function target(input: Record<string, unknown>): DriveLinkTarget | null {
  if ([input.file_id, input.folder_id, input.shared_drive].filter((v) => v !== undefined).length !== 1) return null;
  if (typeof input.file_id === "string" && UUID.test(input.file_id)) return { artifactId: input.file_id };
  if (typeof input.folder_id === "string" && UUID.test(input.folder_id)) return { folderId: input.folder_id };
  return input.shared_drive === true ? {} : null;
}

const refusal = "Only a person asking in agentes.chat who can share this file or Drive may confirm a public link.";

/** This is a request for one person's decision, even at the 'never ask' level. No standing grants or unattended runs. */
export function createDriveLinkToolSource(deps: PublicLinkDeps): ToolSource {
  const tool: ToolDefinition = {
    name: "request_public_link",
    description:
      "Ask the person for a temporary public, read-only Drive URL. Anyone with it can open it without signing in. For Instagram and other connectors that need a direct media URL, use file_id (PNG, JPEG, MP4 and other media stream directly). Other files open in a viewer. Only when requested, an administrator may instead share a folder or the shared Drive's current workspace-wide files. A new URL replaces any existing link for this target.",
    scope: "drive:write",
    sensitive: true,
    external: true,
    inputSchema: {
      type: "object",
      properties: {
        file_id: { type: "string", minLength: 36, maxLength: 36 },
        folder_id: { type: "string", minLength: 36, maxLength: 36 },
        shared_drive: { type: "boolean", description: "Only true for the whole shared Drive." },
        minutes: {
          type: "integer",
          minimum: 1,
          maximum: DRIVE_LINK_MAX_MINUTES,
          description: "Duration in minutes, default 60, at most 7 days.",
        },
      },
      additionalProperties: false,
    },
    async approvers(input, ctx, requestedBy) {
      const chosen = target(input);
      if (!chosen) return { ok: false, message: "Choose exactly one file_id, folder_id or shared_drive: true." };
      if (!requestedBy || requestedBy !== (await typedPersonBehindCall(ctx))) return { ok: false, message: refusal };
      const result = await inspectDriveLink({ ...deps, db: ctx.db }, requestedBy, ctx.orgId, chosen, actor(ctx)).catch(
        () => null,
      );
      if (!result) return { ok: false, message: refusal };
      if (!result.count) return { ok: false, message: "No shared files to publish." };
      const [user] = await ctx.db
        .select({ name: schema.users.name })
        .from(schema.users)
        .where(eq(schema.users.id, requestedBy));
      if (!user) return { ok: false, message: refusal };
      return {
        ok: true,
        approvers: {
          userIds: [requestedBy],
          label: user.name,
          requestedBy,
          requesterDecides: true,
          required: true,
          personal: true,
        },
        snapshot: { digest: result.snapshot, title: result.title, count: result.count, replaces: Boolean(result.link) },
      };
    },
    describe(input) {
      const s = input.snapshot as Record<string, unknown> | undefined;
      return {
        title: "Create a temporary public Drive link",
        detail: `${quotedUntrusted(String(s?.title ?? "Drive"), 200)} · ${s?.count} file(s) · ${input.minutes ?? 60} min. Anyone with the link can read and download without signing in.${s?.replaces ? " This replaces the current address." : ""}`,
      };
    },
    async execute(input, ctx) {
      const chosen = target(input);
      const snapshot = (input.snapshot as Record<string, unknown> | undefined)?.digest;
      if (
        !ctx.approved ||
        !ctx.approvedBy ||
        ctx.approvedBy !== (await typedPersonBehindCall(ctx)) ||
        !chosen ||
        typeof snapshot !== "string"
      )
        return { isError: true, content: refusal };
      try {
        const link = await createDriveLink(
          { ...deps, db: ctx.db },
          ctx.approvedBy,
          ctx.orgId,
          { ...chosen, minutes: Number(input.minutes ?? 60), snapshot },
          actor(ctx),
        );
        return {
          content: `Public link: ${link.url}\nExpires: ${link.expiresAt}. Anyone with it can open the saved content without signing in. The person can revoke it in Share.`,
          data: { url: link.url, expiresAt: link.expiresAt },
        };
      } catch {
        return {
          isError: true,
          content: "Nothing was published. The selection or its access may have changed. Review it and ask again.",
        };
      }
    },
  };
  return { name: "drive-links", tools: async () => [tool] };
}
