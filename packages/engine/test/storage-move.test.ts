/** Everything a workspace has in the storage it chose, on its way to another (ADR 0019, addendum of 2026-12-27). */
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { type BlobStore, StorageError } from "@agenteschat/adapters";
import { and, eq, isNotNull, isNull, rowsOf, schema, sql } from "@agenteschat/db";
import { UPLOAD_PART_BYTES } from "@agenteschat/tokens/files";
import {
  acceptVoiceClip,
  createFileArtifact,
  deleteArtifact,
  deleteSkill,
  drainOutbox,
  enqueueMoveLooks,
  fileForModel,
  filePartSlot,
  finishFileUpload,
  getArtifact,
  getMigration,
  getSkillFile,
  KEPT_KINDS,
  offerPull,
  openFilePull,
  PASSING_KINDS,
  purgeArtifactNow,
  purgeDeletedArtifacts,
  putFilePart,
  restoreArtifact,
  saveSkill,
  saveStorage,
  setOrgLimits,
  startFileUpload,
  startMigration,
  sweepExpiredVoice,
  testStorage,
  writeSkillVersion,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

setDefaultTimeout(60_000);
const HOUR = 3_600_000;
const BUCKET = {
  ...{ endpoint: "https://s3.example.com", region: "us-east-1", bucket: "acme-files", prefix: "agentes" },
  ...{ pathStyle: true, accessKeyId: "AKIATEST", secretAccessKey: "secret-test-key-123456" },
};
const { artifactVersions, callRecordings, fileUploads, liveAssets, machineFilePulls, skillFiles, storageMigrations } =
  schema;

let f: Fixture;
/** This server's storage, as the engine has it: `before` stands in the way of every use of it. */
let before: (what: "get" | "put" | "delete", key: string) => Promise<void> | void;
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
  Object.assign(f.storage, { platform });
});
afterEach(async () => {
  setSystemTime();
  await f.close();
});

const me = () => ({ type: "person" as const, userId: f.owner.id });
const bytes = (text: string) => new TextEncoder().encode(text);
const use = async (where: "platform" | "acme-files" | "acme-new") => {
  if (where === "platform") return saveStorage(f.storage, f.owner.id, f.org.id, { kind: "platform" });
  const s3 = { ...BUCKET, bucket: where };
  expect((await testStorage(f.storage, f.owner.id, f.org.id, s3)).ok).toBe(true);
  return saveStorage(f.storage, f.owner.id, f.org.id, { kind: "s3", s3 });
};
const status = () => getMigration(f.db, f.owner.id, f.org.id);
/** What is due by then: a move that waits is due again a minute later, an old copy after an hour. */
const work = (inMs = 0) => drainOutbox(f.db, f.handlers, inMs ? { now: new Date(Date.now() + inMs) } : {});
const move = async () => {
  await startMigration(f.storage, f.owner.id, f.org.id);
  await work();
  return status();
};
const here = () => f.platformBlobs.list(`orgs/${f.org.id}/`);
const closed = () => Promise.reject(new Error("closed"));

const save = (files: Record<string, string>, body = "Follow the template.") =>
  saveSkill({ db: f.db, blobs: f.artifactDeps.blobs }, f.owner.id, f.org.id, {
    ...{ name: "weekly-report", description: "Writes the week's report.", body, metadata: {}, source: "manual" },
    files: Object.entries(files).map(([path, text]) => ({ path, data: bytes(text) })),
  });
const read = async (skillId: string, path: string, version?: number) =>
  (await getSkillFile({ db: f.db, blobs: f.artifactDeps.blobs }, f.owner.id, f.org.id, skillId, path, version)).content;
/** A new version with the files of the last one, which it shares with it: an agent's change, or an undo. */
const change = async (skillId: string, body: string) => {
  const [row] = await f.db.select().from(schema.skills).where(eq(schema.skills.id, skillId));
  return writeSkillVersion(f.db, row as NonNullable<typeof row>, { body });
};

describe("a skill's files", () => {
  test("of every version move with the workspace, what versions share once, and come back", async () => {
    const { id } = await save({ "a.md": "first", "b.md": "both" });
    await change(id, "Follow it closely.");
    await save({ "a.md": "third" });
    const all = async () => [
      await read(id, "a.md", 1),
      await read(id, "b.md", 2),
      await read(id, "a.md", 2),
      await read(id, "a.md"),
    ];
    const were = ["first", "both", "first", "third"];
    await use("acme-files");
    expect(await all()).toEqual(were);

    expect(await move()).toEqual({ status: "done", copied: 3, total: 3, error: null, waitsFor: null });
    before = closed;
    expect(await all()).toEqual(were);
    before = () => {};
    await work(2 * HOUR);
    expect(await here()).toEqual([]);

    await use("platform");
    expect(await move()).toMatchObject({ status: "done", copied: 3, total: 3 });
    f.s3.buckets.get("acme-files")?.clear();
    expect(await all()).toEqual(were);
    // What was put back under way of an earlier move's old copies stays.
    await work(3 * HOUR);
    expect(await all()).toEqual(were);
  });

  test("in the trash move too, for it comes back whole when it is saved again", async () => {
    const { id } = await save({ "a.md": "first" });
    await deleteSkill(f.db, f.owner.id, f.org.id, id);
    await use("acme-files");
    expect(await move()).toMatchObject({ status: "done", copied: 1 });
    before = closed;
    await save({ "b.md": "second" });
    expect(await read(id, "a.md", 1)).toBe("first");
  });

  test("are read all the while a move runs or was cut, one saved meanwhile goes to the new storage, and it goes on", async () => {
    const files = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`f${i}.md`, `text ${i}`]));
    const { id } = await save(files);
    const all = () => Promise.all(Object.keys(files).map((path) => read(id, path, 1)));
    await use("acme-files");
    let reads = 0;
    let during: string[] = [];
    before = async (what) => {
      if (what !== "get") return;
      if (++reads === 12) {
        const mine = before;
        before = () => {};
        during = await all();
        await save({ "new.md": "meanwhile" });
        before = mine;
      }
      if (reads > 12) throw new StorageError("network", "away");
    };
    const cut = await move();
    expect(cut).toMatchObject({ status: "failed", total: 20 });
    expect(cut?.copied).toBeGreaterThan(0);
    expect(cut?.copied).toBeLessThan(20);
    before = () => {};
    expect(during).toEqual(Object.values(files));
    expect(await all()).toEqual(Object.values(files));
    expect(await read(id, "new.md")).toBe("meanwhile");

    expect(await move()).toEqual({ status: "done", copied: 20, total: 20, error: null, waitsFor: null });
    before = closed;
    expect(await all()).toEqual(Object.values(files));
    expect(await read(id, "new.md")).toBe("meanwhile");
  });

  test("that the storage lost, or whose bucket is no more, don't keep the rest from moving", async () => {
    const { id } = await save({ "a.md": "there", "b.md": "lost" });
    const [lost] = await f.db.select().from(skillFiles).where(eq(skillFiles.path, "b.md"));
    await f.platformBlobs.delete(lost?.blobKey as string);
    await use("acme-files");
    expect(await move()).toEqual({ status: "done", copied: 1, total: 1, error: null, waitsFor: null });
    f.s3.buckets.delete("acme-files");
    await use("acme-new");
    expect(await move()).toMatchObject({ status: "done", copied: 0 });
    expect(await read(id, "a.md", 1).catch(() => "lost")).toBe("lost");
  });

  test("take room on this server's storage on the way back, and are refused where there is none", async () => {
    await use("acme-files");
    await save({ "a.md": "x".repeat(80) });
    await use("platform");
    const none = {
      ...{ members: null, membersMax: null, payerUserId: null, uploadBytesPerDay: null, platformUsdPerMonth: null },
      ...{ connectorUsdPerMonth: null, biggerComputer: null, biggerDisk: null, mcpCallsPer10Min: null },
      ...{ apps: null, appSecondsPerDay: null },
    };
    await setOrgLimits(f.db, f.org.id, { ...none, storageBytes: 50 });
    await expect(startMigration(f.storage, f.owner.id, f.org.id)).rejects.toMatchObject({ code: "storage.full" });
    expect(await f.db.$count(storageMigrations)).toBe(0);
  });
});

describe("who had begun to read", () => {
  test("a computer about to fetch a file finds it where it was, however late, and the old copy goes after", async () => {
    const { machineId } = await pairMachine(f, f.owner.id, f.org.id);
    await save({ "a.md": "for the computer" });
    const [file] = await f.db.select().from(skillFiles);
    const old = file?.blobKey as string;
    const place = { storageConfigId: null, blobKey: old, size: 16 };
    await use("acme-files");
    await offerPull(f, { orgId: f.org.id, machineId, lastsMs: 3 * HOUR }, place, async (pull) => {
      await move();
      // The move isn't done while the computer has yet to fetch it from there.
      expect(await status()).toMatchObject({ status: "running", copied: 1, waitsFor: "computers" });
      await work(2 * HOUR);
      expect(await status()).toMatchObject({ status: "running", copied: 1 });
      const { body } = await openFilePull({ db: f.db, blobs: f.artifactDeps.blobs }, pull, machineId);
      expect(await new Response(body as Uint8Array<ArrayBuffer>).text()).toBe("for the computer");
    });
    await work(5 * HOUR);
    expect(await status()).toEqual({ status: "done", copied: 1, total: 1, error: null, waitsFor: null });
    expect(await here()).toEqual([]);
  });
});

describe("what is only on its way", () => {
  const owner = () => ({ userId: f.owner.id });
  const begin = async () => {
    const size = UPLOAD_PART_BYTES + 10;
    const input = { name: "film.bin", size, channelId: f.general.id };
    const { id } = await startFileUpload(f.artifactDeps, me(), owner(), f.org.id, input);
    const send = async (n: number, length: number) =>
      putFilePart(
        f.artifactDeps,
        await filePartSlot(f.artifactDeps, owner(), f.org.id, id, n),
        new Uint8Array(length).fill(n),
      );
    await send(1, UPLOAD_PART_BYTES);
    return async () => {
      await send(2, 10);
      return finishFileUpload(f.artifactDeps, me(), owner(), f.org.id, id);
    };
  };

  test("an upload in parts ends where it began, the move waits for it and then takes it along", async () => {
    const finish = await begin();
    await use("acme-files");
    expect(await move()).toMatchObject({ status: "running", copied: 0, total: 1, waitsFor: "uploads" });
    // Asked again, the one that waits is the answer.
    expect(await startMigration(f.storage, f.owner.id, f.org.id)).toMatchObject({ status: "running", total: 1 });
    const { id } = await finish();
    await work(2 * 60_000);
    expect(await status()).toEqual({ status: "done", copied: 1, total: 1, error: null, waitsFor: null });
    before = closed;
    const [version] = await f.db.select().from(artifactVersions).where(eq(artifactVersions.artifactId, id));
    expect(version?.storageConfigId).not.toBeNull();
    const kept = f.s3.buckets.get("acme-files")?.get(version?.blobKey as string)?.body;
    expect([kept?.length, kept?.[0], kept?.at(-1)]).toEqual([UPLOAD_PART_BYTES + 10, 1, 2]);
  });

  test("one that is given up is waited for no longer", async () => {
    await begin();
    await use("acme-files");
    await move();
    await f.db.delete(fileUploads);
    await work(2 * 60_000);
    expect(await status()).toEqual({ status: "done", copied: 0, total: 0, error: null, waitsFor: null });
  });
});

describe("what was written down in the old storage as a move ended", () => {
  /** A skill saved by a request that asked where files go before the storage changed. */
  const late = async () => {
    const place = await f.artifactDeps.blobs.forOrg(f.org.id);
    return () => {
      const blobs = { ...f.artifactDeps.blobs, forOrg: async () => place };
      return saveSkill({ db: f.db, blobs }, f.owner.id, f.org.id, {
        ...{ name: "late", description: "Late.", body: "Late.", metadata: {}, source: "manual" },
        files: [{ path: "a.md", data: bytes("late") }],
      });
    };
  };

  test("is taken along by one later look, an hour on", async () => {
    const write = await late();
    await use("acme-files");
    expect(await move()).toMatchObject({ status: "done", copied: 0 });
    const { id } = await write();
    expect(await enqueueMoveLooks(f.db)).toBe(0);
    await f.db.update(storageMigrations).set({ finishedAt: new Date(Date.now() - 2 * HOUR) });
    expect(await enqueueMoveLooks(f.db)).toBe(1);
    await work();
    expect(await status()).toEqual({ status: "done", copied: 1, total: 1, error: null, waitsFor: null });
    before = closed;
    expect(await read(id, "a.md")).toBe("late");
    // Once for each move.
    await f.db.update(storageMigrations).set({ finishedAt: new Date(Date.now() - 2 * HOUR) });
    expect(await enqueueMoveLooks(f.db)).toBe(0);
  });

  test("stays, and is read from there, where the workspace has changed its storage since", async () => {
    const write = await late();
    await use("acme-files");
    await move();
    const { id } = await write();
    await use("acme-new");
    await f.db.update(storageMigrations).set({ finishedAt: new Date(Date.now() - 2 * HOUR) });
    await enqueueMoveLooks(f.db);
    await work();
    expect(await status()).toMatchObject({ status: "done", copied: 0 });
    expect(await read(id, "a.md")).toBe("late");
  });
});

describe("the trash", () => {
  const report = async (text = "the report") => {
    const input = { title: "Report", name: "report.txt", bytes: bytes(text) };
    return (await createFileArtifact(f.artifactDeps, me(), f.org.id, input)).id;
  };
  const trash = (id: string) => deleteArtifact(f.artifactDeps, me(), f.org.id, id);
  const restore = (id: string) => restoreArtifact(f.artifactDeps, me(), f.org.id, id);
  const words = async (id: string) => (await fileForModel(f.artifactDeps, me(), f.org.id, id)).text;
  const there = (bucket = "acme-files") => [...(f.s3.buckets.get(bucket)?.keys() ?? [])];

  test("moves with the rest, so a file comes back whole once the old storage is closed", async () => {
    const [thrown, kept] = [await report("thrown away"), await report("kept")];
    const picture = { orgId: f.org.id, artifactId: thrown, contentType: "image/png", sha256: "0", source: "upload" };
    const blobKey = `orgs/${f.org.id}/picture`;
    await f.platformBlobs.put(blobKey, bytes("picture"), { contentType: "image/png" });
    await f.db.insert(liveAssets).values({ ...picture, blobKey, size: 7 });
    await trash(thrown);
    await use("acme-files");
    expect(await move()).toEqual({ status: "done", copied: 3, total: 3, error: null, waitsFor: null });
    before = closed;
    await restore(thrown);
    expect([await words(thrown), await words(kept)]).toEqual(["thrown away", "kept"]);
    const [asset] = await f.db.select().from(liveAssets);
    expect(there()).toContain(asset?.blobKey ?? "");
    before = () => {};
    await work(2 * HOUR);
    expect(await here()).toEqual([]);
  });

  test("asks for no room on the way back to this server, for it is counted once it is restored", async () => {
    await use("acme-files");
    const id = await report("x".repeat(80));
    await trash(id);
    await use("platform");
    const none = {
      ...{ members: null, membersMax: null, payerUserId: null, uploadBytesPerDay: null, platformUsdPerMonth: null },
      ...{ connectorUsdPerMonth: null, biggerComputer: null, biggerDisk: null, mcpCallsPer10Min: null },
      ...{ apps: null, appSecondsPerDay: null },
    };
    await setOrgLimits(f.db, f.org.id, { ...none, storageBytes: 50 });
    expect(await move()).toMatchObject({ status: "done", copied: 1 });
    await expect(restore(id)).rejects.toMatchObject({ code: "storage.full" });
  });

  test("of a bucket that is no more, or that lost some of it, keeps nothing else from moving", async () => {
    const [one, two, kept] = [await report("one"), await report("two"), await report("kept")];
    for (const id of [one, two]) await trash(id);
    const [lost] = await f.db.select().from(artifactVersions).where(eq(artifactVersions.artifactId, one));
    await f.platformBlobs.delete(lost?.blobKey as string);
    await use("acme-files");
    expect(await move()).toMatchObject({ status: "done", copied: 2, total: 2 });
    f.s3.buckets.delete("acme-files");
    // What people still have is never given up in silence.
    await use("acme-new");
    expect(await move()).toMatchObject({ status: "failed", copied: 0 });
    await trash(kept);
    expect(await move()).toMatchObject({ status: "done", copied: 0 });
  });

  test("a file thrown away or restored as it is copied is in the new storage all the same", async () => {
    const [thrown, back] = [await report("thrown away"), await report("back")];
    await trash(back);
    await use("acme-files");
    let met = 0;
    before = async (what) => {
      if (what !== "get") return;
      if (++met === 1) await trash(thrown);
      if (met === 2) await restore(back);
    };
    expect(await move()).toMatchObject({ status: "done", copied: 2, total: 2 });
    before = closed;
    await restore(thrown);
    expect([await words(thrown), await words(back)]).toEqual(["thrown away", "back"]);
  });

  test("a file deleted for good is in neither storage, whenever it went", async () => {
    const purge = (id: string) => purgeArtifactNow(f.artifactDeps, f.owner.id, f.org.id, id);
    const once = (act: () => Promise<unknown>) => {
      let met = 0;
      return async () => (met++ === 0 ? void (await act()) : undefined);
    };
    // As the move is about to read it.
    const first = await report();
    await trash(first);
    await use("acme-files");
    const early = once(() => purge(first));
    before = (what) => (what === "get" ? early() : undefined);
    expect(await move()).toMatchObject({ status: "done", copied: 0 });
    expect([...(await here()), ...there()]).toEqual([]);

    // Its copy takes its place between the purge's look at where it is and its deletion.
    before = () => {};
    await use("platform");
    const second = await report();
    await trash(second);
    const blobKey = `orgs/${f.org.id}/copy`;
    const late = once(async () => {
      await f.platformBlobs.put(blobKey, bytes("the report"), { contentType: "text/plain" });
      await f.db.update(artifactVersions).set({ blobKey }).where(eq(artifactVersions.artifactId, second));
    });
    before = (what) => (what === "delete" ? late() : undefined);
    await purge(second);
    expect(await here()).toEqual([]);
  });

  test("what is past its days stays where it is until it is deleted there", async () => {
    const id = await report();
    await trash(id);
    await f.db.update(schema.artifacts).set({ deletedAt: new Date(Date.now() - 31 * 24 * HOUR) });
    await use("acme-files");
    expect(await move()).toMatchObject({ status: "done", copied: 0 });
    await purgeDeletedArtifacts(f.artifactDeps);
    expect([...(await here()), ...there()]).toEqual([]);
  });
});

describe("a voice message whose recording is due to go", () => {
  const recorded = async () => {
    const blobKey = `orgs/${f.org.id}/voice/1`;
    await f.platformBlobs.put(blobKey, bytes("voice"), { contentType: "audio/mp4" });
    await f.db.insert(schema.voiceClips).values({
      ...{
        orgId: f.org.id,
        channelId: f.general.id,
        userId: f.owner.id,
        clientId: "1",
        blobKey,
        status: "sent" as const,
      },
      ...{
        contentType: "audio/mp4",
        size: 5,
        durationMs: 1000,
        peaks: [],
        createdAt: new Date(Date.now() - 100 * 24 * HOUR),
      },
    });
  };
  const sweep = () =>
    sweepExpiredVoice({ ...{ db: f.db, blobs: f.artifactDeps.blobs, retentionDays: 90 } } as unknown as Parameters<
      typeof sweepExpiredVoice
    >[0]);
  const kept = async () => [
    ...(await here()),
    ...[...(f.s3.buckets.get("acme-files")?.keys() ?? [])].filter((key) => key.includes("/voice/")),
  ];

  test("is in neither storage once the move ended, whenever it went", async () => {
    await recorded();
    const { platform } = f.storage;
    const { get } = platform;
    let met = 0;
    const once = async (act: () => Promise<unknown>) => {
      if (met++ === 0) await act();
    };
    // As the move is about to read it, and once it has.
    await use("acme-files");
    before = (doing) => (doing === "get" ? once(sweep) : undefined);
    expect(await move()).toMatchObject({ status: "done", copied: 0 });
    expect(met).toBeGreaterThan(0);
    expect(await kept()).toEqual([]);

    await f.db.delete(schema.voiceClips);
    await use("platform");
    await recorded();
    await use("acme-files");
    [met, before] = [0, () => {}];
    platform.get = async (key) => {
      const read = await get(key);
      await once(sweep);
      return read;
    };
    expect(await move()).toMatchObject({ status: "done", copied: 0 });
    expect(met).toBeGreaterThan(0);
    expect(await kept()).toEqual([]);

    // The move ends between the sweep's look at where it is and its deletion.
    await f.db.delete(schema.voiceClips);
    await use("platform");
    await recorded();
    await use("acme-files");
    [met, platform.get] = [0, get];
    before = (doing) => (doing === "delete" ? once(move) : undefined);
    expect(await sweep()).toEqual({ swept: 1, failed: 0 });
    expect(await status()).toMatchObject({ status: "done", copied: 1 });
    await work(2 * HOUR);
    expect(await kept()).toEqual([]);
  });
});

describe("a workspace that has files of every kind", () => {
  /** The tables of the database whose rows say in which storage a file is. */
  const tables = async () =>
    rowsOf<{ name: string }>(
      await f.db.execute(sql`select table_name as name from information_schema.columns
        where table_schema = 'public' and column_name = 'storage_config_id' order by 1`),
    ).map(({ name }) => name);

  test("each table that says where a file is moves its files, or says why it needn't", async () => {
    const listed = [...KEPT_KINDS, ...PASSING_KINDS].map(({ table }) => table);
    expect([...new Set(listed)].sort()).toEqual(await tables());
  });

  test("needs nothing of the old storage once it moved", async () => {
    const { db, org, owner } = f;
    const orgId = org.id;
    const place = `orgs/${orgId}/`;
    const put = async (key: string, text: string) => {
      await f.platformBlobs.put(`${place}${key}`, bytes(text), { contentType: "text/plain" });
      return `${place}${key}`;
    };
    // What people and agents keep.
    const file = await createFileArtifact(f.artifactDeps, me(), orgId, {
      ...{ title: "Report", name: "report.txt", bytes: bytes("the report") },
    });
    const picture = { orgId, artifactId: file.id, contentType: "image/png", sha256: "0", source: "upload", size: 7 };
    await db.insert(liveAssets).values({ ...picture, blobKey: await put("picture", "picture") });
    const thrown = await createFileArtifact(f.artifactDeps, me(), orgId, {
      ...{ title: "Old", name: "old.txt", bytes: bytes("the old one") },
    });
    const its = { ...picture, artifactId: thrown.id, blobKey: await put("old-picture", "picture") };
    await db.insert(liveAssets).values(its);
    await deleteArtifact(f.artifactDeps, me(), orgId, thrown.id);
    const voice = {
      ...{ db, pubsub: f.pubsub, blobs: f.artifactDeps.blobs, engines: () => [], limits: null, retentionDays: 90 },
    };
    await acceptVoiceClip(voice as unknown as Parameters<typeof acceptVoiceClip>[0], owner.id, orgId, f.general.id, {
      ...{ audio: bytes("voice"), contentType: "audio/mp4", durationMs: 1000, peaks: [], clientId: "1" },
    }).catch(() => undefined);
    const skill = await save({ "a.md": "a skill's" });
    // What its apps are made of and keep.
    const [app] = await db
      .insert(schema.workspaceApps)
      .values({ orgId, handle: "orders", name: "Orders", ownerUserId: owner.id })
      .returning();
    const appId = app?.id as string;
    const sha256 = new Bun.CryptoHasher("sha256").update("source").digest("hex");
    await db
      .insert(schema.workspaceAppFiles)
      .values({ orgId, appId, sha256, size: 6, blobKey: await put("workspace-apps/source", "source") });
    await db.insert(schema.workspaceAppStoredTotals).values({ appId, orgId, files: 1, platformBytes: 4 });
    await db.insert(schema.workspaceAppStoredFiles).values({
      ...{ orgId, appId, path: "a.txt", state: "live", contentType: "text/plain", size: 4, partSize: 0, crc: 0 },
      ...{ sha256: "0".repeat(64), blobKey: await put("workspace-apps/a", "kept") },
    });
    const gone = { deletedAt: new Date(), dropAfter: new Date(Date.now() + 24 * HOUR) };
    await db.insert(schema.workspaceAppStoredFiles).values({
      ...{ orgId, appId, path: "b.txt", state: "deleted", contentType: "text/plain", size: 4, partSize: 0, crc: 0 },
      ...{ ...gone, sha256: "0".repeat(64), blobKey: await put("workspace-apps/b", "gone") },
    });
    await db.insert(schema.workspaceAppDownloads).values({
      ...{ orgId, appId, userId: owner.id, what: "files", readyAt: new Date(), size: 3 },
      blobKey: await put("workspace-apps/zip", "zip"),
    });
    // What is on its way.
    const upload = await startFileUpload(f.artifactDeps, me(), { userId: owner.id }, orgId, {
      ...{ name: "small.txt", size: 5, channelId: f.general.id },
    });
    const [call] = await db.insert(schema.calls).values({ orgId, channelId: f.general.id, state: "ended" }).returning();
    await db.insert(callRecordings).values({
      ...{ orgId, callId: call?.id as string, state: "processing", stoppedAt: new Date() },
      blobKey: await put("recording", "a call"),
    });
    const { machineId } = await pairMachine(f, owner.id, orgId);
    await db.insert(machineFilePulls).values({
      ...{ orgId, machineId, size: 10, expiresAt: new Date(Date.now() + 5 * 60_000) },
      blobKey: await put("pulled", "for a computer"),
    });
    for (const table of await tables())
      expect([
        table,
        rowsOf(await db.execute(sql`select 1 from ${sql.identifier(table)} where blob_key is not null limit 1`)).length,
      ]).toEqual([table, 1]);

    await use("acme-files");
    const copied = KEPT_KINDS.length;
    expect(await move()).toMatchObject({ status: "running", copied, total: copied + 3 });
    // The person's upload arrives, the recording is saved in the Drive, and the computer has its file.
    const slot = await filePartSlot(f.artifactDeps, { userId: owner.id }, orgId, upload.id, 1);
    await putFilePart(f.artifactDeps, slot, bytes("small"));
    const small = await finishFileUpload(f.artifactDeps, me(), { userId: owner.id }, orgId, upload.id);
    await db.update(callRecordings).set({ state: "ready" });
    await db.delete(machineFilePulls);
    await work(2 * 60_000);
    expect(await status()).toEqual({
      status: "done",
      copied: copied + 1,
      total: copied + 1,
      error: null,
      waitsFor: null,
    });

    before = closed;
    for (const { table } of KEPT_KINDS) {
      const rows = rowsOf<{ key: string; elsewhere: boolean }>(
        // An app's file leaves the row of its old bytes behind, for an hour, as a file it replaces does.
        await db.execute(sql`select blob_key as key, storage_config_id is null as elsewhere
          from ${sql.identifier(table)} t
          where blob_key is not null and to_jsonb(t)->>'state' is distinct from 'dropped'`),
      );
      expect(rows.length).toBeGreaterThan(0);
      for (const { key, elsewhere } of rows)
        expect([table, elsewhere, f.s3.buckets.get("acme-files")?.has(key)]).toEqual([table, false, true]);
    }
    expect((await getArtifact(f.artifactDeps, me(), orgId, small.id)).id).toBe(small.id);
    expect(await read(skill.id, "a.md")).toBe("a skill's");
  });
});

test("the words an audio file was heard to say go along, so nobody pays for them twice", async () => {
  let heard = 0;
  f.artifactDeps.speech = () => [
    {
      ...{ id: "groq" as const, model: "fake", nanoUsdPerHour: 0, minBilledSeconds: 0 },
      file: async () => ({ text: `heard ${++heard}` }),
    },
  ];
  const wav = new Uint8Array(64);
  wav.set(bytes("RIFF"));
  wav.set(bytes("WAVEfmt "), 8);
  const input = { title: "Take", name: "take.wav", bytes: wav, contentType: "audio/wav" };
  const { id } = await createFileArtifact(f.artifactDeps, me(), f.org.id, input);
  const words = async () => (await fileForModel(f.artifactDeps, me(), f.org.id, id)).text;
  expect(await words()).toBe("heard 1");
  await use("acme-files");
  await move();
  before = closed;
  expect(await words()).toBe("heard 1");
  before = () => {};
  await work(2 * HOUR);
  expect(await here()).toEqual([]);
  const left = and(isNull(artifactVersions.storageConfigId), isNotNull(artifactVersions.blobKey));
  expect(await f.db.$count(artifactVersions, left)).toBe(0);
});
