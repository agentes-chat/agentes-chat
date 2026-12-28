import {
  type BlobLocation,
  type BlobStore,
  type BlobStoreResolver,
  createS3BlobStore,
  type KeyWrapper,
  type S3Fetch,
  type S3Settings,
  StorageError,
} from "@agenteschat/adapters";
import {
  and,
  type Database,
  desc,
  type Executor,
  eq,
  gte,
  isNotNull,
  isNull,
  rowsOf,
  schema,
  sql,
} from "@agenteschat/db";
import { type AuditEntry, recordAudit } from "./audit";
import { openSecret, randomToken, sealSecret, sha256 } from "./crypto";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import { transcriptKey } from "./file-reader";
import { assertStorageRoom } from "./limits";
import { assertPublicHttpsUrl, outboundFetch, type ResolveHost } from "./net-guard";
import { heavyRead } from "./operator-paging";
import { requirePermission } from "./organizations";
import { BusyJobError, enqueue, enqueueBatch } from "./outbox";
import {
  isAwaitedHere,
  isKeptHere,
  KEPT_KINDS,
  OLD_COPY_MS,
  type StillThere,
  type StorageMove,
  type StorageMoveWait,
  standingElsewhere,
} from "./storage-kinds";
import { withoutTrailingSlashes } from "./url-text";

const {
  storageConfigs,
  storageMigrations,
  artifacts,
  artifactVersions,
  skillFiles,
  voiceClips,
  liveAssets,
  liveDocs,
  workspaceAppFiles,
  workspaceAppDatabases,
  workspaceAppStoredTotals,
} = schema;

type StorageConfigRow = typeof storageConfigs.$inferSelect;
type MigrationRow = typeof storageMigrations.$inferSelect;

/**
 * Where the bucket is, as the admin picked it when connecting: it only says which steps the app shows and how it names
 * the bucket in use, never how the server reaches it.
 */
export const STORAGE_PROVIDERS = ["r2", "s3", "b2", "other"] as const;
export type StorageProvider = (typeof STORAGE_PROVIDERS)[number];

/** What an admin types for "Your own storage". Keys empty = keep the stored ones. */
export interface S3Input {
  /** The service picked in the app; absent from an older app. */
  provider?: StorageProvider | null;
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string | null;
  pathStyle: boolean;
  accessKeyId?: string;
  secretAccessKey?: string;
}

export interface StorageMigrationView {
  status: "running" | "failed" | "done";
  copied: number;
  total: number;
  error: string | null;
  /** While it runs with nothing left to copy: what has yet to end in the old storage. */
  waitsFor: StorageMoveWait | null;
  /** Stable code of the failure (`storage.auth`, `url.internal`…), for the app to translate. */
  code?: string | null;
}

/** The org's storage as the app shows it (`agentes` = platform storage). Keys only as hints. */
export interface StorageView {
  kind: "agentes" | "s3";
  s3: {
    /** Null for settings saved before the app said it. */
    provider: StorageProvider | null;
    endpoint: string;
    region: string;
    bucket: string;
    prefix: string | null;
    pathStyle: boolean;
    accessKeyIdHint: string;
    secretHint: string;
  } | null;
  migration: StorageMigrationView | null;
}

export type StorageStep = "write" | "read" | "list" | "delete";
export interface StorageTestResult {
  ok: boolean;
  steps: { step: StorageStep; ok: boolean; error: string | null; code?: string | null }[];
}

export interface StorageDeps {
  db: Database;
  keyWrappers: KeyWrapper[];
  /** Platform storage (our bucket, or Postgres). */
  platform: BlobStore;
  /** Tests: fake S3 transport and DNS. */
  fetch?: S3Fetch;
  resolveHost?: ResolveHost;
}

/** A passing test is valid for switching on for this long. */
const TEST_VALID_MS = 30 * 60_000;
const aadFor = (orgId: string, id: string) => `storage:${orgId}:${id}`;
const hint = (s: string) => (s.length <= 4 ? "••••" : `••••${s.slice(-4)}`);
const keyPrefix = (prefix: string | null | undefined) => {
  const typed = (prefix ?? "").trim();
  // Slashes out from both ends by index, not by `/^\/+|\/+$/g`, which rescans each inner run of them.
  let start = 0;
  while (typed.charAt(start) === "/") start++;
  const p = withoutTrailingSlashes(typed.slice(start));
  return p ? `${p}/` : "";
};

interface StoredOptions {
  provider: StorageProvider | null;
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string | null;
  pathStyle: boolean;
  accessKeyId: string;
}

function optionsOf(row: StorageConfigRow): StoredOptions {
  const o = row.options as Partial<StoredOptions>;
  return {
    provider: STORAGE_PROVIDERS.find((p) => p === o.provider) ?? null,
    endpoint: String(o.endpoint ?? ""),
    region: String(o.region ?? "auto"),
    bucket: String(o.bucket ?? ""),
    prefix: typeof o.prefix === "string" && o.prefix ? o.prefix : null,
    pathStyle: o.pathStyle === true,
    accessKeyId: String(o.accessKeyId ?? ""),
  };
}

async function secretOf(deps: StorageDeps, row: StorageConfigRow) {
  if (!row.secretCiphertext || !row.wrappedDataKey || !row.kekId) throw new Error("storage config without a secret");
  const sealed = { ciphertext: row.secretCiphertext, wrappedDataKey: row.wrappedDataKey, kekId: row.kekId };
  return openSecret(deps.keyWrappers, sealed, aadFor(row.orgId, row.id));
}

/** A workspace's own bucket: every request's host is checked as it connects, the bucket's own name included. */
function s3Store(deps: StorageDeps, settings: S3Settings) {
  return createS3BlobStore(settings, { fetch: deps.fetch ?? outboundFetch({ resolveHost: deps.resolveHost }) });
}

async function storeOf(deps: StorageDeps, row: StorageConfigRow): Promise<BlobStore> {
  const { provider: _, ...o } = optionsOf(row);
  const secretAccessKey = await secretOf(deps, row);
  return s3Store(deps, { ...o, secretAccessKey });
}

async function activeConfig(db: Database, orgId: string) {
  const [row] = await db
    .select()
    .from(storageConfigs)
    .where(and(eq(storageConfigs.orgId, orgId), eq(storageConfigs.status, "active")));
  return row ?? null;
}

/** New files go to the workspace's own bucket. */
export const usesOwnBucket = async (db: Database, orgId: string) => (await activeConfig(db, orgId)) !== null;

/**
 * Every blob read and write goes through this (like `SearchIndexResolver`):
 * new objects go to the org's active storage (its own bucket, or platform
 * storage under `orgs/{orgId}/`), and an existing object is read from the
 * storage it was written to.
 */
export function createBlobStoreResolver(deps: StorageDeps): BlobStoreResolver {
  return {
    async forOrg(orgId): Promise<BlobLocation> {
      const row = await activeConfig(deps.db, orgId);
      if (!row) return { storageConfigId: null, store: deps.platform, prefix: `orgs/${orgId}/` };
      return { storageConfigId: row.id, store: await storeOf(deps, row), prefix: keyPrefix(optionsOf(row).prefix) };
    },
    async forConfig(orgId, storageConfigId) {
      if (!storageConfigId) return deps.platform;
      const [row] = await deps.db
        .select()
        .from(storageConfigs)
        .where(and(eq(storageConfigs.id, storageConfigId), eq(storageConfigs.orgId, orgId)));
      if (!row) throw new NotFoundError("Storage settings not found");
      return storeOf(deps, row);
    },
  };
}

/** A stable code for a failed storage step (the app translates it). */
export function storageErrorCode(error: unknown): string {
  if (error instanceof ValidationError) return error.code;
  if (!(error instanceof StorageError)) return "storage.unexpected";
  return `storage.${error.code}`;
}

/** The English reason for a failed storage step (fallback of `storageErrorCode`). */
export function storageErrorText(error: unknown): string {
  if (error instanceof ValidationError) return error.message;
  if (!(error instanceof StorageError)) return "Unexpected failure talking to the storage.";
  switch (error.code) {
    case "auth":
      return "The access key or secret was not accepted.";
    case "bucket_missing":
      return "This bucket doesn't exist at this endpoint.";
    case "region":
      return "The region doesn't match the bucket's.";
    case "permission":
      return "The key has no permission for this operation.";
    case "network":
      return "Couldn't reach the endpoint.";
    case "invalid_endpoint":
      return "The endpoint isn't a valid address.";
    case "not_found":
      return "The test file didn't come back on read.";
    default:
      return `The storage answered with an error (${error.message.slice(0, 200)}).`;
  }
}

/** Settings plus keys (the stored ones when the input leaves them empty). */
async function resolveInput(deps: StorageDeps, orgId: string, input: S3Input) {
  const endpoint = withoutTrailingSlashes(input.endpoint.trim());
  const bucket = input.bucket.trim();
  const region = input.region.trim() || "auto";
  if (!bucket || !/^[a-z0-9][a-z0-9.-]{1,62}$/.test(bucket))
    throw new ValidationError("Invalid bucket name", "storage.invalid_bucket");
  await assertPublicHttpsUrl(endpoint, deps.resolveHost);
  let accessKeyId = input.accessKeyId?.trim() ?? "";
  let secretAccessKey = input.secretAccessKey?.trim() ?? "";
  if (!accessKeyId || !secretAccessKey) {
    const active = await activeConfig(deps.db, orgId);
    if (!active) throw new ValidationError("Give the access key and secret", "storage.credentials_required");
    accessKeyId ||= optionsOf(active).accessKeyId;
    secretAccessKey ||= await secretOf(deps, active);
  }
  const prefix = keyPrefix(input.prefix).replace(/\/$/, "") || null;
  const settings: S3Settings = { endpoint, region, bucket, pathStyle: input.pathStyle, accessKeyId, secretAccessKey };
  const fingerprint = sha256(JSON.stringify({ ...settings, prefix }));
  return { settings, prefix, fingerprint };
}

function failedAtFirstStep(error: string, code: string): StorageTestResult {
  const steps = (["write", "read", "list", "delete"] as const).map((step, i) => ({
    step,
    ok: false,
    error: i === 0 ? error : null,
    code: i === 0 ? code : null,
  }));
  return { ok: false, steps };
}

/** Write, read, list and delete a small probe object. */
async function probe(store: BlobStore, prefix: string): Promise<StorageTestResult> {
  const key = `${keyPrefix(prefix)}.agentes-probe/${randomToken(9)}`;
  const body = new TextEncoder().encode(`agentes.chat storage check ${new Date().toISOString()}`);
  const steps: StorageTestResult["steps"] = [];
  const step = async (name: StorageStep, run: () => Promise<void>) => {
    if (steps.some((s) => !s.ok)) {
      steps.push({ step: name, ok: false, error: null });
      return;
    }
    try {
      await run();
      steps.push({ step: name, ok: true, error: null });
    } catch (error) {
      steps.push({ step: name, ok: false, error: storageErrorText(error), code: storageErrorCode(error) });
    }
  };
  await step("write", () => store.put(key, body, { contentType: "text/plain" }));
  await step("read", async () => {
    const got = await store.get(key);
    if (!got) throw new StorageError("not_found", "probe missing");
    const same = Buffer.compare(Buffer.from(got.body), Buffer.from(body)) === 0;
    if (!same) throw new StorageError("other", "probe differs");
  });
  await step("list", async () => {
    const keys = await store.list(key);
    if (!keys.includes(key)) throw new StorageError("other", "the probe object is missing from the listing");
  });
  await step("delete", () => store.delete(key));
  return { ok: steps.every((s) => s.ok), steps };
}

/**
 * `POST …/storage/test` (admins): probes the bucket and remembers the result.
 * Only settings that passed can be switched on (`saveStorage`).
 */
export async function testStorage(
  deps: StorageDeps,
  actorId: string,
  orgId: string,
  input: S3Input,
): Promise<StorageTestResult> {
  await requirePermission(deps.db, actorId, orgId, "configure");
  const resolved = await resolveInput(deps, orgId, input).catch((error: unknown) => {
    if (error instanceof ValidationError) return error;
    throw error;
  });
  if (resolved instanceof ValidationError) return failedAtFirstStep(resolved.message, storageErrorCode(resolved));
  const result = await probe(s3Store(deps, resolved.settings), resolved.prefix ?? "").catch((error: unknown) =>
    failedAtFirstStep(storageErrorText(error), storageErrorCode(error)),
  );
  const id = Bun.randomUUIDv7();
  const { settings } = resolved;
  const sealed = await sealSecret(deps.keyWrappers[0] as KeyWrapper, settings.secretAccessKey, aadFor(orgId, id));
  await deps.db.transaction(async (tx) => {
    await tx.insert(storageConfigs).values({
      id,
      orgId,
      kind: "s3",
      options: {
        // Not part of the fingerprint: the same bucket picked under another name is still the same bucket.
        provider: STORAGE_PROVIDERS.find((p) => p === input.provider) ?? null,
        endpoint: settings.endpoint,
        region: settings.region,
        bucket: settings.bucket,
        prefix: resolved.prefix,
        pathStyle: settings.pathStyle,
        accessKeyId: settings.accessKeyId,
      },
      secretCiphertext: sealed.ciphertext,
      wrappedDataKey: sealed.wrappedDataKey,
      kekId: sealed.kekId,
      accessKeyHint: hint(settings.accessKeyId),
      secretHint: hint(settings.secretAccessKey),
      fingerprint: resolved.fingerprint,
      status: result.ok ? "tested" : "failed",
      lastError: result.steps.find((s) => s.error)?.error ?? null,
      verifiedAt: result.ok ? new Date() : null,
      createdByUserId: actorId,
    });
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: result.ok ? "storage.test_passed" : "storage.test_failed",
      target: { type: "storage_config", id },
      details: { endpoint: settings.endpoint, bucket: settings.bucket, region: settings.region },
    });
  });
  return result;
}

/**
 * `PUT …/storage` (admins). `agentes` switches back to platform storage;
 * `s3` switches on settings that passed `testStorage` (same settings and
 * keys, in the last 30 minutes). Files already stored keep reading from
 * where they were written; new ones go to the new storage.
 */
export async function saveStorage(
  deps: StorageDeps,
  actorId: string,
  orgId: string,
  input: { kind: "agentes" | "platform" } | { kind: "s3"; s3: S3Input },
): Promise<StorageView> {
  await requirePermission(deps.db, actorId, orgId, "configure");
  if (input.kind !== "s3") {
    await deps.db.transaction(async (tx) => {
      const off = await tx
        .update(storageConfigs)
        .set({ status: "inactive", updatedAt: new Date() })
        .where(and(eq(storageConfigs.orgId, orgId), eq(storageConfigs.status, "active")))
        .returning({ id: storageConfigs.id });
      if (off.length > 0) {
        await recordAudit(tx, {
          orgId,
          actor: { type: "person", id: actorId },
          action: "storage.reverted_to_platform",
          target: { type: "storage_config", id: off[0]?.id ?? null },
        });
      }
    });
    return getStorage(deps.db, actorId, orgId);
  }
  const { fingerprint } = await resolveInput(deps, orgId, input.s3);
  const current = await activeConfig(deps.db, orgId);
  if (current?.fingerprint === fingerprint) return getStorage(deps.db, actorId, orgId);
  const [tested] = await deps.db
    .select()
    .from(storageConfigs)
    .where(
      and(
        eq(storageConfigs.orgId, orgId),
        eq(storageConfigs.fingerprint, fingerprint),
        eq(storageConfigs.status, "tested"),
        gte(storageConfigs.createdAt, new Date(Date.now() - TEST_VALID_MS)),
      ),
    )
    .orderBy(desc(storageConfigs.createdAt))
    .limit(1);
  if (!tested)
    throw new ValidationError("Test the connection with these settings before turning it on", "storage.test_first");
  await deps.db.transaction(async (tx) => {
    await tx
      .update(storageConfigs)
      .set({ status: "inactive", updatedAt: new Date() })
      .where(and(eq(storageConfigs.orgId, orgId), eq(storageConfigs.status, "active")));
    await tx
      .update(storageConfigs)
      .set({ status: "active", updatedAt: new Date() })
      .where(eq(storageConfigs.id, tested.id));
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "storage.activated",
      target: { type: "storage_config", id: tested.id },
      details: { endpoint: optionsOf(tested).endpoint, bucket: optionsOf(tested).bucket },
    });
  });
  return getStorage(deps.db, actorId, orgId);
}

function migrationView(m: MigrationRow | undefined | null): StorageMigrationView | null {
  if (!m) return null;
  const { status, copied, total, error } = m;
  return { status, copied, total, error, waitsFor: status === "running" ? m.waitsFor : null };
}

/**
 * Whether a `running` migration has no job behind it any more (its worker died on its last attempt), so asking again
 * starts it over instead of answering "running" forever. `runMigration` writes `updatedAt` after every file it copies, and every part
 * of a big one.
 */
function migrationStalled(m: MigrationRow, now: Date): boolean {
  return now.getTime() - m.updatedAt.getTime() > 10 * 60_000;
}

async function latestMigration(db: Database, orgId: string) {
  const [m] = await db
    .select()
    .from(storageMigrations)
    .where(eq(storageMigrations.orgId, orgId))
    .orderBy(desc(storageMigrations.createdAt))
    .limit(1);
  return m ?? null;
}

/** `GET …/storage` (admins): settings with hints only, never keys. */
export async function getStorage(db: Database, actorId: string, orgId: string): Promise<StorageView> {
  await requirePermission(db, actorId, orgId, "configure");
  const [active, migration] = await Promise.all([activeConfig(db, orgId), latestMigration(db, orgId)]);
  if (!active) return { kind: "agentes", s3: null, migration: migrationView(migration) };
  const o = optionsOf(active);
  return {
    kind: "s3",
    s3: {
      provider: o.provider,
      endpoint: o.endpoint,
      region: o.region,
      bucket: o.bucket,
      prefix: o.prefix,
      pathStyle: o.pathStyle,
      accessKeyIdHint: active.accessKeyHint,
      secretHint: active.secretHint,
    },
    migration: migrationView(migration),
  };
}

/** What a workspace's files take, in bytes (`storedBytes`). */
export interface StoredBytes {
  /**
   * On this server's storage (its folder, its database or the Cloud's storage), files in the trash and the
   * workspace's own bucket left out: what a storage limit counts.
   */
  platformBytes: number;
  /** In the workspace's own buckets (the one in use and any it used before), the trash left out too. */
  ownBucketBytes: number;
}

/**
 * The statements `storedBytes` runs, the Drive's and the skills', exported for the test that reads their plans.
 * `instanceStoredBytes` sums the same rows for every workspace at once: what changes here changes there.
 */
export const storedBytesQueries = (db: Executor, orgId: string) =>
  [
    db
      .select({
        platform: sql<string>`coalesce(sum(${artifactVersions.size}) filter (where ${artifactVersions.storageConfigId} is null), 0)`,
        own: sql<string>`coalesce(sum(${artifactVersions.size}) filter (where ${artifactVersions.storageConfigId} is not null), 0)`,
      })
      .from(artifactVersions)
      .innerJoin(artifacts, eq(artifacts.id, artifactVersions.artifactId))
      // The workspace on both sides, so each is read through its index, whatever else the server holds.
      .where(and(eq(artifactVersions.orgId, orgId), eq(artifacts.orgId, orgId), isNull(artifacts.deletedAt))),
    db
      .select({
        platform: sql<string>`coalesce(sum(${skillFiles.size}) filter (where ${skillFiles.storageConfigId} is null), 0)`,
        own: sql<string>`coalesce(sum(${skillFiles.size}) filter (where ${skillFiles.storageConfigId} is not null), 0)`,
      })
      .from(skillFiles)
      .where(and(eq(skillFiles.orgId, orgId), isNotNull(skillFiles.blobKey))),
    db
      .select({
        platform: sql<string>`coalesce(sum(${voiceClips.size}) filter (where ${voiceClips.storageConfigId} is null), 0)`,
        own: sql<string>`coalesce(sum(${voiceClips.size}) filter (where ${voiceClips.storageConfigId} is not null), 0)`,
      })
      .from(voiceClips)
      .where(and(eq(voiceClips.orgId, orgId), isNull(voiceClips.audioDeletedAt))),
    // Live files' pictures (ADR 0196 §8), out of the trash like the versions.
    db
      .select({
        platform: sql<string>`coalesce(sum(${liveAssets.size}) filter (where ${liveAssets.storageConfigId} is null), 0)`,
        own: sql<string>`coalesce(sum(${liveAssets.size}) filter (where ${liveAssets.storageConfigId} is not null), 0)`,
      })
      .from(liveAssets)
      .innerJoin(artifacts, eq(artifacts.id, liveAssets.artifactId))
      .where(and(eq(liveAssets.orgId, orgId), eq(artifacts.orgId, orgId), isNull(artifacts.deletedAt))),
    // Live files' documents, kept in this server's database whatever storage the workspace uses (ADR 0196 §4).
    db
      .select({ platform: sql<string>`coalesce(sum(${liveDocs.stateBytes}), 0)`, own: sql<string>`0` })
      .from(liveDocs)
      .innerJoin(artifacts, eq(artifacts.id, liveDocs.artifactId))
      .where(and(eq(liveDocs.orgId, orgId), eq(artifacts.orgId, orgId), isNull(artifacts.deletedAt))),
    // Its apps' own tables, in this server's database whatever storage the workspace uses (ADR 0404 §10).
    db
      .select({ platform: sql<string>`coalesce(sum(${workspaceAppDatabases.bytes}), 0)`, own: sql<string>`0` })
      .from(workspaceAppDatabases)
      .where(eq(workspaceAppDatabases.orgId, orgId)),
    // What the Versions of its apps are made of (ADR 0403 §9), a file they share once.
    db
      .select({
        platform: sql<string>`coalesce(sum(${workspaceAppFiles.size}) filter (where ${workspaceAppFiles.storageConfigId} is null), 0)`,
        own: sql<string>`coalesce(sum(${workspaceAppFiles.size}) filter (where ${workspaceAppFiles.storageConfigId} is not null), 0)`,
      })
      .from(workspaceAppFiles)
      .where(eq(workspaceAppFiles.orgId, orgId)),
    // The files its apps keep (ADR 0415), by the totals each app has of them.
    db
      .select({
        platform: sql<string>`coalesce(sum(${workspaceAppStoredTotals.platformBytes}), 0)`,
        own: sql<string>`coalesce(sum(${workspaceAppStoredTotals.ownBytes}), 0)`,
      })
      .from(workspaceAppStoredTotals)
      .where(eq(workspaceAppStoredTotals.orgId, orgId)),
  ] as const;

/**
 * What a workspace's files take, summed from the size each one recorded when it was written: no bucket is listed and
 * no folder walked. It counts every version kept of the Drive's files (uploads, what agents make or bring from their
 * computers, files attached to messages, issues and wiki pages) and every stored file of its skills, deleted skills'
 * included, as their files stay, the voice recordings still kept, live files' pictures and documents (ADR 0196), what
 * the Versions of its apps are made of (ADR 0403) and the files its apps keep (ADR 0415).
 * Left out: the Drive's trash, which goes for good after 30 days; the workspace's
 * logo, connectors' icons and people's photos, small and with no size on record; the old copies a copy between
 * storages (`runMigration`) leaves where the files were.
 */
export async function storedBytes(db: Executor, orgId: string): Promise<StoredBytes> {
  const sums = await Promise.all(storedBytesQueries(db, orgId));
  let platformBytes = 0;
  let ownBucketBytes = 0;
  for (const [sum] of sums) {
    platformBytes += Number(sum?.platform ?? 0);
    ownBucketBytes += Number(sum?.own ?? 0);
  }
  return { platformBytes, ownBucketBytes };
}

/** What the files of every workspace on this server's storage take together (`instanceStoredBytes`). */
export interface InstanceStoredBytes {
  /** `storedBytes`' platform bytes, summed over the workspaces whose new files go to this server's storage. */
  storageBytes: number;
  /** How many workspaces that sum is of: each has at least one byte counted. */
  workspaces: number;
  /** How many workspaces send new files to a bucket of their own: left out whole. */
  ownStorageWorkspaces: number;
}

/**
 * `storedBytes`' platform bytes for the whole instance: the rows `storedBytesQueries` sums for one workspace, summed
 * for all of them at once, so a change to what one counts is a change to the other. A workspace with a bucket of its
 * own is left out with whatever it still keeps here (files written before the bucket and not copied to it, live
 * files' documents, apps' tables). No index holds a file's size, so every row of the eight tables is read: it runs as a `heavyRead`.
 */
export async function instanceStoredBytes(db: Database): Promise<InstanceStoredBytes> {
  // Out of the Drive's trash, the workspace matched on both sides as for one workspace.
  const kept = (orgId: unknown, artifactId: unknown) =>
    sql`join ${artifacts} on ${artifacts.id} = ${artifactId} and ${artifacts.orgId} = ${orgId}
      and ${artifacts.deletedAt} is null`;
  const [total] = rowsOf<{ storageBytes: number | null; workspaces: number; ownStorageWorkspaces: number }>(
    await heavyRead(
      db,
      sql`
      with own as (
        select ${storageConfigs.orgId} as org_id from ${storageConfigs} where ${storageConfigs.status} = 'active'
      ), files as (
        select ${artifactVersions.orgId} as org_id, ${artifactVersions.size} as bytes from ${artifactVersions}
          ${kept(artifactVersions.orgId, artifactVersions.artifactId)}
          where ${artifactVersions.storageConfigId} is null
        union all
        select ${skillFiles.orgId}, ${skillFiles.size} from ${skillFiles}
          where ${skillFiles.storageConfigId} is null and ${skillFiles.blobKey} is not null
        union all
        select ${voiceClips.orgId}, ${voiceClips.size} from ${voiceClips}
          where ${voiceClips.storageConfigId} is null and ${voiceClips.audioDeletedAt} is null
        union all
        select ${liveAssets.orgId}, ${liveAssets.size} from ${liveAssets}
          ${kept(liveAssets.orgId, liveAssets.artifactId)}
          where ${liveAssets.storageConfigId} is null
        union all
        select ${liveDocs.orgId}, ${liveDocs.stateBytes} from ${liveDocs}
          ${kept(liveDocs.orgId, liveDocs.artifactId)}
        union all
        select ${workspaceAppFiles.orgId}, ${workspaceAppFiles.size} from ${workspaceAppFiles}
          where ${workspaceAppFiles.storageConfigId} is null
        union all
        select ${workspaceAppDatabases.orgId}, ${workspaceAppDatabases.bytes} from ${workspaceAppDatabases}
        union all
        select ${workspaceAppStoredTotals.orgId}, ${workspaceAppStoredTotals.platformBytes} from ${workspaceAppStoredTotals}
      ), per_org as (
        select org_id, sum(bytes) as bytes from files
        where org_id not in (select org_id from own)
        group by org_id having sum(bytes) > 0
      )
      select sum(bytes)::float8 as "storageBytes", count(*)::int as workspaces,
        (select count(*)::int from own) as "ownStorageWorkspaces"
      from per_org`,
    ),
  );
  return {
    // No workspace with a byte counted sums to null.
    storageBytes: total?.storageBytes ?? 0,
    workspaces: total?.workspaces ?? 0,
    ownStorageWorkspaces: total?.ownStorageWorkspaces ?? 0,
  };
}

export async function getMigration(db: Database, actorId: string, orgId: string) {
  await requirePermission(db, actorId, orgId, "configure");
  return migrationView(await latestMigration(db, orgId));
}

/** What isn't where new files go, kept or on its way: what a move counts. */
async function stillElsewhere(db: Database, orgId: string, target: string | null): Promise<StillThere> {
  const all = await standingElsewhere(db, orgId, target);
  for (const kind of KEPT_KINDS) {
    const left = await kind.left(db, orgId, target);
    all.files += left.files;
    all.bytes += left.bytes;
  }
  return all;
}

/** The job of a move that was just made `running`, and its line in the audit log. */
async function queueMove(tx: Executor, move: MigrationRow, actor: AuditEntry["actor"], how: "started" | "resumed") {
  const { id, orgId, toStorageConfigId, total } = move;
  await enqueue(tx, {
    ...{ orgId, kind: "storage.migrate", payload: { migrationId: id }, maxAttempts: 3 },
    dedupeKey: `storage.migrate:${id}:${Date.now()}`,
  });
  await recordAudit(tx, {
    ...{ orgId, actor, action: `storage.migration_${how}` },
    target: { type: "storage_migration", id },
    details: { toStorageConfigId, total },
  });
}

/**
 * `POST …/storage/migrate` (admins): copies existing files to the current
 * storage and repoints them (job `storage.migrate`). A failed or interrupted
 * migration resumes where it stopped; a running one is returned as is.
 */
export async function startMigration(deps: StorageDeps, actorId: string, orgId: string) {
  await requirePermission(deps.db, actorId, orgId, "configure");
  const target = (await activeConfig(deps.db, orgId))?.id ?? null;
  const last = await latestMigration(deps.db, orgId);
  // A running one is returned as is (asked twice, two jobs would copy the same files and count each twice), unless
  // nothing is behind it any more.
  if (last?.status === "running" && !migrationStalled(last, new Date())) {
    return migrationView(last) as StorageMigrationView;
  }
  const { files: remaining, bytes } = await stillElsewhere(deps.db, orgId, target);
  // Back onto this server's storage, the files it copies count against its limit.
  if (target === null && bytes > 0) await assertStorageRoom(deps.db, orgId, bytes, { daily: false });
  const resume = last && last.status !== "done" && last.toStorageConfigId === target ? last : null;
  const migration = await deps.db.transaction(async (tx) => {
    let row: MigrationRow | undefined;
    if (resume) {
      [row] = await tx
        .update(storageMigrations)
        .set({
          status: "running",
          error: null,
          waitsFor: null,
          total: resume.copied + remaining,
          updatedAt: new Date(),
        })
        .where(eq(storageMigrations.id, resume.id))
        .returning();
    } else {
      [row] = await tx
        .insert(storageMigrations)
        .values({ orgId, toStorageConfigId: target, total: remaining, startedByUserId: actorId })
        .returning();
    }
    if (!row) throw new Error("storage migration write returned nothing");
    await queueMove(tx, row, { type: "person", id: actorId }, resume ? "resumed" : "started");
    return row;
  });
  return migrationView(migration) as StorageMigrationView;
}

/**
 * Job `org.files.purge` (ADR 0019): a deleted workspace's files leave platform storage, its Drive, skills and
 * connector icons (`orgs/{orgId}/`) and its logo (`org-logos/{orgId}/`), each folder at once where the store can
 * (`FILES_DIR`), else up to `limit` keys of each per run. True when a page came back full, so more may be left. A
 * bucket the workspace brought is its own and stays as it is.
 */
export async function purgeOrgFiles(deps: StorageDeps, orgId: string, limit = 1000): Promise<boolean> {
  // Irreversible: never for a workspace that still exists.
  const [alive] = await deps.db
    .select({ id: schema.organizations.id })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId));
  if (alive) return false;
  return purgePrefixes(deps.platform, [`orgs/${orgId}/`, `org-logos/${orgId}/`], limit);
}

/**
 * Job `user.files.purge`: a deleted account's photos (`avatars/{userId}/`) leave platform storage. A new photo replaces
 * the last one, so one page holds them all.
 */
export async function purgeUserFiles(deps: StorageDeps, userId: string) {
  // Irreversible: never for an account that still exists.
  const [alive] = await deps.db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.id, userId));
  if (!alive) await purgePrefixes(deps.platform, [`avatars/${userId}/`], 1000);
}

/** Deletes what is under each prefix, a page of `limit` keys each where the store can't take a folder at once. */
async function purgePrefixes(platform: BlobStore, prefixes: string[], limit: number) {
  if (platform.deletePrefix) {
    for (const prefix of prefixes) await platform.deletePrefix(prefix);
    return false;
  }
  let full = false;
  for (const prefix of prefixes) {
    const keys = await platform.list(prefix, limit);
    for (const key of keys) await platform.delete(key);
    full ||= keys.length >= limit;
  }
  return full;
}

/** Looks once more at the storage a workspace's finished move left (`lookAgain`). */
export const MOVE_LOOK_JOB = "storage.look_again";
/** How often a move looks whether what it waits for has ended. */
const MOVE_WAITS_MS = 60_000;

/**
 * Job `storage.migrate`: copies everything of `KEPT_KINDS` in batches, saving progress after each object, then again until
 * nothing came since. Throws `BusyJobError`, and is due again a minute later, while a file is still on its way to the old
 * storage (`PASSING_KINDS`): until then it isn't done with it.
 */
export async function runMigration(deps: StorageDeps, migrationId: string, options: { batch?: number } = {}) {
  const { db } = deps;
  const [m] = await db.select().from(storageMigrations).where(eq(storageMigrations.id, migrationId));
  if (m?.status !== "running") return;
  let { copied } = m;
  const save = (set: Partial<typeof storageMigrations.$inferInsert> = {}) =>
    db
      .update(storageMigrations)
      .set({ copied, updatedAt: new Date(), ...set })
      .where(eq(storageMigrations.id, m.id));
  const blobs = createBlobStoreResolver(deps);
  const lost = new Set<string>();
  const gone = new Set<string | null>();
  for (let again = false; ; again = true) {
    const to = await blobs.forOrg(m.orgId);
    if (to.storageConfigId !== m.toStorageConfigId) {
      await save({ status: "failed", error: "The storage settings changed during the copy." });
      return;
    }
    // Asked before the files are: what ends in between is a file by the time they are gone through.
    const onTheirWay = await standingElsewhere(db, m.orgId, m.toStorageConfigId);
    if (!onTheirWay.waitsFor) await save({ waitsFor: null });
    const before = copied;
    const move: StorageMove = {
      ...{ db, orgId: m.orgId, blobs, to, batch: options.batch ?? 50, again, lost, gone },
      moved: (files) => {
        copied += files;
        return save();
      },
      beat: () => save(),
    };
    try {
      for (const kind of KEPT_KINDS) await kind.move(move);
    } catch (error) {
      await save({ status: "failed", error: storageErrorText(error) });
      return;
    }
    if (onTheirWay.files > 0) {
      await save({ waitsFor: onTheirWay.waitsFor });
      throw new BusyJobError("files on their way to the old storage are waited for", MOVE_WAITS_MS);
    }
    if (again && copied === before) break;
  }
  await save({ status: "done", total: copied, finishedAt: new Date() });
}

/**
 * Each hour: has every workspace's last move looked at once more, an hour after it ended. A request that asked where files
 * go before the storage changed may write its file down after the move is done; and until 2026-12-27 a move left skills'
 * files, and what the trash held, behind. Once for each move, by the job's key. Returns how many it queued.
 */
export async function enqueueMoveLooks(db: Database, now = new Date()): Promise<number> {
  const ended = rowsOf<{ id: string; orgId: string }>(
    await db.execute(sql`select id, org_id as "orgId" from (
        select distinct on (org_id) id, org_id, status, finished_at from ${storageMigrations}
        order by org_id, created_at desc
      ) last where status = 'done' and finished_at < ${new Date(now.getTime() - 60 * 60_000)}`),
  );
  return enqueueBatch(
    db,
    ended.map(({ id, orgId }) => ({
      ...{ orgId, kind: MOVE_LOOK_JOB, payload: { migrationId: id } },
      dedupeKey: `${MOVE_LOOK_JOB}:${id}`,
    })),
  );
}

/**
 * Job `MOVE_LOOK_JOB`: takes a finished move up again where something is still in the old storage and the workspace still
 * uses the one it moved to. Where this server has no room for it, it stays where it is and is read from there.
 */
export async function lookAgain(deps: StorageDeps, migrationId: string): Promise<void> {
  const { db } = deps;
  const [m] = await db.select().from(storageMigrations).where(eq(storageMigrations.id, migrationId));
  if (m?.status !== "done" || (await latestMigration(db, m.orgId))?.id !== m.id) return;
  const target = (await activeConfig(db, m.orgId))?.id ?? null;
  if (target !== m.toStorageConfigId) return;
  const { files, bytes } = await stillElsewhere(db, m.orgId, target);
  if (files === 0) return;
  if (target === null && bytes > 0) {
    const room = await assertStorageRoom(db, m.orgId, bytes, { daily: false }).then(
      () => true,
      (error) => {
        if (error instanceof ConflictError) return false;
        throw error;
      },
    );
    if (!room) return;
  }
  await db.transaction(async (tx) => {
    const [taken] = await tx
      .update(storageMigrations)
      .set({ status: "running", total: m.copied + files, finishedAt: null, updatedAt: new Date() })
      .where(and(eq(storageMigrations.id, m.id), eq(storageMigrations.status, "done")))
      .returning();
    if (taken) await queueMove(tx, taken, { type: "system", id: null }, "resumed");
  });
}

/**
 * Job `DROP_OLD_COPY_JOB`: a file that moved off this server's storage leaves it, with the words kept beside it, once
 * whoever had begun to read it there is done. A copy never takes a name that was used before, so nothing new is under it.
 */
export async function dropOldCopy({ db, platform }: StorageDeps, orgId: string, blobKey: string): Promise<void> {
  if (await isKeptHere(db, orgId, blobKey)) return;
  if (await isAwaitedHere(db, orgId, blobKey))
    throw new BusyJobError("a computer has yet to fetch this file", OLD_COPY_MS);
  await platform.delete(blobKey);
  await platform.delete(transcriptKey(blobKey));
}
