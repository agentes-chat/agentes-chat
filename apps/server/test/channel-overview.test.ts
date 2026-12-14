import { afterEach, beforeEach, expect, test } from "bun:test";
import { type Browser, browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

/* Settings › Channels (ADR 0309): every channel with its settings for who manages channels, what is inside a channel
   only where they read it already. */

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer();
});
afterEach(() => t.close());

type Row = {
  id: string;
  name: string;
  layout: string;
  visibility: string;
  archivedAt: string | null;
  isMember: boolean;
  inside: boolean;
  people: number | null;
  agents: number | null;
  apps: { name: string; canPost: boolean }[] | null;
  lastActivityAt: string | null;
  sector: { name: string } | null;
};

const userIdOf = async (b: Browser) => ((await (await b("/api/app/me")).json()) as { user: { id: string } }).user.id;

async function setup() {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const org = `/api/app/organizations/${orgId}`;
  const member = await joinByInvitation(t, owner, orgId, "member@example.com");
  const manager = await joinByInvitation(t, owner, orgId, "manager@example.com");
  const admin = await joinByInvitation(t, owner, orgId, "admin@example.com", { role: "admin" });
  const role = (await (
    await owner(`${org}/roles`, { json: { name: "Channel leads", permissions: ["manage_channels"] } })
  ).json()) as { id: string };
  const given = await owner(`${org}/members/${await userIdOf(manager)}/roles`, {
    method: "PUT",
    json: { roleIds: [role.id] },
  });
  expect(given.status).toBe(200);
  const make = async (json: Record<string, unknown>) => {
    const res = await owner(`${org}/channels`, { json });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };
  const list = async (b: Browser) => {
    const res = await b(`${org}/channel-overview`);
    return { status: res.status, rows: res.status === 200 ? ((await res.json()) as { channels: Row[] }).channels : [] };
  };
  return { owner, member, manager, admin, org, orgId, channelId, make, list };
}

test("only who manages channels opens it: a member without manage_channels gets 403", async () => {
  const { member, manager, owner, list } = await setup();
  expect((await list(member)).status).toBe(403);
  expect((await list(manager)).status).toBe(200);
  expect((await list(owner)).status).toBe(200);
});

test("a private channel the manager is not in shows its name and settings, never what is inside it", async () => {
  const { owner, manager, admin, org, make, list } = await setup();
  const secret = await make({ name: "board", topic: "Quarterly", visibility: "private" });
  const said = await owner(`${org}/channels/${secret}/messages`, { json: { body: "salaries are confidential" } });
  expect(said.status).toBe(201);
  const app = await owner(`${org}/integration-apps`, {
    json: { name: "Monitor", color: "teal", channels: [{ channelId: secret, canPost: true }] },
  });
  expect(app.status).toBe(201);

  const managed = (await list(manager)).rows.find((r) => r.id === secret);
  expect(managed).toMatchObject({
    name: "board",
    visibility: "private",
    isMember: false,
    inside: false,
    people: null,
    agents: null,
    apps: null,
    lastActivityAt: null,
  });
  // No message's words in any row.
  expect(JSON.stringify((await list(manager)).rows)).not.toContain("salaries");

  // An administrator reads every channel (ADR 0151): the same row has its counts, apps and last activity.
  const adminRow = (await list(admin)).rows.find((r) => r.id === secret);
  expect(adminRow).toMatchObject({ inside: true, people: 1, agents: 0 });
  expect(adminRow?.apps).toEqual([expect.objectContaining({ name: "Monitor", canPost: true })]);
  expect(adminRow?.lastActivityAt).toEqual(expect.any(String));
  expect(JSON.stringify((await list(admin)).rows)).not.toContain("salaries");

  // The owner is in it.
  expect((await list(owner)).rows.find((r) => r.id === secret)).toMatchObject({ isMember: true, inside: true });
});

test("public channels, layouts, sectors and archived ones are listed; DMs and deleted channels never", async () => {
  const { owner, manager, org, channelId, make, list } = await setup();
  const ops = await make({ name: "ops-alerts", layout: "alerts" });
  const gone = await make({ name: "old-news" });
  const purged = await make({ name: "purged" });
  expect((await owner(`${org}/channels/${gone}`, { method: "DELETE" })).status).toBe(204);
  expect((await owner(`${org}/channels/${purged}/delete`, { json: { name: "purged" } })).status).toBe(204);

  const { rows } = await list(manager);
  const byId = new Map(rows.map((r) => [r.id, r]));
  expect(byId.get(channelId)).toMatchObject({ name: "general", inside: true, isMember: true, layout: "chat" });
  expect(byId.get(ops)).toMatchObject({ layout: "alerts", inside: true, isMember: false, people: 1 });
  expect(byId.get(gone)?.archivedAt).toEqual(expect.any(String));
  expect(byId.has(purged)).toBe(false);
  // Archived ones come last.
  expect(rows.at(-1)?.id).toBe(gone);
  expect(rows.every((r) => r.name !== "" && !r.name.startsWith("deleted-"))).toBe(true);
});

test("the overview grants nothing: a manager outside a private channel still cannot read its messages", async () => {
  const { manager, org, make } = await setup();
  const secret = await make({ name: "board", visibility: "private" });
  const read = await manager(`${org}/channels/${secret}/messages`);
  expect(read.status).toBe(403);
});
