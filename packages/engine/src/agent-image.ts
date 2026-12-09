import { createHash } from "node:crypto";
import type { BlobStore, PubSub } from "@agenteschat/adapters";
import { and, type Database, eq, isNull, schema } from "@agenteschat/db";
import type { Agent } from "./agents";
import { DEFAULT_LOOK } from "./appearance";
import { ownsOrManagesAgent, REACH_COLUMNS } from "./audience";
import { recordAudit } from "./audit";
import { readImage } from "./avatars";
import { caches } from "./cache";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishAgentsChanged } from "./events";
import { getMembership, requirePermission } from "./organizations";

const { agents } = schema;

/**
 * An agent's own image (ADR 0282): kept as one square-ish WebP at most `side` pixels on its longer side, the largest
 * face the apps draw (the 112 px hero) at three times the screen's density with room to spare. A picture with more than
 * `maxPixels` is refused before it is decoded (a small file that claims a huge canvas).
 */
export const AGENT_IMAGE = { side: 512, maxPixels: 40_000_000 } as const;

/** An agent image's address: `/api/app/agent-images/{orgId}/{agentId}/{hash}.webp`. */
const IMAGE_PATH = /^\/api\/app\/agent-images\/([^/]+)\/([^/]+)\/([0-9a-f]{16}\.webp)$/;
const IMAGE_FILE = /^[0-9a-f]{16}\.webp$/;

/** Whether `url` is an agent image's address as this server writes it: the only image a look may carry. */
export const isAgentImageUrl = (url: unknown): url is string => typeof url === "string" && IMAGE_PATH.test(url);

/**
 * The uploaded image as the server keeps it: checked by its bytes (JPEG, PNG or WebP up to 2 MB, `readImage`), then
 * decoded and drawn again, no larger than `AGENT_IMAGE.side`, as WebP. Drawing it again keeps only its pixels: no EXIF,
 * XMP, comments or anything else that rode along. Named by a hash of what is kept.
 */
export async function agentImageBytes(input: { imageBase64: string; contentType: string }) {
  const { body } = readImage(input, "agent_image");
  let out: Uint8Array;
  try {
    out = await new Bun.Image(body, { maxPixels: AGENT_IMAGE.maxPixels })
      .resize(AGENT_IMAGE.side, AGENT_IMAGE.side, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 90 })
      .bytes();
  } catch {
    // A broken picture, or more pixels than we draw.
    throw new ValidationError("The image can't be read", "agent_image.unreadable");
  }
  const file = `${createHash("sha256").update(out).digest("hex").slice(0, 16)}.webp`;
  return { body: out, file };
}

/** The agent as it is, for who may change its look: its owner or who manages it (`ownsOrManagesAgent`). */
async function lookTarget(db: Database, actorId: string, orgId: string, agentId: string) {
  const membership = await requirePermission(db, actorId, orgId, "read");
  const [agent] = await db
    .select({ archivedAt: agents.archivedAt, appearance: agents.appearance, ...REACH_COLUMNS })
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.orgId, orgId), isNull(agents.deletedAt)));
  if (!agent || agent.archivedAt) throw new NotFoundError("Agent not found");
  if (!ownsOrManagesAgent(agent, actorId, membership))
    throw new ForbiddenError("Only the agent's owner or an admin can change its look");
  return agent;
}

type Look = NonNullable<Agent["appearance"]>;

async function saveLook(
  deps: { db: Database; pubsub?: PubSub },
  actorId: string,
  orgId: string,
  agentId: string,
  from: Look | null,
  to: Look | null,
) {
  const [updated] = await deps.db
    .update(agents)
    .set({ appearance: to, updatedAt: new Date() })
    .where(and(eq(agents.id, agentId), eq(agents.orgId, orgId)))
    .returning();
  if (!updated) throw new NotFoundError("Agent not found");
  caches.agents.delete(`${orgId}:${agentId}`);
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "agent.appearance_changed",
    target: { type: "agent", id: agentId },
    details: { from, to },
  });
  await publishAgentsChanged(deps.pubsub, orgId);
  return updated;
}

/**
 * Sets an agent's image (`PUT …/agents/{agentId}/image`, ADR 0282): who may change its look (its owner or who manages
 * it, the workspace's right hand included), the bytes in the platform's blob store, its address in the look
 * (`appearance.image`), beside the drawn look it keeps for what only draws one (its stickers, the emails). Audited as a
 * change of look. The image it replaces is deleted.
 */
export async function setAgentImage(
  deps: { db: Database; blobs: BlobStore; pubsub?: PubSub },
  actorId: string,
  orgId: string,
  agentId: string,
  input: { imageBase64: string; contentType: string },
): Promise<Agent> {
  const agent = await lookTarget(deps.db, actorId, orgId, agentId);
  const { body, file } = await agentImageBytes(input);
  await deps.blobs.put(`agent-images/${orgId}/${agentId}/${file}`, body, { contentType: "image/webp" });
  const image = `/api/app/agent-images/${encodeURIComponent(orgId)}/${encodeURIComponent(agentId)}/${file}`;
  const updated = await saveLook(deps, actorId, orgId, agentId, agent.appearance, {
    ...(agent.appearance ?? DEFAULT_LOOK),
    image,
  });
  await removeStoredImage(deps.blobs, orgId, agentId, agent.appearance?.image, file);
  return updated;
}

/** Removes an agent's image (`DELETE …/agents/{agentId}/image`): back to its drawn look. Audited; nothing to remove is no change. */
export async function removeAgentImage(
  deps: { db: Database; blobs: BlobStore; pubsub?: PubSub },
  actorId: string,
  orgId: string,
  agentId: string,
): Promise<Agent> {
  const agent = await lookTarget(deps.db, actorId, orgId, agentId);
  if (!agent.appearance?.image) {
    const [same] = await deps.db.select().from(agents).where(eq(agents.id, agentId));
    if (!same) throw new NotFoundError("Agent not found");
    return same;
  }
  const { image: _, ...drawn } = agent.appearance;
  const updated = await saveLook(deps, actorId, orgId, agentId, agent.appearance, drawn);
  await removeStoredImage(deps.blobs, orgId, agentId, agent.appearance.image, null);
  return updated;
}

async function removeStoredImage(
  blobs: BlobStore,
  orgId: string,
  agentId: string,
  image: string | null | undefined,
  keep: string | null,
) {
  const m = image ? IMAGE_PATH.exec(image) : null;
  if (!m || decodeURIComponent(m[1] ?? "") !== orgId || decodeURIComponent(m[2] ?? "") !== agentId || m[3] === keep)
    return;
  await blobs.delete(`agent-images/${orgId}/${agentId}/${m[3]}`).catch(() => undefined);
}

/**
 * The stored image for `GET /api/app/agent-images/{orgId}/{agentId}/{file}`: for the workspace's members, as its logo
 * (everyone in it sees its agents' faces). The file is a hash of its content, so a new image gets a new address.
 */
export async function agentImageFile(
  deps: { db: Database; blobs: BlobStore },
  viewerId: string,
  orgId: string,
  agentId: string,
  file: string,
) {
  if (!IMAGE_FILE.test(file)) throw new NotFoundError("Not found");
  if (!(await getMembership(deps.db, viewerId, orgId))) throw new NotFoundError("Not found");
  const object = await deps.blobs.get(`agent-images/${orgId}/${agentId}/${file}`);
  if (!object) throw new NotFoundError("Not found");
  return object;
}

/** An agent's current image as bytes, for an export (`exportBundle`): null without one, or when its file is gone. */
export async function agentImageData(blobs: BlobStore, orgId: string, agentId: string, image: string | undefined) {
  const m = image ? IMAGE_PATH.exec(image) : null;
  if (!m || decodeURIComponent(m[1] ?? "") !== orgId || decodeURIComponent(m[2] ?? "") !== agentId) return null;
  const object = await blobs.get(`agent-images/${orgId}/${agentId}/${m[3]}`);
  return object?.body ?? null;
}
