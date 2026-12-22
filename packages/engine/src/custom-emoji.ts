import { createHash } from "node:crypto";
import type { BlobStore, PubSub } from "@agenteschat/adapters";
import { and, asc, count, type Database, eq, schema } from "@agenteschat/db";
import {
  type CustomEmojiView,
  customEmojiNameOf,
  isCustomEmojiName,
  normalizeCustomEmojiName,
} from "@agenteschat/ui/custom-emoji";
import { recordAudit } from "./audit";
import { sniffImage, stripImageMetadata } from "./avatars";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import { publishListChanged } from "./events";
import { imageSize } from "./image-size";
import { getMembership, requirePermission } from "./organizations";
import { inflateZipEntry, listZip, type ZipListing } from "./zip";

const { customEmojis } = schema;

/**
 * A workspace's own emoji (ADR 0329). One picture is at most 256 KB and 512×512 (128×128 is what the apps draw best);
 * a workspace holds up to 5,000 names; a zip import reads up to 2,000 files of a 32 MB archive.
 */
export const CUSTOM_EMOJI_LIMITS = {
  maxBytes: 256 * 1024,
  maxSide: 512,
  perOrg: 5000,
  zipBytes: 32 * 1024 * 1024,
  zipFiles: 2000,
} as const;

/** The file of a workspace's aliases in a zip, Slack export style: one `alias → target` a line. */
export const EMOJI_ALIASES_FILE = "_aliases.txt";

export type CustomEmojiType = "image/png" | "image/gif" | "image/jpeg" | "image/webp";
const EXTENSION: Record<CustomEmojiType, string> = {
  "image/png": "png",
  "image/gif": "gif",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};
/** A stored picture's file name: a hash of its bytes and its type's extension. */
const FILE = /^[0-9a-f]{16}\.(png|gif|jpg|webp)$/;

const keyOf = (orgId: string, file: string) => `orgs/${orgId}/custom-emoji/${file}`;
const fileOfKey = (key: string) => key.slice(key.lastIndexOf("/") + 1);
const urlOf = (orgId: string, file: string) =>
  `/api/app/organizations/${encodeURIComponent(orgId)}/custom-emoji/files/${file}`;

/** The picture's type from its first bytes, never from a declared type or a file's extension. */
export function sniffEmojiImage(bytes: Uint8Array): CustomEmojiType | null {
  const still = sniffImage(bytes);
  if (still) return still;
  const head = String.fromCharCode(...bytes.subarray(0, 6));
  return head === "GIF87a" || head === "GIF89a" ? "image/gif" : null;
}

/** Whether a GIF has more than one frame: its blocks walked by their sizes, never decoded. */
function gifFrames(b: Uint8Array): number {
  let i = 13;
  if (b.length < 13) return 0;
  const packed = b[10] ?? 0;
  if (packed & 0x80) i += 3 * 2 ** ((packed & 0x07) + 1);
  const skipSubBlocks = () => {
    while (i < b.length) {
      const size = b[i] ?? 0;
      i += 1;
      if (size === 0) return;
      i += size;
    }
  };
  let frames = 0;
  while (i < b.length) {
    const block = b[i];
    if (block === 0x2c) {
      frames++;
      if (frames > 1) return frames;
      const local = b[i + 9] ?? 0;
      i += 10;
      if (local & 0x80) i += 3 * 2 ** ((local & 0x07) + 1);
      i += 1; // the LZW minimum code size
      skipSubBlocks();
    } else if (block === 0x21) {
      i += 2;
      skipSubBlocks();
    } else break; // the trailer (0x3b), or bytes that aren't a GIF's
  }
  return frames;
}

/** A PNG with an `acTL` chunk before its image data (APNG). */
function apng(b: Uint8Array): boolean {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let i = 8;
  while (i + 8 <= b.length) {
    const type = String.fromCharCode(...b.subarray(i + 4, i + 8));
    if (type === "acTL") return true;
    if (type === "IDAT" || type === "IEND") return false;
    i += 12 + view.getUint32(i);
  }
  return false;
}

/** Whether the picture moves: a GIF of frames, an APNG, or a WebP whose extended header says animation. */
export function isAnimatedImage(bytes: Uint8Array, type: CustomEmojiType): boolean {
  if (type === "image/gif") return gifFrames(bytes) > 1;
  if (type === "image/png") return apng(bytes);
  if (type === "image/webp") {
    const vp8x = String.fromCharCode(...bytes.subarray(12, 16)) === "VP8X";
    return vp8x && ((bytes[20] ?? 0) & 0x02) !== 0;
  }
  return false;
}

/**
 * An emoji's picture checked by its bytes: PNG, GIF, JPEG or WebP, at most `maxBytes` and `maxSide` on each side.
 * PNG, JPEG and WebP lose their metadata (an animation's frames stay); a GIF is kept as sent, so it keeps moving.
 */
export function readEmojiImage(bytes: Uint8Array) {
  if (bytes.length === 0) throw new ValidationError("The image is empty", "custom_emoji.empty");
  if (bytes.length > CUSTOM_EMOJI_LIMITS.maxBytes) {
    throw new ValidationError("An emoji can be up to 256 KB", "custom_emoji.too_large", { maxKb: 256 });
  }
  const type = sniffEmojiImage(bytes);
  if (!type) throw new ValidationError("Use a PNG, GIF, JPEG or WebP image", "custom_emoji.type");
  const size = imageSize(bytes);
  if (!size) throw new ValidationError("This image can't be read", "custom_emoji.type");
  if (size.width > CUSTOM_EMOJI_LIMITS.maxSide || size.height > CUSTOM_EMOJI_LIMITS.maxSide) {
    throw new ValidationError("An emoji can be up to 512×512 pixels", "custom_emoji.too_big", {
      maxSide: CUSTOM_EMOJI_LIMITS.maxSide,
    });
  }
  const animated = isAnimatedImage(bytes, type);
  const body = type === "image/gif" ? bytes : stripImageMetadata(bytes, type);
  const file = `${createHash("sha256").update(body).digest("hex").slice(0, 16)}.${EXTENSION[type]}`;
  return { body, type, animated, file, ...size };
}

/** A name to store, or `custom_emoji.bad_name`. */
function checkedName(name: string): string {
  const clean = name.trim().replace(/^:+|:+$/g, "");
  if (!isCustomEmojiName(clean)) {
    throw new ValidationError("Use 1 to 64 lower case letters, digits, _, + or -", "custom_emoji.bad_name", {
      max: 64,
    });
  }
  return clean;
}

type Row = typeof customEmojis.$inferSelect;
type Deps = { db: Database; blobs: BlobStore; pubsub?: PubSub };

/** Every emoji of the workspace as the apps read them: an alias with its target's picture. Oldest first. */
async function viewsOf(db: Database, orgId: string): Promise<CustomEmojiView[]> {
  const rows = await db
    .select()
    .from(customEmojis)
    .where(eq(customEmojis.orgId, orgId))
    // Ids are UUIDv7: in the order they were added.
    .orderBy(asc(customEmojis.id));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return rows.flatMap((r) => {
    const picture = r.aliasOf ? byId.get(r.aliasOf) : r;
    if (!picture?.blobKey) return [];
    return [
      {
        id: r.id,
        name: r.name,
        url: urlOf(orgId, fileOfKey(picture.blobKey)),
        animated: picture.animated,
        aliasOf: r.aliasOf ? picture.name : null,
      },
    ];
  });
}

/** The workspace's emoji (`GET …/custom-emoji`): every member. */
export async function listCustomEmoji(db: Database, userId: string, orgId: string) {
  await requirePermission(db, userId, orgId, "read");
  return viewsOf(db, orgId);
}

/**
 * The name a `:name:` reaction is stored under: the emoji's own, or its target's for an alias (so both count as one).
 * Null when the workspace has no emoji of that name: another workspace's never counts.
 */
export async function customReactionOf(db: Database, orgId: string, code: string): Promise<string | null> {
  const name = customEmojiNameOf(code);
  if (!name) return null;
  const [row] = await db
    .select({ name: customEmojis.name, aliasOf: customEmojis.aliasOf })
    .from(customEmojis)
    .where(and(eq(customEmojis.orgId, orgId), eq(customEmojis.name, name)));
  if (!row) return null;
  if (!row.aliasOf) return `:${row.name}:`;
  const [target] = await db
    .select({ name: customEmojis.name })
    .from(customEmojis)
    .where(and(eq(customEmojis.orgId, orgId), eq(customEmojis.id, row.aliasOf)));
  return target ? `:${target.name}:` : null;
}

async function countOf(db: Database, orgId: string) {
  const [row] = await db.select({ n: count() }).from(customEmojis).where(eq(customEmojis.orgId, orgId));
  return row?.n ?? 0;
}

async function nameTaken(db: Database, orgId: string, name: string) {
  const [row] = await db
    .select({ id: customEmojis.id })
    .from(customEmojis)
    .where(and(eq(customEmojis.orgId, orgId), eq(customEmojis.name, name)));
  return Boolean(row);
}

/** One picture stored and its row written; the caller checked who and the name. Null when the name went meanwhile. */
async function insertPicture(deps: Deps, userId: string, orgId: string, name: string, bytes: Uint8Array) {
  const image = readEmojiImage(bytes);
  const key = keyOf(orgId, image.file);
  await deps.blobs.put(key, image.body, { contentType: image.type });
  const [row] = await deps.db
    .insert(customEmojis)
    .values({
      orgId,
      name,
      blobKey: key,
      contentType: image.type,
      animated: image.animated,
      size: image.body.length,
      width: image.width,
      height: image.height,
      createdByUserId: userId,
    })
    .onConflictDoNothing()
    .returning();
  // Another emoji may share the file (the same picture twice): only a file no row names is removed.
  if (!row) await removeUnusedFile(deps, orgId, key);
  return row ?? null;
}

async function insertAlias(db: Database, userId: string, orgId: string, name: string, target: Row) {
  const [row] = await db
    .insert(customEmojis)
    .values({ orgId, name, aliasOf: target.aliasOf ?? target.id, createdByUserId: userId })
    .onConflictDoNothing()
    .returning();
  return row ?? null;
}

async function removeUnusedFile(deps: Deps, orgId: string, key: string) {
  const [used] = await deps.db
    .select({ id: customEmojis.id })
    .from(customEmojis)
    .where(and(eq(customEmojis.orgId, orgId), eq(customEmojis.blobKey, key)))
    .limit(1);
  if (!used) await deps.blobs.delete(key).catch(() => undefined);
}

async function roomFor(db: Database, orgId: string, more = 1) {
  if ((await countOf(db, orgId)) + more > CUSTOM_EMOJI_LIMITS.perOrg) {
    throw new ValidationError("This workspace has as many emoji as it can hold", "custom_emoji.full", {
      max: CUSTOM_EMOJI_LIMITS.perOrg,
    });
  }
}

const changed = (pubsub: PubSub | undefined, orgId: string) => publishListChanged(pubsub, orgId, "emoji");

async function viewOf(db: Database, orgId: string, id: string) {
  const view = (await viewsOf(db, orgId)).find((e) => e.id === id);
  if (!view) throw new NotFoundError("No emoji with this id", "custom_emoji.not_found");
  return view;
}

/**
 * Adds an emoji (`POST …/custom-emoji`): a picture (`imageBase64`) or an alias of another of the workspace's emoji
 * (`aliasOf`, its name). Admins (`configure`). 409 `custom_emoji.name_taken` for a name the workspace has. Audited.
 */
export async function createCustomEmoji(
  deps: Deps,
  userId: string,
  orgId: string,
  input: { name: string; imageBase64?: string; aliasOf?: string },
): Promise<CustomEmojiView> {
  await requirePermission(deps.db, userId, orgId, "configure");
  const name = checkedName(input.name);
  if (Boolean(input.imageBase64) === Boolean(input.aliasOf)) {
    throw new ValidationError("Send an image or the name it is an alias of", "custom_emoji.image_or_alias");
  }
  await roomFor(deps.db, orgId);
  if (await nameTaken(deps.db, orgId, name)) {
    throw new ConflictError("This workspace already has an emoji with this name", "custom_emoji.name_taken");
  }
  let row: Row | null;
  if (input.aliasOf) {
    const target = await rowByName(deps.db, orgId, checkedName(input.aliasOf));
    if (!target) throw new NotFoundError("No emoji with that name here", "custom_emoji.alias_target");
    row = await insertAlias(deps.db, userId, orgId, name, target);
  } else {
    row = await insertPicture(deps, userId, orgId, name, decodeBase64(input.imageBase64 ?? ""));
  }
  if (!row) throw new ConflictError("This workspace already has an emoji with this name", "custom_emoji.name_taken");
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: userId },
    action: "custom_emoji.created",
    target: { type: "custom_emoji", id: row.id },
    details: { name, ...(row.aliasOf ? { alias: true } : {}) },
  });
  await changed(deps.pubsub, orgId);
  return viewOf(deps.db, orgId, row.id);
}

async function rowByName(db: Database, orgId: string, name: string) {
  const [row] = await db
    .select()
    .from(customEmojis)
    .where(and(eq(customEmojis.orgId, orgId), eq(customEmojis.name, name)));
  return row ?? null;
}

async function rowById(db: Database, orgId: string, id: string) {
  const [row] = await db
    .select()
    .from(customEmojis)
    .where(and(eq(customEmojis.orgId, orgId), eq(customEmojis.id, id)));
  if (!row) throw new NotFoundError("No emoji with this id", "custom_emoji.not_found");
  return row;
}

/**
 * Renames an emoji (`PATCH …/custom-emoji/{id}`). Admins. Reactions and words written with the old name stay as they
 * were written: they show `:old:` as text from now on. Audited.
 */
export async function renameCustomEmoji(deps: Deps, userId: string, orgId: string, id: string, newName: string) {
  await requirePermission(deps.db, userId, orgId, "configure");
  const name = checkedName(newName);
  const row = await rowById(deps.db, orgId, id);
  if (row.name === name) return viewOf(deps.db, orgId, id);
  if (await nameTaken(deps.db, orgId, name)) {
    throw new ConflictError("This workspace already has an emoji with this name", "custom_emoji.name_taken");
  }
  try {
    await deps.db
      .update(customEmojis)
      .set({ name })
      .where(and(eq(customEmojis.orgId, orgId), eq(customEmojis.id, id)));
  } catch {
    // Taken between the check and the write.
    throw new ConflictError("This workspace already has an emoji with this name", "custom_emoji.name_taken");
  }
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: userId },
    action: "custom_emoji.renamed",
    target: { type: "custom_emoji", id },
    details: { from: row.name, to: name },
  });
  await changed(deps.pubsub, orgId);
  return viewOf(deps.db, orgId, id);
}

/**
 * Deletes an emoji (`DELETE …/custom-emoji/{id}`), and with a picture its aliases. Admins. Reactions with it stay and
 * show its `:name:` as text. Its file goes when no other emoji uses it. Audited.
 */
export async function deleteCustomEmoji(deps: Deps, userId: string, orgId: string, id: string) {
  await requirePermission(deps.db, userId, orgId, "configure");
  const row = await rowById(deps.db, orgId, id);
  await deps.db.delete(customEmojis).where(and(eq(customEmojis.orgId, orgId), eq(customEmojis.id, id)));
  if (row.blobKey) await removeUnusedFile(deps, orgId, row.blobKey);
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: userId },
    action: "custom_emoji.deleted",
    target: { type: "custom_emoji", id },
    details: { name: row.name },
  });
  await changed(deps.pubsub, orgId);
}

/** One file of a zip import, and what became of it. */
export interface CustomEmojiImportItem {
  /** The file's path in the zip (or `_aliases.txt:<line>` for an alias). */
  file: string;
  /** The emoji's name it read; null when the file's name can't be one. */
  name: string | null;
  status: "created" | "skipped" | "error";
  /** Why it was skipped or failed (`custom_emoji.name_taken`, `custom_emoji.type`…). */
  code?: string;
  alias?: true;
}

const IMAGE_FILE = /\.(png|gif|jpe?g|webp)$/i;
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
/** What a zip carries besides the pictures: macOS' forks, hidden files and folders' own files. */
const ignored = (path: string) => path.startsWith("__MACOSX/") || baseName(path).startsWith(".");

/** `alias → target` lines (also `->`, `=>`, `=`, a comma or spaces between); `#` starts a comment. */
export function parseEmojiAliases(text: string): { line: number; alias: string; target: string }[] {
  const out: { line: number; alias: string; target: string }[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) return;
    for (const sep of ["→", "=>", "->", "=", ","]) {
      const at = line.indexOf(sep);
      if (at > 0) {
        const alias = line.slice(0, at).trim();
        const target = line.slice(at + sep.length).trim();
        if (alias && target) out.push({ line: i + 1, alias, target });
        return;
      }
    }
    const [alias = "", target = "", ...more] = line.split(/\s+/);
    if (alias && target && more.length === 0) out.push({ line: i + 1, alias, target });
    else out.push({ line: i + 1, alias: line, target: "" });
  });
  return out;
}

/**
 * A zip of emoji (Slack's export: each file's name is the emoji's, `parrot.gif`), with an optional `_aliases.txt`
 * (`POST …/custom-emoji/import`). Admins. Each file on its own: a name the workspace has is skipped, a picture that
 * isn't one fails, the rest are added; then the aliases, whose target may be a file of the same zip. One audit entry
 * and one broadcast for the whole import.
 */
export async function importCustomEmojiZip(
  deps: Deps,
  userId: string,
  orgId: string,
  zip: Uint8Array,
): Promise<{ items: CustomEmojiImportItem[]; created: number; skipped: number; failed: number }> {
  await requirePermission(deps.db, userId, orgId, "configure");
  if (zip.length > CUSTOM_EMOJI_LIMITS.zipBytes) {
    throw new ValidationError("The zip can be up to 32 MB", "custom_emoji.zip_too_large", { maxMb: 32 });
  }
  let entries: ZipListing[];
  try {
    entries = listZip(zip).filter((e) => !ignored(e.path) && !e.symlink);
  } catch (error) {
    if (error instanceof ValidationError) throw new ValidationError("Not a zip file", "custom_emoji.bad_zip");
    throw error;
  }
  if (entries.length > CUSTOM_EMOJI_LIMITS.zipFiles + 1) {
    throw new ValidationError("A zip can hold up to 2,000 emoji", "custom_emoji.zip_too_many_files", {
      max: CUSTOM_EMOJI_LIMITS.zipFiles,
    });
  }
  const items: CustomEmojiImportItem[] = [];
  const seen = new Set<string>();
  let room = CUSTOM_EMOJI_LIMITS.perOrg - (await countOf(deps.db, orgId));
  const aliasesEntry = entries.find((e) => baseName(e.path).toLowerCase() === EMOJI_ALIASES_FILE);

  for (const entry of entries) {
    if (entry === aliasesEntry) continue;
    const file = entry.path;
    if (!IMAGE_FILE.test(file)) {
      items.push({ file, name: null, status: "skipped", code: "custom_emoji.not_image" });
      continue;
    }
    const name = normalizeCustomEmojiName(baseName(file));
    if (!name) {
      items.push({ file, name: null, status: "error", code: "custom_emoji.bad_name" });
      continue;
    }
    if (seen.has(name)) {
      items.push({ file, name, status: "skipped", code: "custom_emoji.duplicate" });
      continue;
    }
    seen.add(name);
    if (await nameTaken(deps.db, orgId, name)) {
      items.push({ file, name, status: "skipped", code: "custom_emoji.name_taken" });
      continue;
    }
    if (room <= 0) {
      items.push({ file, name, status: "error", code: "custom_emoji.full" });
      continue;
    }
    // Too large to be an emoji: never inflated.
    if (entry.size > CUSTOM_EMOJI_LIMITS.maxBytes) {
      items.push({ file, name, status: "error", code: "custom_emoji.too_large" });
      continue;
    }
    try {
      const row = await insertPicture(deps, userId, orgId, name, inflateZipEntry(zip, entry));
      if (row) {
        room--;
        items.push({ file, name, status: "created" });
      } else items.push({ file, name, status: "skipped", code: "custom_emoji.name_taken" });
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error;
      const code = error.code.startsWith("custom_emoji.") ? error.code : "custom_emoji.type";
      items.push({ file, name, status: "error", code });
    }
  }

  if (aliasesEntry) {
    let text = "";
    try {
      if (aliasesEntry.size <= 1024 * 1024) text = new TextDecoder().decode(inflateZipEntry(zip, aliasesEntry));
    } catch {
      text = "";
    }
    for (const { line, alias, target } of parseEmojiAliases(text)) {
      const file = `${baseName(aliasesEntry.path)}:${line}`;
      const name = normalizeCustomEmojiName(alias);
      const targetName = normalizeCustomEmojiName(target);
      if (!name || !targetName) {
        items.push({ file, name, status: "error", code: "custom_emoji.bad_name", alias: true });
        continue;
      }
      if (seen.has(name) || (await nameTaken(deps.db, orgId, name))) {
        items.push({ file, name, status: "skipped", code: "custom_emoji.name_taken", alias: true });
        continue;
      }
      const targetRow = await rowByName(deps.db, orgId, targetName);
      if (!targetRow) {
        items.push({ file, name, status: "error", code: "custom_emoji.alias_target", alias: true });
        continue;
      }
      if (room <= 0) {
        items.push({ file, name, status: "error", code: "custom_emoji.full", alias: true });
        continue;
      }
      seen.add(name);
      const row = await insertAlias(deps.db, userId, orgId, name, targetRow);
      if (row) {
        room--;
        items.push({ file, name, status: "created", alias: true });
      } else items.push({ file, name, status: "skipped", code: "custom_emoji.name_taken", alias: true });
    }
  }

  const tally = (status: CustomEmojiImportItem["status"]) => items.filter((i) => i.status === status).length;
  const result = { items, created: tally("created"), skipped: tally("skipped"), failed: tally("error") };
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: userId },
    action: "custom_emoji.imported",
    target: { type: "custom_emoji", id: null },
    details: { created: result.created, skipped: result.skipped, failed: result.failed },
  });
  if (result.created > 0) await changed(deps.pubsub, orgId);
  return result;
}

/**
 * A picture for `GET …/custom-emoji/files/{file}`: only for the workspace's members, only a file one of its emoji
 * names (a file of another workspace is never reached through this one: the key carries the workspace).
 */
export async function customEmojiFile(
  deps: { db: Database; blobs: BlobStore },
  userId: string,
  orgId: string,
  file: string,
) {
  if (!FILE.test(file)) throw new NotFoundError("Not found");
  if (!(await getMembership(deps.db, userId, orgId))) throw new NotFoundError("Not found");
  const key = keyOf(orgId, file);
  const [named] = await deps.db
    .select({ id: customEmojis.id })
    .from(customEmojis)
    .where(and(eq(customEmojis.orgId, orgId), eq(customEmojis.blobKey, key)))
    .limit(1);
  if (!named) throw new NotFoundError("Not found");
  const object = await deps.blobs.get(key);
  if (!object) throw new NotFoundError("Not found");
  return object;
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const cleanBase64 = (input: string) => input.replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");

function decodeBase64(input: string): Uint8Array {
  const clean = cleanBase64(input);
  if (!BASE64.test(clean)) throw new ValidationError("The image isn't base64", "custom_emoji.not_base64");
  return new Uint8Array(Buffer.from(clean, "base64"));
}

/** Base64 of a zip, checked, for the import route. */
export function decodeZipBase64(input: string): Uint8Array {
  const clean = cleanBase64(input);
  if (!BASE64.test(clean)) throw new ValidationError("Not a zip file", "custom_emoji.bad_zip");
  return new Uint8Array(Buffer.from(clean, "base64"));
}
