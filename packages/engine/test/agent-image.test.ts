import { afterEach, expect, test } from "bun:test";
import { crc32 } from "node:zlib";
import { createMemoryBlobStore } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import {
  agentImageBytes,
  agentImageFile,
  applyImport,
  createOrganization,
  exportBundle,
  ForbiddenError,
  getAgent,
  NotFoundError,
  removeAgentImage,
  rightHandId,
  setAgentAppearance,
  setAgentImage,
  ValidationError,
} from "../src";
import { rgbaPng } from "../src/site-icon-picture";
import { addMember, addUser, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

/** A wide PNG (a logo's shape) with a text chunk naming who made it, which the kept image must not carry. */
function logoPng(width = 1200, height = 400) {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) rgba.set([20, 120, 200, i % 7 === 0 ? 0 : 255], i);
  const png = rgbaPng(rgba, width, height);
  const data = Buffer.from("Author\0Ana Example, Rua das Flores 12", "latin1");
  const text = Buffer.alloc(data.length + 12);
  text.writeUInt32BE(data.length, 0);
  text.write("tEXt", 4, "latin1");
  data.copy(text, 8);
  text.writeUInt32BE(crc32(text.subarray(4, 8 + data.length)), 8 + data.length);
  // After the signature (8 bytes) and IHDR (25).
  return Buffer.concat([png.subarray(0, 33), text, png.subarray(33)]);
}

const upload = (bytes: Uint8Array = logoPng(), contentType = "image/png") => ({
  imageBase64: Buffer.from(bytes).toString("base64"),
  contentType,
});

const keys = (blobs: ReturnType<typeof createMemoryBlobStore>, prefix: string) => blobs.list(prefix);

test("an upload is drawn again as a WebP no larger than 512 px, with nothing but its pixels", async () => {
  const { body, file } = await agentImageBytes(upload());
  expect(file).toMatch(/^[0-9a-f]{16}\.webp$/);
  expect(Buffer.from(body.subarray(0, 4)).toString("latin1")).toBe("RIFF");
  expect(Buffer.from(body.subarray(8, 12)).toString("latin1")).toBe("WEBP");
  expect(await new Bun.Image(body).metadata()).toMatchObject({ format: "webp", width: 512, height: 171 });
  expect(Buffer.from(body).toString("latin1")).not.toContain("Ana Example");

  // A small one keeps its size: never blown up.
  const small = await agentImageBytes(upload(logoPng(64, 64)));
  expect(await new Bun.Image(small.body).metadata()).toMatchObject({ width: 64, height: 64 });

  for (const [bad, code] of [
    [upload(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])), "agent_image.type"],
    [upload(logoPng(), "image/jpeg"), "agent_image.type"],
    [{ imageBase64: "not base64!", contentType: "image/png" }, "agent_image.not_base64"],
    [upload(new Uint8Array(3 * 1024 * 1024).fill(0x89)), "agent_image.too_large"],
    // A PNG's signature and nothing a decoder can read.
    [upload(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])), "agent_image.unreadable"],
  ] as const) {
    const error = await agentImageBytes(bad).catch((e) => e);
    expect(error).toBeInstanceOf(ValidationError);
    expect(error.code).toBe(code);
  }
});

test("who may change an agent's look sets and removes its image; its drawn look stays beside it", async () => {
  f = await setup();
  const blobs = createMemoryBlobStore();
  const deps = { db: f.db, blobs };
  const bia = await addMember(f.db, f.org.id, "member", "bia");

  await expect(setAgentImage(deps, bia.id, f.org.id, f.agent.id, upload())).rejects.toBeInstanceOf(ForbiddenError);
  await expect(removeAgentImage(deps, bia.id, f.org.id, f.agent.id)).rejects.toBeInstanceOf(ForbiddenError);

  // An agent with no look gets the default one beside its image.
  const first = await setAgentImage(deps, f.owner.id, f.org.id, f.agent.id, upload());
  const image = first.appearance?.image ?? "";
  expect(image).toMatch(new RegExp(`^/api/app/agent-images/${f.org.id}/${f.agent.id}/[0-9a-f]{16}\\.webp$`));
  expect(first.appearance).toEqual({ color: "sky", eyes: "round", accessory: "none", image });
  const file = image.split("/").pop() as string;
  expect(await keys(blobs, `agent-images/${f.org.id}/${f.agent.id}/`)).toEqual([
    `agent-images/${f.org.id}/${f.agent.id}/${file}`,
  ]);
  const [audit] = await f.db
    .select()
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.orgId, f.org.id), eq(schema.auditLog.action, "agent.appearance_changed")));
  expect(audit).toMatchObject({ actorId: f.owner.id, targetId: f.agent.id, details: { from: null } });

  // A change of the drawn look keeps the image, and an image sent with it is ignored.
  const look = { color: "teal", eyes: "happy", accessory: "headphones" };
  const dressed = await setAgentAppearance(f.db, f.owner.id, f.org.id, f.agent.id, {
    ...look,
    image: "https://example.com/tracker.png",
  } as typeof look);
  expect(dressed.appearance).toEqual({ ...look, image });
  expect((await setAgentAppearance(f.db, f.owner.id, f.org.id, f.agent.id, null)).appearance).toEqual({
    color: "sky",
    eyes: "round",
    accessory: "none",
    image,
  });
  await setAgentAppearance(f.db, f.owner.id, f.org.id, f.agent.id, look);

  // A new image replaces the old one's file.
  const second = await setAgentImage(deps, f.owner.id, f.org.id, f.agent.id, upload(logoPng(300, 300)));
  const secondFile = (second.appearance?.image ?? "").split("/").pop();
  expect(secondFile).not.toBe(file);
  expect(await keys(blobs, `agent-images/${f.org.id}/${f.agent.id}/`)).toEqual([
    `agent-images/${f.org.id}/${f.agent.id}/${secondFile}`,
  ]);

  // Removing it: back to the drawn look, the file gone; again is no change.
  expect((await removeAgentImage(deps, f.owner.id, f.org.id, f.agent.id)).appearance).toEqual(look);
  expect(await keys(blobs, `agent-images/${f.org.id}/${f.agent.id}/`)).toEqual([]);
  expect((await removeAgentImage(deps, f.owner.id, f.org.id, f.agent.id)).appearance).toEqual(look);
  expect((await getAgent(f.db, f.org.id, f.agent.id))?.appearance).toEqual(look);
});

test("the image file is served to the workspace's members only", async () => {
  f = await setup();
  const blobs = createMemoryBlobStore();
  const deps = { db: f.db, blobs };
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  const outsider = await addUser(f.db, "zed");
  const set = await setAgentImage(deps, f.owner.id, f.org.id, f.agent.id, upload());
  const file = (set.appearance?.image ?? "").split("/").pop() as string;

  const got = await agentImageFile(deps, bia.id, f.org.id, f.agent.id, file);
  expect(got.contentType).toBe("image/webp");
  await expect(agentImageFile(deps, outsider.id, f.org.id, f.agent.id, file)).rejects.toBeInstanceOf(NotFoundError);
  await expect(agentImageFile(deps, bia.id, f.org.id, f.agent.id, "../x.webp")).rejects.toBeInstanceOf(NotFoundError);
  await expect(agentImageFile(deps, bia.id, f.org.id, f.agent.id, "0000000000000000.webp")).rejects.toBeInstanceOf(
    NotFoundError,
  );
});

test("the workspace's right hand takes an image like any agent", async () => {
  f = await setup({ rightHand: true });
  const blobs = createMemoryBlobStore();
  const lodi = (await rightHandId(f.db, f.org.id)) as string;
  const set = await setAgentImage({ db: f.db, blobs }, f.owner.id, f.org.id, lodi, upload());
  expect(set.appearance).toMatchObject({ color: "sky", eyes: "round", accessory: "headset" });
  expect(set.appearance?.image).toContain(`/agent-images/${f.org.id}/${lodi}/`);
});

test("an export carries an agent's image as its bytes, and an import sets it on the agent it makes", async () => {
  f = await setup();
  const images = createMemoryBlobStore();
  await setAgentImage({ db: f.db, blobs: images }, f.owner.id, f.org.id, f.agent.id, upload());

  const bundle = await exportBundle(f.db, f.owner.id, f.org.id, images);
  const carried = bundle.agents.find((a) => a.key === f.agent.id)?.appearance.image ?? "";
  expect(carried).toMatch(/^data:image\/webp;base64,/);
  // Without the store, the drawn look alone, never this server's address.
  const plain = await exportBundle(f.db, f.owner.id, f.org.id);
  expect(plain.agents.find((a) => a.key === f.agent.id)?.appearance).toEqual({
    color: "sky",
    eyes: "round",
    accessory: "none",
  });

  const other = await addUser(f.db, "bia");
  const { organization: theirs } = await createOrganization(f.db, other.id, { name: "Theirs" });
  const plan = await applyImport(
    { db: f.db, blobs: f.artifactDeps.blobs, images, pubsub: f.pubsub },
    other.id,
    theirs.id,
    { dryRun: false, bundle: { ...bundle, agents: bundle.agents.filter((a) => a.key === f.agent.id) } },
    { model: "claude-sonnet-5-5" },
  );
  const made = plan.items.find((i) => i.kind === "agent");
  expect(made).toMatchObject({ action: "create" });
  const agent = await getAgent(f.db, theirs.id, made?.targetId as string);
  expect(agent?.appearance?.image).toContain(`/agent-images/${theirs.id}/${agent?.id}/`);

  // A picture of another kind is left out and said so; the agent still comes.
  const odd = {
    ...bundle,
    source: { ...bundle.source, ref: "other" },
    agents: [
      {
        ...(bundle.agents[0] as (typeof bundle.agents)[number]),
        key: "odd",
        handle: "odd",
        appearance: { color: "rose", image: "https://example.com/a.png" },
      },
    ],
  };
  const planned = await applyImport(
    { db: f.db, blobs: f.artifactDeps.blobs, images, pubsub: f.pubsub },
    other.id,
    theirs.id,
    { dryRun: true, bundle: odd },
    { model: "claude-sonnet-5-5" },
  );
  expect(planned.items.find((i) => i.key === "odd")?.trimmed).toContain("appearance.image");
});
