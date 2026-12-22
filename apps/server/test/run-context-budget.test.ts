import { afterEach, expect, test } from "bun:test";
import { desc, eq, queryTrace, schema, tracingLogger } from "@agenteschat/db";
import { enableCaches, type StageTiming } from "@agenteschat/engine";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
const counts = tracingLogger.logQuery;
afterEach(async () => {
  tracingLogger.logQuery = counts;
  enableCaches(false);
  await t.close();
});

test("a mention's context on warm caches, with every tool source of the server: its statements stay few, and none of the listing's runs twice", async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" }, embeddings: true });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, agentId, channelId } = await seedOrg(owner);
  await t.db
    .insert(schema.agentScopes)
    .values(["*", "browser:use"].map((scope) => ({ orgId, agentId, scope })))
    .onConflictDoNothing();
  enableCaches();
  const read: { store: unknown; statement: string }[] = [];
  tracingLogger.logQuery = (query = "", params: unknown[] = []) => {
    read.push({ store: queryTrace.getStore(), statement: `${query} ${JSON.stringify(params)}` });
    counts();
  };
  const mention = async (body: string) => {
    read.length = 0;
    expect(
      (await owner(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, { json: { body } })).status,
    ).toBe(201);
    await t.drain();
  };
  await mention("@dev warm up");
  await mention("@dev how do I deploy the rocket?");
  const [run] = await t.db
    .select({ profiles: schema.agentRuns.profiles })
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.agentId, agentId))
    .orderBy(desc(schema.agentRuns.createdAt))
    .limit(1);
  const [profile] = (run?.profiles ?? []) as { stages: StageTiming[] }[];
  const parts = Object.fromEntries(
    (profile?.stages.find((s) => s.stage === "context")?.parts ?? []).map((p) => [p.stage, p.queries]),
  );
  expect(parts.tools_granted).toBeLessThanOrEqual(22);
  expect(parts.build).toBeLessThanOrEqual(27);
  // What several sources ask, one read answers (`ListedFor`). The claim and its trigger come before the listing.
  const claim = read.findIndex((r) => r.store && r.statement.startsWith('update "agent_runs"'));
  const listing = read
    .slice(claim)
    .filter((r) => r.store === read[claim]?.store)
    .slice(2, (parts.tools_granted ?? 0) + 1)
    .map((r) => r.statement);
  expect(listing.filter((s, i) => listing.indexOf(s) !== i)).toEqual([]);
});
