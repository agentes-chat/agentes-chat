/** The list of the workspace's people, as an app that was given it reads it (ADR 0409 §6), and the id of a person's Need. */
import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import { PLATFORM_URL } from "../../app/src/sql";
import {
  appAccess,
  changeAppAccess,
  createRole,
  decideReachRequest,
  pageNames,
  removeMember,
  setMemberRoles,
  setUserBlocked,
} from "../src/index";
import { type ExecutionsApp, executionsApp, executionsSandbox } from "./executions-app";
import { addMember, addUser } from "./fixtures";
import { placesSource } from "./places-app";

setDefaultTimeout(60_000);
const sandbox = executionsSandbox();
afterAll(() => sandbox.close());

const TEAM = 'team: need.directory({ label: "Choose who is on duty" }),';
/** Its code is told of what is taken back. */
const TOLD =
  'on: { takenBack: async (ctx, what) => { await ctx.sql.exec("insert into notes (what) values ($1)", JSON.stringify(what)); } },';
const LEAD = 'lead: need.person({ label: "Who decides" }),';
let a: ExecutionsApp;
afterEach(() => a?.close());

const { organizationMembers } = schema;
const isHere = (userId: string) =>
  and(eq(organizationMembers.orgId, a.f.org.id), eq(organizationMembers.userId, userId));
const open = async (needs: string, lead?: string) => {
  const source = placesSource(needs);
  const index = source["index.ts"].replace('language: "en",', `language: "en", ${TOLD}`);
  a = await executionsApp(sandbox, { ...source, "index.ts": index }, undefined, undefined, (f, pieces) =>
    pieces.map(({ id }) => ({ id, ...(id === "person:lead" ? { person: lead ?? f.owner.id } : {}) })),
  );
};
const look = (code: string, who?: string) => a.call("look", { code }, who);
const heard = (code: string) =>
  look(
    `try { return await (async () => { ${code} })(); } catch (error) { return { refused: error.code, what: error.what }; }`,
  );
/** What it was refused with. Not `expect(…).rejects`: it holds the loop that the stand-in's worker answers on. */
const refused = (call: Promise<unknown>) =>
  call.then(
    () => "answered",
    (error) => String(error.message),
  );
const names = async () => (await look("return ctx.needs.team.list()")).people.map((one: { name: string }) => one.name);
const change = (what: Partial<Parameters<typeof changeAppAccess>[2]>) =>
  changeAppAccess(a.deps, a.asking, { changes: [], ...what });
const NOT_GIVEN = { refused: "not_bound", what: "team" };

describe("the list of the workspace's people", () => {
  test("is one yes, with nothing to choose, and its Version is live with it", async () => {
    a = await executionsApp(sandbox, placesSource(TEAM), undefined, undefined, null);
    const { request } = await appAccess(a.f.db, a.asking);
    expect(request?.pieces).toEqual([
      { id: "place:team", kind: "place", need: "team", is: "directory", label: "Choose who is on duty" },
    ]);
    expect(await refused(look("return 1"))).not.toBe("answered");
    await decideReachRequest(a.deps, { ...a.asking, request: request?.id ?? "" }, [{ id: "place:team" }]);
    expect(await names()).toEqual([a.f.owner.name]);
  });

  test("says who each is, whether or not they use the app, and nobody's email address", async () => {
    await open(TEAM);
    const { db, org, owner } = a.f;
    const ana = await addMember(db, org.id, "member", "Ana");
    const rui = await addMember(db, org.id, "member", "Rui");
    const [desk, night] = [
      await createRole(db, owner.id, org.id, { name: "Desk" }),
      await createRole(db, owner.id, org.id, { name: "Night shift" }),
    ];
    await setMemberRoles(db, owner.id, org.id, ana.id, [desk.id, night.id]);
    await db.update(organizationMembers).set({ handle: "ana-lima", timezone: "Asia/Tokyo" }).where(isHere(ana.id));
    await db.update(organizationMembers).set({ outsideOf: "Studio Norte" }).where(isHere(rui.id));

    const { people, next } = await look("return ctx.needs.team.list()");
    expect(next).toBeNull();
    const roles = (await db.select().from(schema.orgRoles).where(eq(schema.orgRoles.orgId, org.id)))
      .filter(({ id }) => [desk.id, night.id].includes(id))
      .sort((x, y) => x.position - y.position)
      .map(({ name }) => name);
    const plain = { handle: null, owner: false, roles: [], timeZone: "UTC", outsideOf: null };
    const by = (id: string) => people.find((one: { id: string }) => one.id === id);
    expect(by(ana.id)).toEqual({
      ...{ id: ana.id, name: "Ana", handle: "ana-lima", owner: false, roles, timeZone: "Asia/Tokyo", outsideOf: null },
    });
    expect(by(rui.id)).toEqual({ ...plain, id: rui.id, name: "Rui", outsideOf: "Studio Norte" });
    expect(by(owner.id)).toMatchObject({ owner: true, roles: [] });
    // Its agent is nobody of it.
    expect(people).toHaveLength(3);
    const emails = (await db.select({ email: schema.users.email }).from(schema.users)).map(({ email }) => email);
    for (const email of emails) expect(JSON.stringify(people)).not.toContain(email);
    // One by an id is the same person, and an id of nobody here is nobody.
    const stranger = await addUser(db, "Stranger");
    const each = [ana.id, stranger.id, a.f.agent.id, "", ana.email];
    expect(await look(`return Promise.all(${JSON.stringify(each)}.map((id) => ctx.needs.team.get(id)))`)).toEqual([
      by(ana.id),
      ...[null, null, null, null],
    ]);
  });

  test("comes a page at a time, each person once, whoever changes their name or joins meanwhile", async () => {
    await open(TEAM);
    const { db, org } = a.f;
    for (const name of ["Bo", "Cai", "Dee", "Eli"]) await addMember(db, org.id, "member", name);
    const all = (await look("return ctx.needs.team.list()")).people.map(({ id }: { id: string }) => id);
    expect(all).toHaveLength(5);
    const seen: string[] = [];
    for (let after: string | null = null; ; ) {
      const page = await look(`return ctx.needs.team.list({ limit: 2, after: ${JSON.stringify(after)} })`);
      seen.push(...page.people.map(({ id }: { id: string }) => id));
      expect(page.people.length).toBeLessThanOrEqual(2);
      await db
        .update(schema.users)
        .set({ name: "Aaa" })
        .where(eq(schema.users.id, all.at(-1)));
      if (page.next === null) break;
      after = page.next;
    }
    expect(seen).toEqual(all);
    expect(await refused(look("return ctx.needs.team.list({ limit: 101 })"))).not.toBe("answered");
    expect(await refused(look('return ctx.needs.team.list({ after: "x" })'))).not.toBe("answered");
  });

  test("has nobody who left the workspace, nor whose account is blocked", async () => {
    await open(TEAM);
    const { db, org, owner } = a.f;
    const [ana, rui] = [await addMember(db, org.id, "member", "Ana"), await addMember(db, org.id, "member", "Rui")];
    expect(await names()).toHaveLength(3);
    await removeMember(db, owner.id, org.id, ana.id);
    await setUserBlocked({ db }, rui.id, { blocked: true, reason: "abuse" });
    expect(await names()).toEqual([owner.name]);
    expect(await look(`return ctx.needs.team.get(${JSON.stringify(ana.id)})`)).toBeNull();
    await setUserBlocked({ db }, rui.id, { blocked: false, reason: null });
    expect((await names()).sort()).toEqual(["Rui", owner.name].sort());
  });

  test("ends at once as it is taken back, in a call that runs too, and is asked for again", async () => {
    await open(TEAM);
    const running =
      look(`const read = async () => { try { return (await ctx.needs.team.list()).people.length; } catch (error) { return error.code; } };
      const first = await read();
      for (let i = 0; i < 400; i++) {
        const now = await read();
        if (now !== first) return [first, now];
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return "never";`);
    await Bun.sleep(300);
    const now = await change({ placesOut: ["team"] });
    expect(now.places).toEqual([]);
    expect(now.placesMissing).toEqual([
      { need: "team", is: "directory", label: "Choose who is on duty", asked: false },
    ]);
    expect(await running).toEqual([1, "not_bound"]);
    for (const code of ["return ctx.needs.team.list()", `return ctx.needs.team.get("${a.f.owner.id}")`])
      expect(await heard(code)).toEqual(NOT_GIVEN);
    // Its code is told, so that it lets go of what it copied.
    expect(await a.f.db.select().from(schema.workspaceAppTakenBack)).toMatchObject([{ need: "team" }]);

    const { request } = await change({ placesAgain: ["team"] });
    await decideReachRequest(a.deps, { ...a.asking, request: request?.id ?? "" }, [{ id: "place:team" }]);
    expect(await names()).toEqual([a.f.owner.name]);
  });

  test("is counted as every read is, and is no place to search or list anything in", async () => {
    await open(TEAM);
    await names();
    await look(`return ctx.needs.team.get("x")`);
    const { places } = await appAccess(a.f.db, a.asking);
    expect(places.map(({ need, is, reads }) => [need, is, reads.at(-1)])).toEqual([["team", "directory", 2]]);
    expect(await look('return ctx.workspace.search("anything")')).toEqual([]);
    const post = (what: string, asked: object) =>
      look(
        `return (await fetch("${PLATFORM_URL}/places/${what}", { method: "POST", body: ${JSON.stringify(JSON.stringify({ need: "team", ...asked }))} })).status`,
      ).catch(() => "refused");
    for (const what of ["messages", "files", "pages", "tasks"]) expect(await post("list", { what })).not.toBe(200);
  });
});

test("a Version that asks for email addresses waits, and nobody is asked for it", async () => {
  a = await executionsApp(
    sandbox,
    placesSource(
      'team: need.directory({ label: "Write to everyone", emails: true }), room: need.channel({ label: "Requests", read: "from_now" }),',
    ),
    undefined,
    undefined,
    null,
  );
  expect((await appAccess(a.f.db, a.asking)).request).toBeNull();
  expect(await refused(look("return ctx.needs.team.list()"))).not.toBe("answered");
});

describe("whom a Need of a person stands for", () => {
  const ID = "return ctx.needs.lead.id()";
  const joined = async (needs: string) => {
    let lead = "";
    a = await executionsApp(sandbox, placesSource(needs), undefined, undefined, async (f, pieces) => {
      lead = (await addMember(f.db, f.org.id, "member", "Lia")).id;
      return pieces.map(({ id }) => ({ id, ...(id === "person:lead" ? { person: lead } : {}) }));
    });
    return lead;
  };

  test("is told only of somebody the app may know, by the id it meets them by everywhere", async () => {
    const lead = await joined(LEAD);
    expect(await look(ID)).toBeNull();
    const changes = [{ who: { type: "person" as const, id: lead }, level: "use" as const }];
    const { request } = await change({ changes });
    if (request)
      await decideReachRequest(
        a.deps,
        { ...a.asking, request: request.id },
        request.pieces.map(({ id }) => ({ id })),
      );
    expect(await look(ID)).toBe(lead);
    expect(await look("return ctx.caller.person.id", lead)).toBe(lead);
    expect(await look("return (await ctx.workspace.people()).map(({ id }) => id)")).toContain(lead);
  });

  test("is told of anybody once the app was given the list, until that is taken back", async () => {
    const lead = await joined(LEAD + TEAM);
    expect(await look(ID)).toBe(lead);
    expect((await look("return ctx.needs.team.get(await ctx.needs.lead.id())")).name).toBe("Lia");
    await change({ placesOut: ["team"] });
    expect(await look(ID)).toBeNull();
    await change({ peopleOut: ["lead"] });
    expect(await heard(ID)).toEqual({ refused: "not_bound", what: "lead" });
  });
});

test("an app's page names somebody of the list, and nobody beyond it", async () => {
  await open(TEAM);
  const { db, org } = a.f;
  const [ana, stranger] = [await addMember(db, org.id, "member", "Ana"), await addUser(db, "Stranger")];
  const shown = () =>
    pageNames(
      a.deps,
      a.asking,
      [ana.id, stranger.id].map((id) => ({ kind: "person" as const, id })),
    );
  expect(await shown()).toEqual([{ name: "Ana" }, null]);
  await change({ placesOut: ["team"] });
  expect(await shown()).toEqual([null, null]);
});

test("the Building guide's own example puts on duty whoever holds a role, and no longer whoever left", async () => {
  const guide = await Bun.file(new URL("../../app/skills/people.md", import.meta.url)).text();
  const [, index = ""] = /```ts\n([\s\S]*?)```/.exec(guide) ?? [];
  const [, tables = ""] = /```sql\n([\s\S]*?)```/.exec(guide) ?? [];
  a = await executionsApp(sandbox, { "index.ts": index, "migrations/0001_duty.sql": tables });
  const { db, org, owner } = a.f;
  const [ana] = [await addMember(db, org.id, "member", "Ana"), await addMember(db, org.id, "member", "Rui")];
  const desk = await createRole(db, owner.id, org.id, { name: "Desk" });
  await setMemberRoles(db, owner.id, org.id, ana.id, [desk.id]);
  expect(await a.call("candidates", { role: "Desk" })).toEqual([{ id: ana.id, name: "Ana" }]);
  const day = "2026-12-24";
  await a.call("put", { day, person: ana.id });
  expect(await a.call("onDuty", { day })).toEqual({ name: "Ana", handle: null, timeZone: "UTC" });
  await removeMember(db, owner.id, org.id, ana.id);
  expect(await a.call("onDuty", { day })).toBeNull();
  expect(await refused(a.call("put", { day, person: ana.id }))).toContain("work here any more");
});
