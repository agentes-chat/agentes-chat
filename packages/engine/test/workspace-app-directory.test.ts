/** The list of the workspace's people, as an app that was given it reads it (ADR 0409 §6), and the id of a person's Need. */
import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createMemoryRateLimiter } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import { PLATFORM_URL } from "../../app/src/sql";
import {
  appAccess,
  changeAppAccess,
  connectAppAccount,
  createRole,
  decideReachRequest,
  pageNames,
  removeMember,
  reportPageError,
  setMemberRoles,
  setUserBlocked,
} from "../src/index";
import { type ExecutionsApp, executionsApp, executionsSandbox } from "./executions-app";
import { addMember, addUser } from "./fixtures";
import { channel, placesSource } from "./places-app";
import { hearing } from "./posts-app";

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
const sourceOf = (needs: string, more = "") => {
  const source = placesSource(needs);
  const index = source["index.ts"]
    .replace('language: "en",', `language: "en", ${TOLD} ${more}`)
    .replace("{ AppError,", "{ AppError, account, secret, secrets,");
  return { ...source, "index.ts": index };
};
/** `more`: of its definition. `decided`: all it asks for is approved. */
const open = async (needs: string, more = "", decided = true) => {
  const approve = (_: unknown, pieces: { id: string }[]) => pieces.map(({ id }) => ({ id }));
  a = await executionsApp(sandbox, sourceOf(needs, more), undefined, undefined, decided ? approve : null);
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

describe("the email addresses of the people in the list", () => {
  const TEAM = 'team: need.directory({ label: "Write to them", emails: true }),';
  const LIST = { id: "place:team", kind: "place", need: "team", is: "directory", label: "Write to them" };
  const EMAILS = { id: "emails:team", kind: "emails", need: "team", label: "Write to them", hosts: [] };
  const HAS = "return ctx.needs.team.hasEmails()";
  const REFUSED = { refused: "not_bound", what: "team", reason: "emails" };
  const said = (code: string) =>
    look(
      `try { return await (async () => { ${code} })(); } catch (error) { return { refused: error.code, what: error.what, reason: error.reason }; }`,
    );
  const emails = (...ids: string[]) => said(`return ctx.needs.team.emails(${JSON.stringify(ids)})`);
  const access = () => appAccess(a.f.db, a.asking);
  /** Its request, as it stands, with these pieces approved. */
  const approve = async (...ids: string[]) =>
    decideReachRequest(
      a.deps,
      { ...a.asking, request: (await access()).request?.id ?? "" },
      ids.map((id) => ({ id })),
    );
  /** The app with its request undecided. */
  const asked = async (needs = TEAM) => {
    await open(needs, "", false);
    return (await access()).request;
  };

  test("are asked beside the list, and without them the app is live and knows that it has none", async () => {
    expect((await asked())?.pieces).toEqual([LIST, EMAILS] as never);
    const decided = await approve("place:team");
    expect(decided.approved).toEqual(["place:team"]);
    expect(await names()).toEqual([a.f.owner.name]);
    expect(await look(HAS)).toBe(false);
    expect(await emails(a.f.owner.id)).toEqual(REFUSED);
    // Nobody is asked again for what they left out, until somebody has it asked.
    const now = await access();
    expect(now.request).toBeNull();
    expect(now.emailsMissing).toEqual([{ need: "team", label: "Write to them", asked: false }]);
  });

  test("go with the list where that is declined, whatever was ticked", async () => {
    await asked();
    expect(await approve("emails:team")).toMatchObject({ status: "declined", approved: [] });
    expect((await access()).places).toEqual([]);
    const declined = await a.f.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "workspace_app.reach_declined"));
    expect(declined.map(({ details }) => details.kind).sort()).toEqual(["emails", "place"]);
  });

  test("approved, are read only of the people in the list, as every member sees them", async () => {
    await asked();
    await approve("place:team", "emails:team");
    const { db, org, owner } = a.f;
    const [ana, rui, eva] = [
      await addMember(db, org.id, "member", "Ana"),
      await addMember(db, org.id, "member", "Rui"),
      await addMember(db, org.id, "member", "Eva"),
    ];
    const stranger = await addUser(db, "Stranger");
    expect(await look(HAS)).toBe(true);
    await removeMember(db, owner.id, org.id, rui.id);
    await setUserBlocked({ db }, eva.id, { blocked: true, reason: "abuse" });
    expect(await emails(ana.id, rui.id, eva.id, stranger.id, a.f.agent.id, "", ana.email)).toEqual([
      { id: ana.id, email: ana.email },
    ]);
    expect(await emails(stranger.id)).toEqual([]);
    expect(await emails(...Array.from({ length: 101 }, (_, i) => `${i}`))).not.toBeArray();
    // The list itself still says none.
    expect(JSON.stringify(await look("return ctx.needs.team.list()"))).not.toContain(ana.email);
  });

  test("are taken back alone, in a call that runs too, and asked for again without a new Version", async () => {
    await asked();
    await approve("place:team", "emails:team");
    const running =
      look(`const read = async () => { try { return (await ctx.needs.team.emails(["${a.f.owner.id}"])).length; } catch (error) { return error.reason; } };
      const first = await read();
      for (let i = 0; i < 400; i++) {
        const now = await read();
        if (now !== first) return [first, now];
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return "never";`);
    await Bun.sleep(300);
    const now = await change({ emailsOut: ["team"] });
    expect(now.places).toMatchObject([{ need: "team", emails: false }]);
    expect(now.emailsMissing).toEqual([{ need: "team", label: "Write to them", asked: false }]);
    expect(await running).toEqual([1, "emails"]);
    expect(await look(HAS)).toBe(false);
    expect(await names()).toEqual([a.f.owner.name]);

    const again = await change({ emailsAgain: ["team"] });
    expect(again.request?.pieces).toEqual([EMAILS] as never);
    expect(again.emailsMissing).toMatchObject([{ asked: true }]);
    await approve("emails:team");
    expect(await emails(a.f.owner.id)).toEqual([{ id: a.f.owner.id, email: a.f.owner.email }]);
    expect(await a.f.db.$count(schema.workspaceAppVersions)).toBe(1);
  });

  test("go with the list as that is taken back, and are asked for again beside it", async () => {
    await asked();
    await approve("place:team", "emails:team");
    const now = await change({ placesOut: ["team"] });
    // One row says it: the list is asked for, and they come with it.
    expect([now.placesMissing.length, now.emailsMissing]).toEqual([1, []]);
    expect(await said(HAS)).toEqual({ refused: "not_bound", what: "team" });
    expect((await change({ placesAgain: ["team"] })).request?.pieces).toEqual([LIST, EMAILS] as never);
    await approve("place:team");
    // Given again without them, it has none, whatever it had before.
    expect(await look(HAS)).toBe(false);
  });

  test("that are asked for alone go from the request with the list", async () => {
    await asked();
    await approve("place:team");
    expect((await change({ emailsAgain: ["team"] })).request?.pieces).toEqual([EMAILS] as never);
    expect((await change({ placesOut: ["team"] })).request).toBeNull();
  });

  test("have the app's code told that they are gone, and not that the list is", async () => {
    await asked();
    await approve("place:team", "emails:team");
    await change({ emailsOut: ["team"] });
    await hearing(a).settle();
    expect((await a.notes()).map((what) => JSON.parse(what))).toEqual([{ need: "team", emails: true }]);
  });

  test("that a later Version asks for are asked once it is live, and it waits for nobody", async () => {
    await open(TEAM.replace(", emails: true", ""));
    expect(await said("return ctx.needs.team.emails([])")).not.toBeArray();
    expect(await look(HAS)).toBe(false);
    const made = await a.submit(sourceOf(TEAM), 1);
    expect(made).toMatchObject({ ok: true, live: true });
    expect((await access()).request?.pieces).toEqual([EMAILS] as never);
    expect(await look(HAS)).toBe(false);
    await approve("emails:team");
    expect(await look(HAS)).toBe(true);
    // One that no longer asks for them can't read them, though they are given still.
    await a.submit(sourceOf(TEAM.replace(", emails: true", "")), 2);
    expect(await look(HAS)).toBe(false);
  });

  test("name in the request every outside service they could go to", async () => {
    await open(
      `${TEAM} site: need.browser({ label: "Fill in", sites: ["forms.example.com"] }),`,
      `hosts: ["api.example.com"], accounts: { crm: account({ scope: "app", hosts: ["crm.example.com"], auth: secrets({ key: secret({ label: "Key" }) }) }) },`,
      false,
    );
    const { request } = await access();
    expect(request?.pieces.find(({ kind }) => kind === "emails")).toEqual({
      ...EMAILS,
      hosts: ["api.example.com", "crm.example.com", "forms.example.com"],
    } as never);
  });

  test("are in nothing that is kept of the app: no log, record, audit entry or event", async () => {
    await asked();
    await approve("place:team", "emails:team");
    const { email, id } = a.f.owner;
    await look(`console.log("wrote to", (await ctx.needs.team.emails(["${id}"]))[0].email); return 1`);
    await refused(look(`throw new Error("no answer from " + (await ctx.needs.team.emails(["${id}"]))[0].email)`));
    await change({ emailsOut: ["team"] });
    const { db } = a.f;
    await a.appSandbox.records?.flush();
    const kept = {
      calls: await db.select().from(schema.workspaceAppCalls),
      audit: await db.select().from(schema.auditLog),
      jobs: await db.select().from(schema.outbox),
      requests: await db.select().from(schema.workspaceAppRequests),
      lost: await db.select().from(schema.workspaceAppTakenBack),
    };
    expect(JSON.stringify(kept.calls)).toContain("wrote to •••");
    expect(kept.audit.filter(({ details }) => details.kind === "emails").map(({ action }) => action)).toHaveLength(3);
    for (const [name, rows] of Object.entries(kept))
      expect([name, JSON.stringify(rows).includes(email)]).toEqual([name, false]);
  });

  test("that a later Version no longer asks for are still in nothing that is kept of what it says", async () => {
    const CLIENTS =
      'accounts: { client: account({ scope: "app", many: true, hosts: ["crm.example.com"], auth: secrets({ key: secret({ label: "Key" }) }) }) },';
    await open(TEAM, CLIENTS);
    const { db, owner } = a.f;
    const { email, id } = owner;
    await look(`return (await ctx.needs.team.emails(["${id}"])).length`);
    await a.call("note", { what: email });
    const made = await a.submit(sourceOf(TEAM.replace(", emails: true", ""), CLIENTS), 1);
    expect(made).toMatchObject({ live: true });

    const KEPT = '(await ctx.sql.exec("select what from notes")).rows[0].what';
    await look(`console.log("wrote to", ${KEPT}); return 1`);
    const run = await a.start(
      "steps",
      `console.log("sent to", ${KEPT}); throw new Error("no answer from " + ${KEPT})`,
      { title: `A letter to ${email}` },
    );
    await a.settle();
    a.later(60_000);
    await a.settle();
    expect((await a.row(run)).state).toBe("halted");
    const said = { message: `${email} has no page`, stack: `draw@page.js:3:14\nat Page (page.js:3:14)` };
    const page = { version: 2, kind: "draw" as const, ...said, route: `/people/${email}` };
    await reportPageError({ db, rateLimiter: createMemoryRateLimiter() }, a.asking, page);
    await connectAppAccount(a.deps, a.asking, "client", {
      key: email,
      over: null,
      fields: { key: { value: "abcdefgh" } },
    });
    await a.appSandbox.records?.flush();

    const kept = {
      calls: await db.select().from(schema.workspaceAppCalls),
      logs: await db.select().from(schema.workspaceAppExecutionLogs),
      steps: await a.stepRows(run),
      pages: await db.select().from(schema.workspaceAppPageErrors),
      audit: await db.select().from(schema.auditLog),
    };
    expect(JSON.stringify(kept.calls)).toContain("wrote to •••");
    expect(JSON.stringify(kept.logs)).toContain("sent to •••");
    expect(JSON.stringify(kept.steps.map(({ error }) => error))).toContain("no answer from •••");
    expect(kept.pages).toMatchObject([{ message: "••• has no page", stack: said.stack, route: "•••" }]);
    expect(kept.audit.find(({ action }) => action === "workspace_app.account_connected")?.details).toMatchObject({
      key: "•••",
    });
    for (const [name, rows] of Object.entries(kept))
      expect([name, JSON.stringify(rows).includes(email)]).toEqual([name, false]);
    // What it wrote for people is its own, and so is what it named what it does.
    expect((await a.row(run)).title).toBe(`A letter to ${email}`);
  });

  test("stand as the app wrote them in what it posts for people", async () => {
    let room = "";
    a = await executionsApp(
      sandbox,
      sourceOf(`${TEAM} room: need.channel({ label: "Results", post: true }),`),
      undefined,
      undefined,
      async (f, pieces) => {
        room = (await channel(f, { name: "results" })).id;
        return pieces.map(({ id }) => ({ id, ...(id === "place:room" ? { place: { channel: room } } : {}) }));
      },
    );
    Object.assign(a.deps.places as object, { pubsub: a.f.pubsub });
    const text = "Orders go to orders@example.com from Monday";
    await a.call("act", { code: `return ctx.needs.room.post({ text: ${JSON.stringify(text)} })` });
    const { messages } = schema;
    const posted = await a.f.db.select({ body: messages.body }).from(messages).where(eq(messages.channelId, room));
    expect(posted).toEqual([{ body: text }]);
  });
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

test("the Building guide's app for reaching people works without their addresses, and gives one once it may", async () => {
  const guide = await Bun.file(new URL("../../app/skills/people.md", import.meta.url)).text();
  const [, index = ""] = [...guide.matchAll(/```ts\n([\s\S]*?)```/g)].map(([, code]) => code);
  a = await executionsApp(sandbox, { "index.ts": index }, undefined, undefined, null);
  const { owner } = a.f;
  const approve = async (...ids: string[]) => {
    const { request } = await appAccess(a.f.db, a.asking);
    await decideReachRequest(
      a.deps,
      { ...a.asking, request: request?.id ?? "" },
      ids.map((id) => ({ id })),
    );
  };
  const reach = () => a.call("reach", { person: owner.id });
  await approve("place:team");
  expect(await reach()).toMatchObject({ name: owner.name, email: null });
  await change({ emailsAgain: ["team"] });
  await approve("emails:team");
  expect(await reach()).toMatchObject({ name: owner.name, email: owner.email });
});
