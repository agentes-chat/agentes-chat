import { afterEach, beforeEach, expect, test } from "bun:test";
import { orgTopic } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import { zip } from "@agenteschat/engine";
import { type Browser, browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
beforeEach(async () => {
  // Open sign-up: the isolation test makes a second workspace of someone nobody invited.
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" }, reply: () => ({ chunks: ["ok"] }) });
});
afterEach(() => t.close());

const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
);
/** A 1×1 GIF of `frames` frames. */
function gif(frames: number) {
  const frame = [
    0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00, 0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02,
    0x02, 0x44, 0x01, 0x00,
  ];
  const head = [...Buffer.from("GIF89a"), 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00, 0, 0, 0, 255, 255, 255];
  return new Uint8Array([...head, ...Array.from({ length: frames }, () => frame).flat(), 0x3b]);
}
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

interface Emoji {
  id: string;
  name: string;
  url: string;
  animated: boolean;
  aliasOf: string | null;
}

async function workspace() {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const api = (who: Browser, path = "", init?: Parameters<Browser>[1]) =>
    who(`/api/app/organizations/${orgId}/custom-emoji${path}`, init);
  const list = async (who: Browser) => ((await (await api(who)).json()) as { emoji: Emoji[] }).emoji;
  return { owner, orgId, channelId, api, list };
}

test("admins add, rename and delete emoji; members list and see them; members can't manage them", async () => {
  const { owner, orgId, api, list } = await workspace();
  const announced: unknown[] = [];
  t.adapters.pubsub.subscribe(orgTopic(orgId), (e) => {
    if (e.type === "org.broadcast") announced.push(e.event);
  });

  const added = await api(owner, "", { json: { name: "parrot", imageBase64: b64(gif(2)) } });
  expect(added.status).toBe(201);
  const { emoji: parrot } = (await added.json()) as { emoji: Emoji };
  expect(parrot).toMatchObject({ name: "parrot", animated: true, aliasOf: null });
  expect(parrot.url).toMatch(new RegExp(`^/api/app/organizations/${orgId}/custom-emoji/files/[0-9a-f]{16}\\.gif$`));
  expect(announced).toContainEqual({ type: "emoji.changed" });

  // The picture is served as it was sent (an animated GIF keeps its frames), never run as a page, cached for good.
  const served = await owner(parrot.url);
  expect(served.status).toBe(200);
  expect(served.headers.get("content-type")).toBe("image/gif");
  expect(served.headers.get("x-content-type-options")).toBe("nosniff");
  expect(served.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
  expect(new Uint8Array(await served.arrayBuffer())).toEqual(gif(2));

  // An alias carries its target's picture.
  const alias = await api(owner, "", { json: { name: "yay", aliasOf: "parrot" } });
  expect(alias.status).toBe(201);
  expect(((await alias.json()) as { emoji: Emoji }).emoji).toMatchObject({ url: parrot.url, aliasOf: "parrot" });

  // A member reads the list and the files, and is refused every change.
  const ana = await joinByInvitation(t, owner, orgId, "ana@example.com");
  expect((await list(ana)).map((e) => e.name)).toEqual(["parrot", "yay"]);
  expect((await ana(parrot.url)).status).toBe(200);
  expect((await api(ana, "", { json: { name: "mine", imageBase64: b64(PNG) } })).status).toBe(403);
  expect((await api(ana, `/${parrot.id}`, { method: "PATCH", json: { name: "bird" } })).status).toBe(403);
  expect((await api(ana, `/${parrot.id}`, { method: "DELETE" })).status).toBe(403);
  expect((await api(ana, "/import", { json: { zipBase64: b64(zip([["x.png", PNG]])) } })).status).toBe(403);

  // Names: checked, unique in the workspace.
  for (const name of ["Parrot Bird", "x".repeat(65), "a/b"]) {
    const bad = await api(owner, "", { json: { name, imageBase64: b64(PNG) } });
    expect({ name, status: bad.status }).toEqual({ name, status: 400 });
  }
  const taken = await api(owner, "", { json: { name: "parrot", imageBase64: b64(PNG) } });
  expect(taken.status).toBe(409);
  expect(((await taken.json()) as { error: { code: string } }).error.code).toBe("custom_emoji.name_taken");

  // Not a picture, whatever it says it is.
  const svg = await api(owner, "", {
    json: { name: "fake", imageBase64: b64(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>")) },
  });
  expect(svg.status).toBe(400);
  expect(((await svg.json()) as { error: { code: string } }).error.code).toBe("custom_emoji.type");

  // Renamed; deleted with its alias, and its file goes once nothing names it.
  const renamed = await api(owner, `/${parrot.id}`, { method: "PATCH", json: { name: "party-parrot" } });
  expect(((await renamed.json()) as { emoji: Emoji }).emoji.name).toBe("party-parrot");
  expect((await api(owner, `/${parrot.id}`, { method: "DELETE" })).status).toBe(204);
  expect(await list(owner)).toEqual([]);
  expect((await owner(parrot.url)).status).toBe(404);
  expect(await t.adapters.platformBlobs.list(`orgs/${orgId}/custom-emoji/`)).toEqual([]);

  const audit = await t.db
    .select({ action: schema.auditLog.action })
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.orgId, orgId), eq(schema.auditLog.targetType, "custom_emoji")));
  expect(audit.map((a) => a.action).sort()).toEqual([
    "custom_emoji.created",
    "custom_emoji.created",
    "custom_emoji.deleted",
    "custom_emoji.renamed",
  ]);
});

test("one workspace's emoji are its own: another can't list, load, react with or alias them", async () => {
  const a = await workspace();
  const { emoji: parrot } = (await (
    await a.api(a.owner, "", { json: { name: "parrot", imageBase64: b64(PNG) } })
  ).json()) as { emoji: Emoji };

  const other = browser(t);
  await signUp(other, "other@example.com");
  const b = await seedOrg(other);
  // Not a member of A: neither its list nor its file.
  expect((await other(`/api/app/organizations/${a.orgId}/custom-emoji`)).status).toBe(403);
  expect((await other(parrot.url)).status).toBe(404);
  // The same file name under B's own address isn't B's.
  expect((await other(parrot.url.replace(a.orgId, b.orgId))).status).toBe(404);
  // B has no `:parrot:`: neither a reaction nor an alias.
  await other(`/api/app/organizations/${b.orgId}/channels/${b.channelId}/messages`, { json: { body: "hello" } });
  const [message] = await t.db.select().from(schema.messages).where(eq(schema.messages.orgId, b.orgId));
  const react = await other(`/api/app/organizations/${b.orgId}/messages/${message?.id}/reactions`, {
    json: { reaction: ":parrot:" },
  });
  expect(react.status).toBe(400);
  expect(((await react.json()) as { error: { code: string } }).error.code).toBe("reaction.unknown_emoji");
  const alias = await other(`/api/app/organizations/${b.orgId}/custom-emoji`, {
    json: { name: "mine", aliasOf: "parrot" },
  });
  expect(alias.status).toBe(404);
  expect(await (await other(`/api/app/organizations/${b.orgId}/custom-emoji`)).json()).toEqual({ emoji: [] });
});

test("reactions with the workspace's emoji: stored under the target's name, unicode unchanged, text once deleted", async () => {
  const { owner, orgId, channelId, api } = await workspace();
  const { emoji: parrot } = (await (
    await api(owner, "", { json: { name: "parrot", imageBase64: b64(PNG) } })
  ).json()) as { emoji: Emoji };
  await api(owner, "", { json: { name: "yay", aliasOf: "parrot" } });
  await owner(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, { json: { body: "shipped" } });
  const [message] = await t.db.select().from(schema.messages).where(eq(schema.messages.body, "shipped"));
  const reactions = `/api/app/organizations/${orgId}/messages/${message?.id}/reactions`;
  type Reactions = { reactions: { reaction: string; count: number }[] };

  expect(((await (await owner(reactions, { json: { reaction: "🎉" } })).json()) as Reactions).reactions).toEqual([
    expect.objectContaining({ reaction: "🎉", count: 1 }),
  ]);
  const ana = await joinByInvitation(t, owner, orgId, "ana@example.com");
  const [anaUser] = await t.db.select().from(schema.users).where(eq(schema.users.email, "ana@example.com"));
  await owner(`/api/app/organizations/${orgId}/channels/${channelId}/members`, { json: { userId: anaUser?.id } });
  await owner(reactions, { json: { reaction: ":parrot:" } });
  // The alias counts as its target.
  const both = (await (await ana(reactions, { json: { reaction: ":yay:" } })).json()) as Reactions;
  expect(both.reactions).toEqual([
    expect.objectContaining({ reaction: "🎉", count: 1 }),
    expect.objectContaining({ reaction: ":parrot:", count: 2 }),
  ]);
  // Picked again through the alias, it is taken back.
  const back = await ana(`${reactions}?reaction=${encodeURIComponent(":yay:")}`, { method: "DELETE" });
  expect(((await back.json()) as Reactions).reactions).toContainEqual(
    expect.objectContaining({ reaction: ":parrot:", count: 1 }),
  );

  // Deleted, the reaction stays as written (the apps show `:parrot:` as text), and no one can add it again.
  await api(owner, `/${parrot.id}`, { method: "DELETE" });
  const after = (await (await owner(reactions)).json()) as Reactions;
  expect(after.reactions).toContainEqual(expect.objectContaining({ reaction: ":parrot:", count: 1 }));
  expect((await ana(reactions, { json: { reaction: ":parrot:" } })).status).toBe(400);
});

test("zip import: each file on its own, with aliases; bad files and taken names reported, the rest added", async () => {
  const { owner, orgId, api, list } = await workspace();
  await api(owner, "", { json: { name: "existing", imageBase64: b64(PNG) } });
  const archive = zip(
    [
      ["emoji/party_parrot.gif", gif(2)],
      ["emoji/Thumbs Up.png", PNG],
      ["emoji/existing.png", PNG],
      ["emoji/notes.txt", "not an emoji"],
      ["emoji/fake.png", new TextEncoder().encode("<svg/>")],
      ["emoji/café.png", PNG],
      ["__MACOSX/emoji/._party_parrot.gif", "fork"],
      ["emoji/_aliases.txt", "yay → party_parrot\nok -> thumbs-up\nghost → nowhere\nexisting = party_parrot\n"],
    ],
    { store: (path) => path.endsWith(".gif") },
  );
  const res = await api(owner, "/import", { json: { zipBase64: b64(archive) } });
  expect(res.status).toBe(200);
  const result = (await res.json()) as {
    items: { file: string; name: string | null; status: string; code?: string; alias?: true }[];
    created: number;
    skipped: number;
    failed: number;
  };
  const by = (file: string) => result.items.find((i) => i.file === file);
  expect(by("emoji/party_parrot.gif")).toEqual({
    file: "emoji/party_parrot.gif",
    name: "party_parrot",
    status: "created",
  });
  expect(by("emoji/Thumbs Up.png")).toMatchObject({ name: "thumbs-up", status: "created" });
  expect(by("emoji/existing.png")).toMatchObject({ status: "skipped", code: "custom_emoji.name_taken" });
  expect(by("emoji/notes.txt")).toMatchObject({ status: "skipped", code: "custom_emoji.not_image" });
  expect(by("emoji/fake.png")).toMatchObject({ name: "fake", status: "error", code: "custom_emoji.type" });
  expect(by("emoji/café.png")).toMatchObject({ name: null, status: "error", code: "custom_emoji.bad_name" });
  expect(result.items.some((i) => i.file.startsWith("__MACOSX/"))).toBe(false);
  expect(by("_aliases.txt:1")).toMatchObject({ name: "yay", status: "created", alias: true });
  expect(by("_aliases.txt:2")).toMatchObject({ name: "ok", status: "created", alias: true });
  expect(by("_aliases.txt:3")).toMatchObject({ name: "ghost", status: "error", code: "custom_emoji.alias_target" });
  expect(by("_aliases.txt:4")).toMatchObject({ name: "existing", status: "skipped", code: "custom_emoji.name_taken" });
  expect([result.created, result.skipped, result.failed]).toEqual([4, 3, 3]);

  const emoji = await list(owner);
  expect(emoji.map((e) => [e.name, e.aliasOf, e.animated])).toEqual([
    ["existing", null, false],
    ["party_parrot", null, true],
    ["thumbs-up", null, false],
    ["yay", "party_parrot", true],
    ["ok", "thumbs-up", false],
  ]);

  // Not a zip at all.
  const junk = await api(owner, "/import", { json: { zipBase64: b64(new TextEncoder().encode("nope")) } });
  expect(junk.status).toBe(400);
  expect(((await junk.json()) as { error: { code: string } }).error.code).toBe("custom_emoji.bad_zip");
  // Each picture under the workspace's own folder of the store, so it leaves with the workspace; the same picture
  // twice (the PNG added by hand and the zip's) is one file.
  expect(await t.adapters.platformBlobs.list(`orgs/${orgId}/custom-emoji/`)).toHaveLength(2);
});
