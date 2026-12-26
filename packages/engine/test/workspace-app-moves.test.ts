/** What the Versions of a workspace's apps are made of, on their way to another storage and back (ADR 0403 §5, ADR 0019). */
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type BlobStore, createMemoryRateLimiter } from "@agenteschat/adapters";
import { createFakeAppSandbox } from "@agenteschat/adapters/app-sandbox-fake";
import { asc, eq, schema } from "@agenteschat/db";
import { source } from "../../adapters/test/app-build-contract";
import {
  type AppVersionDeps,
  appDownloadFile,
  askAppDownload,
  createJobHandlers,
  drainOutbox,
  getMigration,
  runMigration,
  type StorageDeps,
  saveStorage,
  startMigration,
  submitAppVersion,
  testStorage,
} from "../src/index";
import { checkAppFiles, readAppFile } from "../src/workspace-apps/files";
import { appVersionFiles } from "../src/workspace-apps/versions";
import { type Fixture, setup } from "./fixtures";

setDefaultTimeout(60_000);
const { storageMigrations, workspaceAppDownloads, workspaceAppFiles, workspaceApps, workspaceAppVersions } = schema;
const BUCKET = {
  ...{ endpoint: "https://s3.example.com", region: "us-east-1", bucket: "acme-files", prefix: "agentes" },
  ...{ pathStyle: true, accessKeyId: "AKIATEST", secretAccessKey: "secret-test-key-123456" },
};
const app = (says: string) =>
  source({
    "index.ts": `import { defineApp, query, z } from "@agenteschat/app";
export default defineApp({ name: "Orders", description: "Keeps the orders", language: "en", tools: {
  list: query({ description: "Reads", input: z.object({}) }, async () => [${JSON.stringify(says)}]),
} });
`,
    "page.tsx": `export default function Page() { return <p>${says}</p>; }\n`,
  });

const sandbox = createFakeAppSandbox();
afterAll(() => sandbox.close());

let f: Fixture;
let deps: AppVersionDeps;
/** This server's storage, as the engine has it: `before` stands in the way of every use of it. */
let before: (what: "get" | "put" | "delete", key: string) => Promise<void> | void;
let storage: StorageDeps;
let appId: string;
beforeEach(async () => {
  f = await setup();
  before = () => {};
  const { platformBlobs: kept } = f;
  const platform: BlobStore = {
    ...kept,
    get: async (key) => Promise.resolve(before("get", key)).then(() => kept.get(key)),
    put: async (key, ...rest) => Promise.resolve(before("put", key)).then(() => kept.put(key, ...rest)),
    delete: async (key) => Promise.resolve(before("delete", key)).then(() => kept.delete(key)),
  };
  storage = Object.assign(f.storage, { platform });
  deps = {
    db: f.db,
    blobs: f.artifactDeps.blobs,
    appSandbox: sandbox,
    rateLimiter: createMemoryRateLimiter(),
    pubsub: f.pubsub,
  };
  const [row] = await f.db
    .insert(workspaceApps)
    .values({ orgId: f.org.id, handle: "orders", name: "Orders", ownerUserId: f.owner.id })
    .returning();
  appId = row?.id as string;
});
afterEach(() => f.close());

const submit = async (says: string, base: number | null = null) => {
  const change = { orgId: f.org.id, appId, base, files: app(says), message: says, by: { userId: f.owner.id } };
  const kept = await submitAppVersion(deps, change);
  if (!kept.ok) throw new Error(JSON.stringify(kept));
  return kept;
};
const use = async (where: "bucket" | "platform") => {
  if (where === "platform") return saveStorage(storage, f.owner.id, f.org.id, { kind: "platform" });
  expect((await testStorage(storage, f.owner.id, f.org.id, BUCKET)).ok).toBe(true);
  return saveStorage(storage, f.owner.id, f.org.id, { kind: "s3", s3: BUCKET });
};
const move = async () => {
  await startMigration(storage, f.owner.id, f.org.id);
  const [begun] = await f.db.select().from(storageMigrations).where(eq(storageMigrations.status, "running"));
  await runMigration(storage, begun?.id as string, { batch: 3 });
  return getMigration(f.db, f.owner.id, f.org.id);
};
const bucket = () => f.s3.buckets.get("acme-files") as Map<string, unknown>;
const rows = () => f.db.select().from(workspaceAppFiles).orderBy(asc(workspaceAppFiles.id));
const here = () => f.platformBlobs.list(`orgs/${f.org.id}/workspace-apps/`);
const ROLES = ["source", "package", "program", "page", "map"] as const;
/** Every file of every Version, by what is in it. */
const everything = async () => {
  const versions = await f.db.select().from(workspaceAppVersions).orderBy(asc(workspaceAppVersions.number));
  const all: string[] = [];
  for (const version of versions)
    for (const role of ROLES)
      for (const { path, data } of await appVersionFiles(deps, version, role))
        all.push(`${version.number} ${role} ${path} ${Bun.hash(data)}`);
  return all;
};

describe("a workspace that changes where its files are", () => {
  test("takes every file of every Version along, its built ones and their maps too, and brings them back", async () => {
    await submit("one");
    await submit("two", 1);
    const all = await everything();
    expect(new Set(all.map((line) => line.split(" ")[1]))).toEqual(new Set(["source", "program", "page", "map"]));
    const { length } = await rows();
    await use("bucket");
    // Nothing moved yet, and a new one is there at once.
    await submit("three", 2);
    const more = await everything();
    expect(more).toEqual(expect.arrayContaining(all));

    expect(await move()).toEqual({ status: "done", copied: length, total: length, error: null });
    expect(await here()).toEqual([]);
    // The old storage is closed.
    before = () => Promise.reject(new Error("closed"));
    expect(await everything()).toEqual(more);

    before = () => {};
    await use("platform");
    const back = (await rows()).length;
    expect(await move()).toEqual({ status: "done", copied: back, total: back, error: null });
    bucket().clear();
    expect(await everything()).toEqual(more);
  });

  test("goes on where it was cut, and every Version can be read meanwhile", async () => {
    await submit("one");
    await submit("two", 1);
    const all = await everything();
    const { length } = await rows();
    await use("bucket");
    let left = 9;
    before = (what) => (what === "get" && left-- <= 0 ? Promise.reject(new Error("away")) : undefined);
    const cut = await move();
    expect(cut).toMatchObject({ status: "failed", total: length });
    expect(cut?.copied).toBeGreaterThan(0);
    expect(cut?.copied).toBeLessThan(length);
    before = () => {};
    expect(await everything()).toEqual(all);
    expect(await here()).toHaveLength(length - (cut?.copied ?? 0));

    expect(await move()).toEqual({ status: "done", copied: length, total: length, error: null });
    expect(await everything()).toEqual(all);
    expect(await here()).toEqual([]);
  });

  test("leaves a file readable to whoever looked up where it was before it moved", async () => {
    await submit("one");
    const stale = await rows();
    await use("bucket");
    await move();
    for (const file of stale) expect((await readAppFile(deps, f.org.id, file)).byteLength).toBe(file.size);
    expect((await rows()).every(({ lostAt }) => lostAt === null)).toBe(true);
  });

  test("has a Version that is being kept as it changes in the new storage", async () => {
    let changed = false;
    before = async (what, key) => {
      if (what !== "put" || changed || !key.includes("/workspace-apps/")) return;
      changed = true;
      await use("bucket");
    };
    await submit("one");
    expect(changed).toBe(true);
    expect((await rows()).every(({ storageConfigId }) => storageConfigId !== null)).toBe(true);
    expect(await here()).toEqual([]);
    expect(await everything()).not.toEqual([]);
  });

  test("moves the others where the storage lost one, which is built again into the new storage", async () => {
    await submit("one");
    const all = await everything();
    const [version] = await f.db.select().from(workspaceAppVersions);
    await f.db.update(workspaceApps).set({ liveVersionId: version?.id }).where(eq(workspaceApps.id, appId));
    const page = (
      await f.db
        .select({ key: workspaceAppFiles.blobKey, role: schema.workspaceAppVersionFiles.role })
        .from(workspaceAppFiles)
        .innerJoin(schema.workspaceAppVersionFiles, eq(schema.workspaceAppVersionFiles.fileId, workspaceAppFiles.id))
    ).find(({ role }) => role === "page");
    await f.platformBlobs.delete(page?.key as string);
    await use("bucket");
    expect(await move()).toMatchObject({ status: "done", copied: all.length, total: all.length });
    expect((await rows()).filter(({ lostAt }) => lostAt !== null)).toHaveLength(1);

    await drainOutbox(f.db, handlers());
    expect((await rows()).every(({ lostAt, storageConfigId }) => lostAt === null && storageConfigId !== null)).toBe(
      true,
    );
    expect(await everything()).toEqual(all);
  });

  test("leaves nothing of a file that goes while it is copied", async () => {
    await submit("one");
    await use("bucket");
    before = async (what) => {
      if (what === "get") await f.db.delete(workspaceApps).where(eq(workspaceApps.id, appId));
    };
    expect(await move()).toMatchObject({ status: "done" });
    expect([...bucket().keys()].filter((key) => key.includes("workspace-apps"))).toEqual([]);
  });

  test("takes along the zip of an app's files that somebody asked for, which goes with its day", async () => {
    await f.db.insert(schema.workspaceAppStoredTotals).values({ appId, orgId: f.org.id, files: 1, platformBytes: 3 });
    await f.db.insert(schema.workspaceAppStoredFiles).values({
      ...{ orgId: f.org.id, appId, path: "a.txt", state: "live", contentType: "text/plain", size: 3 },
      ...{ partSize: 0, blobKey: "a", crc: 0, sha256: "0".repeat(64) },
    });
    await f.platformBlobs.put("a", new TextEncoder().encode("abc"), { contentType: "text/plain" });
    const mine = { orgId: f.org.id, userId: f.owner.id, appId, what: "files" as const };
    await askAppDownload(deps, mine);
    await drainOutbox(f.db, handlers());
    const read = async () => {
      const { store, key, size } = await appDownloadFile(deps, mine);
      const body = (await store.get(key))?.body;
      expect(body?.byteLength).toBe(size);
      return Bun.hash(body as Uint8Array);
    };
    const zip = await read();
    await use("bucket");
    expect(await move()).toMatchObject({ status: "done" });
    before = () => Promise.reject(new Error("closed"));
    expect(await read()).toBe(zip);
    expect(await here()).toEqual([]);
    before = () => {};
    await drainOutbox(f.db, handlers(), { now: new Date(Date.now() + 25 * 3_600_000) });
    expect(await f.db.select().from(workspaceAppDownloads)).toEqual([]);
    expect([...bucket().keys()].filter((key) => key.includes("/downloads/"))).toEqual([]);
  });
});
const handlers = () =>
  createJobHandlers({
    ...f.jobDeps,
    appSandbox: sandbox,
    appFiles: (one) => checkAppFiles({ ...deps, haltOn: async () => {} }, one),
  });
