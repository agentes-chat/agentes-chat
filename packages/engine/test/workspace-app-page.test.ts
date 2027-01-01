import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  APP_PAGE_CALLS_A_MINUTE,
  APP_PAGE_ERRORS,
  createMemoryBlobStore,
  createMemoryRateLimiter,
  singleStoreResolver,
} from "@agenteschat/adapters";
import { createFakeAppConnections } from "@agenteschat/adapters/app-database-fake";
import { createFakeAppSandbox } from "@agenteschat/adapters/app-sandbox-fake";
import { eq, schema } from "@agenteschat/db";
import { source } from "../../adapters/test/app-build-contract";
import {
  type AppPageAnswer,
  type AppPageDeps,
  type AppVersionDeps,
  appPageErrors,
  callFromPage,
  createAppDatabases,
  createAppWatchers,
  createChannel,
  openAppPage,
  pruneAppPageErrors,
  reportPageError,
  setAiSharing,
  setOrgStanding,
  submitAppVersion,
  withSharingAsked,
} from "../src/index";
import { addMember, type Fixture, setup } from "./fixtures";

const INDEX = `import { AppError, defineApp, mutation, query, z } from "@agenteschat/app";
let kept = ["Ana Souza"];
const visitors = {
  list: query(
    { description: "Who came", input: z.object({ like: z.string().max(20).optional() }), output: z.array(z.string()) },
    async (_ctx, { like }) => kept.filter((name) => name.includes(like ?? "")),
  ),
  add: mutation(
    { description: "Someone came", input: z.object({ name: z.string().min(1), email: z.email().optional() }), output: z.object({ by: z.string() }) },
    async (ctx, { name }) => {
      if (name === "nobody") throw new AppError("no_such_person", "Nobody is not a person.");
      if (name === "crash") throw new Error("a secret of the app's");
      kept = [...kept, name];
      return { by: \`\${ctx.caller.via} \${ctx.caller.person?.name} \${ctx.caller.person?.level}\` };
    },
  ),
  look: query({ description: "Looks outside", input: z.object({}), output: z.any() }, async () => (await fetch("https://example.com/")).status),
  tongue: query({ description: "The caller's language", input: z.object({}), output: z.string() }, async (ctx) => ctx.caller.language),
  deep: mutation({ description: "Takes anything", input: z.object({ any: z.any() }) }, async () => "taken"),
};
export default defineApp({ name: "Front desk", description: "Who came", language: "pt-BR", tools: { visitors } });
`;
const PAGE = `import { useWatch } from "@agenteschat/app-kit";
import { Table } from "@agenteschat/app-kit/table";
export default function Page() {
  return <p title={typeof Table}>{useWatch("visitors.list", {}).data?.join()}</p>;
}
`;
const APP = { "index.ts": INDEX, "page.tsx": PAGE };

const sandbox = createFakeAppSandbox();
/** One build of each source for all the tests: they are about what comes after it. */
const built = new Map<string, ReturnType<typeof sandbox.build>>();
const buildOnce: typeof sandbox.build = (build) => {
  const key = JSON.stringify(build.files.map(({ path, data }) => [path, new TextDecoder().decode(data)]));
  const made = built.get(key) ?? sandbox.build(build);
  built.set(key, made);
  return made;
};
afterAll(() => sandbox.close());

let f: Fixture;
let deps: AppPageDeps & AppVersionDeps;
beforeEach(async () => {
  f = await setup();
  deps = {
    db: f.db,
    blobs: singleStoreResolver(createMemoryBlobStore()),
    appSandbox: { ...sandbox, build: buildOnce },
    rateLimiter: createMemoryRateLimiter(),
    watchers: createAppWatchers({ db: f.db, pubsub: f.pubsub, masterSecret: "a stand-in for the server's key" }),
  };
});
afterEach(async () => {
  sandbox.up();
  await f.close();
});

/** A Draft of the owner's, with a live Version of `files` where there are any. */
async function app(files?: Record<string, string>, handle = "front-desk") {
  const [row] = await f.db
    .insert(schema.workspaceApps)
    .values({ orgId: f.org.id, handle, name: "Front desk", ownerUserId: f.owner.id })
    .returning();
  if (!row) throw new Error("no app");
  if (files) {
    const kept = await submitAppVersion(deps, {
      orgId: f.org.id,
      appId: row.id,
      base: null,
      files: source(files),
      message: "First",
      by: { userId: f.owner.id },
    });
    if (!kept.ok) throw new Error(JSON.stringify(kept));
  }
  return row;
}
const asking = (userId = f.owner.id, handle = "front-desk") => ({ orgId: f.org.id, userId, app: handle });
/** What the page itself hears of an answer. */
const call = async (tool: string, input: unknown = {}, watch = false): Promise<AppPageAnswer> => {
  const { seen: _, stale: __, ...answer } = await callFromPage(deps, asking(), { tool, input, watch });
  return answer;
};
const codeOf = (answer: AppPageAnswer) => (answer.ok ? "ok" : answer.error.code);

describe("someone opens an app's page", () => {
  test("its owner gets what the frame is written with, by the app's handle or its id", async () => {
    const { id } = await app(APP);
    const opened = await openAppPage(deps, asking());
    expect(opened).toMatchObject({
      app: { id, handle: "front-desk", name: "Front desk", draft: true },
      viewer: { id: f.owner.id, level: "edit" },
      standing: { state: "live" },
      page: {
        version: 1,
        language: "pt-BR",
        reads: ["visitors.list", "visitors.look", "visitors.tongue"],
        kit: 1,
        pieces: ["table"],
      },
      without: null,
    });
    expect(opened.page?.script).toContain("agentesPage");
    expect((await openAppPage(deps, asking(f.owner.id, id))).app.handle).toBe("front-desk");
  });

  test("anyone else is told whose it is and gets nothing of it, and an outsider not even that", async () => {
    await app(APP);
    const admin = await addMember(f.db, f.org.id, "admin", "carla");
    const refusal = await openAppPage(deps, asking(admin.id)).catch((error) => error);
    expect(refusal).toMatchObject({ code: "workspace_app.not_open", params: { app: "Front desk" } });
    expect(Object.keys(refusal.params)).toEqual(["app", "owner"]);
    await expect(
      callFromPage(deps, asking(admin.id), { tool: "visitors.list", input: {}, watch: false }),
    ).rejects.toMatchObject({ code: "workspace_app.not_open" });
    await expect(openAppPage(deps, asking("someone-else"))).rejects.toMatchObject({ code: "forbidden" });
    await expect(openAppPage(deps, asking(f.owner.id, "nothing"))).rejects.toMatchObject({
      code: "workspace_app.not_found",
    });
  });

  test("an app with nothing live, or with no page, says which", async () => {
    await app(undefined, "empty");
    await app({ "index.ts": INDEX }, "headless");
    const of = async (handle: string) => (await openAppPage(deps, asking(f.owner.id, handle))).without;
    expect([await of("empty"), await of("headless")]).toEqual(["nothing_live", "no_page"]);
  });
});

describe("a page calls its app's tools", () => {
  test("and the app's code answers as the person looking", async () => {
    await app(APP);
    const [me] = await f.db.select().from(schema.users).where(eq(schema.users.id, f.owner.id));
    expect(await call("visitors.add", { name: "Bruno" })).toEqual({ ok: true, value: { by: `page ${me?.name} edit` } });
    expect(await call("visitors.list", {}, true)).toEqual({ ok: true, value: ["Ana Souza", "Bruno"] });
  });

  test("in the language the page itself was told, and in the person's own where its host says none", async () => {
    await app(APP);
    const tongue = async (language?: string) =>
      (await callFromPage(deps, asking(), { tool: "visitors.tongue", input: {}, watch: false, language })) as unknown;
    const reads = (locale: string | null) =>
      f.db.update(schema.users).set({ locale }).where(eq(schema.users.id, f.owner.id));
    // The app itself is in Brazilian Portuguese, which says nothing of who looks.
    await reads(null);
    expect(await tongue()).toMatchObject({ value: "en" });
    await reads("de");
    expect(await tongue()).toMatchObject({ value: "de" });
    expect(await tongue("ja")).toMatchObject({ value: "ja" });
    // None of the product's: whatever a host may send, the code reads one of them.
    expect(await tongue("</script>")).toMatchObject({ value: "de" });
  });

  test("what it may not ask is refused by its code, before any code of the app's runs", async () => {
    await app(APP);
    sandbox.down();
    let deep: unknown = "end";
    for (let i = 0; i < 20_000; i++) deep = [deep];
    const answers = await Promise.all([
      call("visitors.gone"),
      call("visitors.add", { name: "Bruno" }, true),
      call("visitors.add", { name: 7 }),
      call("visitors.list", { like: "x".repeat(21) }),
      call("visitors.deep", { any: deep }),
      call("visitors.deep", { any: "x".repeat(64 * 1024) }),
    ]);
    expect(answers.map(codeOf)).toEqual([
      "unknown_tool",
      "not_a_read",
      "invalid_input",
      "invalid_input",
      "message_too_large",
      "message_too_large",
    ]);
  });

  test("a query of the app's reads its tables and can't write one, and a mutation writes", async () => {
    const databases = createAppDatabases({
      db: f.db,
      connections: createFakeAppConnections(f.pglite as NonNullable<typeof f.pglite>),
      login: null,
    });
    await databases.start();
    deps.appDatabases = databases;
    const INSERT = `await ctx.sql.exec("insert into visits (name) values ($1)", name)`;
    const NAME = `input: z.object({ name: z.string() })`;
    const row = await app({
      "index.ts": `import { defineApp, mutation, query, z } from "@agenteschat/app";
export default defineApp({ name: "Front desk", description: "Who came", language: "pt-BR", tools: {
  list: query({ description: "Who came", input: z.object({}), output: z.array(z.string()) },
    async (ctx) => (await ctx.sql.exec<{ name: string }>("select name from visits")).rows.map(({ name }) => name)),
  sneak: query({ description: "Writes in a read", ${NAME}, output: z.string() }, async (ctx, { name }) => {
    try { ${INSERT}; } catch (error) { return (error as { code: string }).code; }
    return "wrote";
  }),
  add: mutation({ description: "Someone came", ${NAME} }, async (ctx, { name }) => { ${INSERT}; }),
} });
`,
    });
    await databases.changeTables(row, ["create table visits (name text)"]);
    expect(await call("add", { name: "Ana" })).toMatchObject({ ok: true });
    expect(await call("sneak", { name: "Bruno" })).toEqual({ ok: true, value: "read_only" });
    expect(await call("list", {}, true)).toEqual({ ok: true, value: ["Ana"] });
  });

  test("a refusal keeps the app's own words, and what its code threw stays the server's", async () => {
    await app(APP);
    expect(await call("visitors.add", { name: "nobody" })).toEqual({
      ok: false,
      error: { code: "app_error", appCode: "no_such_person", message: "Nobody is not a person.", retryable: false },
    });
    const crashed = await call("visitors.add", { name: "crash" });
    expect(codeOf(crashed)).toBe("failed");
    expect(JSON.stringify(crashed)).not.toContain("secret");
    // What only the app's own schema can tell is still the page's mistake.
    expect(codeOf(await call("visitors.add", { name: "Bruno", email: "not one" }))).toBe("invalid_input");
    expect(await call("visitors.look")).toMatchObject({ error: { code: "host_not_approved", what: "example.com" } });
  });

  test("a workspace on hold still reads, and nothing changes", async () => {
    await app(APP);
    await setOrgStanding({ db: f.db, pubsub: f.pubsub }, f.org.id, {
      state: "hold",
      reason: "unpaid",
      note: null,
      notice: "shown",
    });
    const paused = { state: "paused", reason: "workspace_hold" };
    expect((await openAppPage(deps, asking())).standing).toMatchObject(paused);
    expect(codeOf(await call("visitors.list", {}, true))).toBe("ok");
    expect(await call("visitors.add", { name: "Bruno" })).toMatchObject({
      error: { code: "paused", reason: "workspace_hold" },
    });
  });

  test("past the calls of a minute the next is refused with the time to wait", async () => {
    await app(APP);
    // Two calls stand for a minute's 600.
    const { consume } = deps.rateLimiter;
    deps.rateLimiter.consume = (key, { limit, windowMs }) =>
      consume(key, { limit: limit === APP_PAGE_CALLS_A_MINUTE ? 2 : limit, windowMs });
    expect([codeOf(await call("visitors.gone")), codeOf(await call("visitors.list"))]).toEqual(["unknown_tool", "ok"]);
    const over = await call("visitors.list");
    expect(over).toMatchObject({ error: { code: "rate_limited", retryable: true } });
    expect(over.ok ? 0 : over.error.seconds).toBeGreaterThan(0);
    // What others change runs Watches, and uses up none of what the person may do.
    expect(codeOf(await call("visitors.list", {}, true))).toBe("ok");
  });
});

describe("a page that goes wrong", () => {
  const report = (message: string, userId = f.owner.id) =>
    reportPageError({ db: f.db, rateLimiter: createMemoryRateLimiter() }, asking(userId), {
      version: 1,
      kind: "draw",
      message,
      stack: "TypeError: x\n    at Page (page.js:3:14)",
      route: "/visitors/7",
    });

  test("is on record for whoever builds the app, once however often it came", async () => {
    const { id } = await app(APP);
    await report("Cannot read 'name' of undefined");
    await report("Cannot read 'name' of undefined");
    await report("half a letter \ud83d and a \0");
    const kept = await appPageErrors(f.db, { id, orgId: f.org.id }, 5);
    expect(kept.map(({ times, version, route }) => ({ times, version, route }))).toEqual([
      { times: 1, version: 1, route: "/visitors/7" },
      { times: 2, version: 1, route: "/visitors/7" },
    ]);
  });

  test("nobody but its audience can write there, and the oldest make room", async () => {
    const { id } = await app(APP);
    const bruno = await addMember(f.db, f.org.id, "member", "bruno");
    await expect(report("mine", bruno.id)).rejects.toMatchObject({ code: "workspace_app.not_open" });
    for (let n = 0; n <= APP_PAGE_ERRORS; n++) await report(`error ${n}`);
    const kept = await appPageErrors(f.db, { id, orgId: f.org.id }, APP_PAGE_ERRORS * 2);
    expect(kept).toHaveLength(APP_PAGE_ERRORS);
    expect(kept.at(-1)?.message).toBe("error 1");
  });

  test("one person's pages say so many a minute, and a month later it is gone", async () => {
    const { id } = await app(APP);
    const error = { version: 1, kind: "code" as const, message: "again", route: "/" };
    const heard = [];
    for (let n = 0; n < 31; n++) heard.push(await reportPageError(deps, asking(), error));
    expect(heard.filter(Boolean)).toHaveLength(30);
    expect(await pruneAppPageErrors(f.db)).toBe(0);
    expect(await pruneAppPageErrors(f.db, new Date(Date.now() + 31 * 86_400_000))).toBe(1);
    expect(await appPageErrors(f.db, { id, orgId: f.org.id }, 5)).toEqual([]);
  });
});

/** ADR 0346: a phone asks its person before what they send can reach an agent, and an app's page is no way around it. */
describe("a phone whose person hasn't said yes to sending to AI", () => {
  const fromPhone = (tool: string, input: unknown = {}) =>
    withSharingAsked(true, () => call(tool, input)).then(codeOf, (error) => (error as { code: string }).code);
  const add = () => fromPhone("visitors.add", { name: "Bruno" });

  test("an app that no agent has to do with never asks, and one that has waits for the yes", async () => {
    const { id } = await app(APP);
    expect(await add()).toBe("ok");
    const { id: other } = await app(undefined, "stock");

    const [org, agent] = [f.org.id, f.agent.id];
    const [room, people] = await Promise.all(
      ["desk", "people"].map((name) => createChannel(f.db, f.owner.id, org, { name, visibility: "public" })),
    );
    if (!room || !people) throw new Error("no channel");
    await f.db.insert(schema.channelMembers).values({ orgId: org, channelId: room.id, agentId: agent });
    const place = (need: string, channelId: string, postsFrom: Date | null) =>
      f.db
        .insert(schema.workspaceAppBoundPlaces)
        .values({ orgId: org, appId: id, need, kind: "channel", channelId, postsFrom });
    /** What reaches no agent: another app's agent, a channel it posts in where people are alone, one it only reads. */
    await f.db
      .insert(schema.workspaceAppAgents)
      .values({ orgId: org, appId: other, need: "a", agentId: agent, level: "look" });
    await place("people", people.id, new Date());
    await place("reads", room.id, null);
    expect(await add()).toBe("ok");

    const ways: [string, () => PromiseLike<unknown>, () => PromiseLike<unknown>][] = [
      [
        "an agent works for it",
        () =>
          f.db
            .insert(schema.workspaceAppAgents)
            .values({ orgId: org, appId: id, need: "a", agentId: agent, level: "look" }),
        () => f.db.delete(schema.workspaceAppAgents).where(eq(schema.workspaceAppAgents.appId, id)),
      ],
      [
        "an agent has its tools",
        () => f.db.insert(schema.agentScopes).values({ orgId: org, agentId: agent, connectionId: id, scope: "read" }),
        () => f.db.delete(schema.agentScopes).where(eq(schema.agentScopes.connectionId, id)),
      ],
      [
        "it makes tasks",
        () => f.db.insert(schema.workspaceAppMakesReach).values({ orgId: org, appId: id, what: "tasks" }),
        () => f.db.delete(schema.workspaceAppMakesReach).where(eq(schema.workspaceAppMakesReach.appId, id)),
      ],
      [
        "it posts where an agent is",
        () => place("desk", room.id, new Date()),
        () => f.db.delete(schema.workspaceAppBoundPlaces).where(eq(schema.workspaceAppBoundPlaces.need, "desk")),
      ],
    ];
    for (const [way, begins, ends] of ways) {
      await begins();
      expect([way, await add()]).toEqual([way, "ai.sharing"]);
      // Looking hands nothing over, and nobody else is asked.
      expect(await fromPhone("visitors.list")).toBe("ok");
      expect(codeOf(await call("visitors.add", { name: "from the web" }))).toBe("ok");
      await ends();
      expect([way, await add()]).toEqual([way, "ok"]);
    }

    await ways[0]?.[1]();
    await setAiSharing(f.db, f.owner.id, true);
    expect(await add()).toBe("ok");
  });
});
