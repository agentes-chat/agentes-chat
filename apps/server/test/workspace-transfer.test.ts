import { afterAll, beforeAll, expect, test } from "bun:test";
import { type Database, rowsOf, sql } from "@agenteschat/db";
import { cloneTestDatabase, createTestDatabase } from "@agenteschat/db/testing";
import { createAgent, createOrganization, openPersonAgentDm } from "@agenteschat/engine";
import { transferWorkspace } from "../src/workspace-transfer";

let source: Database;
let target: Database;
const closers: (() => Promise<void>)[] = [];
beforeAll(async () => {
  const s = await createTestDatabase();
  const t = await createTestDatabase();
  source = s.db;
  target = t.db;
  closers.push(s.close, t.close);
});
afterAll(async () => {
  for (const close of closers) await close();
});

async function q<T>(db: Database, query: ReturnType<typeof sql>) {
  return rowsOf<T>(await db.execute(query));
}

async function person(db: Database, name: string, email: string) {
  const id = `user_${name}_${crypto.randomUUID().slice(0, 8)}`;
  await db.execute(sql`insert into users (id, name, email) values (${id}, ${name}, ${email})`);
  return id;
}

async function message(
  db: Database,
  orgId: string,
  channelId: string,
  author: { user?: string; agent?: string },
  body: string,
) {
  const id = crypto.randomUUID();
  await db.execute(
    sql`insert into messages (id, org_id, channel_id, author_type, author_user_id, author_agent_id, body, created_at)
        values (${id}, ${orgId}, ${channelId}, ${author.user ? "person" : "agent"}, ${author.user ?? null}, ${author.agent ?? null}, ${body}, '2026-03-01T10:00:00Z')`,
  );
  return id;
}

async function issue(db: Database, orgId: string, number: number, title: string, by: string) {
  await db.execute(
    sql`insert into issues (id, org_id, number, title, created_by_type, created_by_id) values (${crypto.randomUUID()}, ${orgId}, ${number}, ${title}, 'person', ${by})`,
  );
  await db.execute(
    sql`insert into issue_counters (org_id, last) values (${orgId}, ${number}) on conflict (org_id) do update set last = excluded.last`,
  );
}

async function page(db: Database, orgId: string, slug: string, body: string, by: string) {
  const id = crypto.randomUUID();
  await db.execute(
    sql`insert into wiki_pages (id, org_id, slug, title, body, created_by_type, created_by_id, updated_by_type, updated_by_id)
        values (${id}, ${orgId}, ${slug}, ${slug}, ${body}, 'person', ${by}, 'person', ${by})`,
  );
  return id;
}

async function skill(db: Database, orgId: string, slug: string) {
  const id = crypto.randomUUID();
  await db.execute(
    sql`insert into skills (id, org_id, slug, name, description, body, source) values (${id}, ${orgId}, ${slug}, ${slug}, 'how', 'body', 'manual')`,
  );
  return id;
}

test("a workspace moves into another one: people matched by email, shared rows merged, the rest copied with its dates", async () => {
  // Here: Ana's workspace, with its right hand, a reviewer, a DM, two tasks, a wiki page and a skill.
  const ana = await person(target, "Ana", "ana@example.com");
  const { organization: here, general: hereGeneral } = await createOrganization(target, ana, { name: "Acme" });
  const reviewer = await createAgent(
    target,
    ana,
    here.id,
    { name: "Reviewer", handle: "reviewer" },
    { model: "claude-sonnet-5-5" },
  );
  const [hereRightHand] = await q<{ id: string }>(
    target,
    sql`select id from agents where org_id = ${here.id} and builtin is not null`,
  );
  const hereDm = await openPersonAgentDm(target, here.id, ana, String(hereRightHand?.id));
  await issue(target, here.id, 1, "Here one", ana);
  await issue(target, here.id, 2, "Here two", ana);
  await page(target, here.id, "home", "Our home", ana);
  await skill(target, here.id, "builder");

  // There: the same Ana under another id and case, Bruno, its own right hand, a reviewer to merge and Max.
  const anaThere = await person(source, "Ana", "Ana@Example.com");
  const bruno = await person(source, "Bruno", "bruno@example.com");
  const { organization: there, general: thereGeneral } = await createOrganization(source, anaThere, {
    name: "Other",
  });
  await source.execute(
    sql`insert into organization_members (org_id, user_id, role) values (${there.id}, ${bruno}, 'member')`,
  );
  const reviewerThere = await createAgent(
    source,
    anaThere,
    there.id,
    { name: "Reviewer", handle: "old-reviewer" },
    { model: "claude-sonnet-5-5" },
  );
  const max = await createAgent(
    source,
    anaThere,
    there.id,
    { name: "Max", handle: "max" },
    { model: "claude-sonnet-5-5" },
  );
  const [thereRightHand] = await q<{ id: string }>(
    source,
    sql`select id from agents where org_id = ${there.id} and builtin is not null`,
  );
  const thereDm = await openPersonAgentDm(source, there.id, anaThere, String(thereRightHand?.id));
  const [dev] = await q<{ id: string }>(
    source,
    sql`insert into channels (id, org_id, name, created_at) values (${crypto.randomUUID()}, ${there.id}, 'dev', '2026-02-01T09:00:00Z') returning id`,
  );
  const devId = String(dev?.id);
  await message(source, there.id, devId, { user: bruno }, "Shipping the app");
  await message(source, there.id, devId, { agent: max.id }, "Build is green");
  await message(source, there.id, devId, { agent: reviewerThere.id }, "Looks good");
  await message(source, there.id, thereGeneral.id, { user: anaThere }, "Hello there");
  await message(source, there.id, thereDm.id, { user: anaThere }, "Private note");
  for (const n of [1, 2, 3]) await issue(source, there.id, n, `There ${n}`, anaThere);
  await page(source, there.id, "home", `See https://old.example.com/${there.id}/wiki/plan`, anaThere);
  await skill(source, there.id, "builder");
  await skill(source, there.id, "theirs-only");
  // Max ran on a computer of that server: the computer is not copied, Max is, without it.
  const [machine] = await q<{ id: string }>(
    source,
    sql`insert into machines (id, org_id, name) values (${crypto.randomUUID()}, ${there.id}, 'their-box') returning id`,
  );
  await source.execute(sql`update agents set machine_id = ${String(machine?.id)} where id = ${max.id}`);
  await source.execute(
    sql`insert into agent_checkouts (org_id, agent_id, machine_id) values (${there.id}, ${max.id}, ${String(machine?.id)})`,
  );

  const options = {
    source,
    target,
    sourceOrgId: there.id,
    targetOrgId: here.id,
    mergeAgents: { "old-reviewer": "reviewer" },
    replaceText: [["https://old.example.com/", "https://agentes.example.com/"]] as [string, string][],
    renameSuffix: "old",
  };
  const count = async () =>
    Number(
      (await q<{ n: number }>(target, sql`select count(*)::int as n from messages where org_id = ${here.id}`))[0]?.n,
    );
  const messagesBefore = await count();

  // A dry run reports the same and changes nothing.
  const dry = await transferWorkspace({ ...options, commit: false });
  expect(dry.committed).toBe(false);
  expect(dry.problems).toEqual([]);
  expect(await count()).toBe(messagesBefore);
  expect(dry.resign.map((r) => r.table)).toEqual(["machines"]);

  const report = await transferWorkspace({ ...options, commit: true });
  expect(report.committed).toBe(true);
  expect(report.problems).toEqual([]);
  expect(report.tables.map(({ table, ...r }) => [table, r.source, r.inserted + r.merged])).toEqual(
    report.tables.map(({ table, ...r }) => [table, r.source, r.skipped ? 0 : r.source]),
  );

  // People: Ana is the one already here, Bruno is new and a member.
  expect(report.people.map((p) => [p.name, p.outcome]).sort()).toEqual([
    ["Ana", "matched"],
    ["Bruno", "created"],
  ]);
  const members = await q<{ user_id: string }>(
    target,
    sql`select user_id from organization_members where org_id = ${here.id} order by user_id`,
  );
  expect(members.map((m) => m.user_id).sort()).toEqual([ana, bruno].sort());

  // #general, the DM with the right hand and the right hand itself merged; #dev and its messages copied, with dates.
  const general = await q<{ body: string; author_user_id: string }>(
    target,
    sql`select body, author_user_id from messages where channel_id = ${hereGeneral.id} and body = 'Hello there'`,
  );
  expect(general).toEqual([{ body: "Hello there", author_user_id: ana }]);
  const dm = await q<{ channel_id: string }>(target, sql`select channel_id from messages where body = 'Private note'`);
  expect(dm[0]?.channel_id).toBe(hereDm.id);
  const devHere = await q<{ body: string; author_agent_id: string | null; created_at: string }>(
    target,
    sql`select body, author_agent_id, (created_at at time zone 'UTC')::text as created_at from messages where org_id = ${here.id} and channel_id = ${devId} order by body`,
  );
  expect(devHere.map((m) => [m.body, m.author_agent_id])).toEqual([
    ["Build is green", max.id],
    ["Looks good", reviewer.id],
    ["Shipping the app", null],
  ]);
  expect(devHere[0]?.created_at).toStartWith("2026-03-01 10:00:00");
  const agents = await q<{ handle: string; machine_id: string | null }>(
    target,
    sql`select handle, machine_id from agents where org_id = ${here.id} order by handle`,
  );
  expect(agents.map((a) => a.handle)).toEqual(["lodi", "max", "reviewer"]);
  expect(agents.find((a) => a.handle === "max")?.machine_id).toBeNull();
  expect(report.tables.find((t) => t.table === "agent_checkouts")).toMatchObject({
    source: 1,
    inserted: 1,
    cascaded: 1,
  });

  // Tasks follow this workspace's; a taken slug gets the suffix, a free one stays; links point here.
  expect(report.issueNumbers).toEqual([
    { from: 1, to: 3 },
    { from: 2, to: 4 },
    { from: 3, to: 5 },
  ]);
  const [counter] = await q<{ last: number }>(target, sql`select last from issue_counters where org_id = ${here.id}`);
  expect(counter?.last).toBe(5);
  const skills = await q<{ slug: string }>(
    target,
    sql`select slug from skills where org_id = ${here.id} order by slug`,
  );
  expect(skills.map((s) => s.slug)).toEqual(["builder", "builder-old", "theirs-only"]);
  const [moved] = await q<{ body: string }>(
    target,
    sql`select body from wiki_pages where org_id = ${here.id} and slug = 'home-old'`,
  );
  expect(moved?.body).toBe(`See https://agentes.example.com/${here.id}/wiki/plan`);

  // Nothing of the source workspace's id is left here.
  const leftover = await q<{ n: number }>(
    target,
    sql`select count(*)::int as n from messages where org_id = ${there.id}`,
  );
  expect(leftover[0]?.n).toBe(0);
});

// Two workspaces of one server merge: the source is read from a copy of this database and deleted here first.
test.skipIf(Boolean(process.env.TEST_DATABASE_URL))(
  "a workspace moves into another one of the same server, read from a copy of its database",
  async () => {
    const server = await createTestDatabase();
    closers.push(server.close);
    const db = server.db;
    const ana = await person(db, "Ana", "ana@example.com");
    const { organization: here } = await createOrganization(db, ana, { name: "Personal" });
    await createAgent(db, ana, here.id, { name: "Reviewer", handle: "reviewer" }, { model: "claude-sonnet-5-5" });
    await issue(db, here.id, 1, "Here one", ana);
    await skill(db, here.id, "builder");

    const { organization: there, general: thereGeneral } = await createOrganization(db, ana, { name: "Client" });
    await createAgent(db, ana, there.id, { name: "Reviewer", handle: "reviewer" }, { model: "claude-sonnet-5-5" });
    const max = await createAgent(db, ana, there.id, { name: "Max", handle: "max" }, { model: "claude-sonnet-5-5" });
    const hello = await message(db, there.id, thereGeneral.id, { agent: max.id }, "Hello from the client");
    for (const n of [1, 2]) await issue(db, there.id, n, `There ${n}`, ana);
    await skill(db, there.id, "builder");

    if (!server.pglite) throw new Error("needs PGlite");
    const copy = await cloneTestDatabase(server.pglite);
    closers.push(copy.close);
    const options = {
      source: copy.db,
      target: db,
      sourceOrgId: there.id,
      targetOrgId: here.id,
      mergeAgents: { reviewer: "reviewer" },
      renameSuffix: "client",
    };

    // Without the flag it refuses, since the same ids are already here.
    await expect(transferWorkspace({ ...options, commit: false })).rejects.toThrow("--same-server");

    const dry = await transferWorkspace({ ...options, sameServer: true, commit: false });
    expect(dry.problems).toEqual([]);
    const still = await q<{ n: number }>(db, sql`select count(*)::int as n from organizations where id = ${there.id}`);
    expect(still[0]?.n).toBe(1);

    const report = await transferWorkspace({ ...options, sameServer: true, commit: true });
    expect(report.problems).toEqual([]);
    expect(report.people.map((p) => p.outcome)).toEqual(["matched"]);
    const gone = await q<{ n: number }>(db, sql`select count(*)::int as n from organizations where id = ${there.id}`);
    expect(gone[0]?.n).toBe(0);
    const [moved] = await q<{ org_id: string; author_agent_id: string }>(
      db,
      sql`select org_id, author_agent_id from messages where id = ${hello}`,
    );
    expect(moved).toEqual({ org_id: here.id, author_agent_id: max.id });
    expect(report.issueNumbers).toEqual([
      { from: 1, to: 2 },
      { from: 2, to: 3 },
    ]);
    const skills = await q<{ slug: string }>(db, sql`select slug from skills where org_id = ${here.id} order by slug`);
    expect(skills.map((s) => s.slug)).toEqual(["builder", "builder-client"]);
    const handles = await q<{ handle: string }>(
      db,
      sql`select handle from agents where org_id = ${here.id} order by handle`,
    );
    expect(handles.map((a) => a.handle)).toEqual(["lodi", "max", "reviewer"]);
  },
);
