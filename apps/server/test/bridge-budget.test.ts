import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@agenteschat/adapters";
import { eq, queryTrace, schema, tracingLogger } from "@agenteschat/db";
import {
  enableCaches,
  handleMissionMcpCall,
  handleMissionMcpList,
  issueRunToolToken,
  revokeRunToolTokens,
  setAgentHold,
} from "@agenteschat/engine";
import { browser, createTestServer, pairComputer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
const counts = tracingLogger.logQuery;
afterEach(async () => {
  tracingLogger.logQuery = counts;
  enableCaches(false);
  await t.close();
});

/** A run of an agent on its paired computer, its two bridge frames, and warm caches. */
async function bridgedRun() {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" }, embeddings: true });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, agentId, channelId } = await seedOrg(owner);
  await t.db
    .insert(schema.agentScopes)
    .values(["*", "browser:use"].map((scope) => ({ orgId, agentId, scope })))
    .onConflictDoNothing();
  const { machineId } = await pairComputer(t, (path, init) => owner(`/api/app/organizations/${orgId}${path}`, init), {
    os: "linux",
    arch: "x64",
    runnerVersion: "1.0.0",
    protocol: MACHINE_PROTOCOL_VERSION,
  });
  await t.db.update(schema.agents).set({ machineId }).where(eq(schema.agents.id, agentId));
  const [person] = await t.db.select({ id: schema.users.id }).from(schema.users);
  // Written straight to its table: posted, it would start a run of its own.
  const [message] = await t.db
    .insert(schema.messages)
    .values({ orgId, channelId, authorType: "person", authorUserId: person?.id, body: "hi" })
    .returning();
  if (!message) throw new Error("no message");
  const [run] = await t.db
    .insert(schema.agentRuns)
    .values({
      orgId,
      agentId,
      channelId,
      threadRootId: message.id,
      triggerMessageId: message.id,
      trigger: "mention",
      hop: 1,
      status: "running",
      brain: "claude_code",
      transcript: { messages: [] },
      startedAt: new Date(),
    })
    .returning();
  if (!run) throw new Error("no run");
  const token = await issueRunToolToken(t.db, { orgId, agentId, machineId, runId: run.id });
  const deps = { db: t.db, pubsub: t.adapters.pubsub, tools: t.engine.tools } as Parameters<
    typeof handleMissionMcpList
  >[0];
  const list = () => handleMissionMcpList(deps, machineId, { type: "mcp.list", callId: "list", taskId: "run", token });
  let calls = 0;
  const call = (tool: string) =>
    handleMissionMcpCall(deps, machineId, {
      type: "mcp.call",
      callId: `call-${++calls}`,
      taskId: "run",
      tool,
      args: {},
      token,
    });
  enableCaches();
  await list();
  await call("no_such_tool");
  return { orgId, agentId, runId: run.id, list, call };
}

/** What `work` returned and every statement it ran, with its values. */
async function traced<T>(work: () => Promise<T>) {
  const store = { count: 0 };
  const statements: string[] = [];
  tracingLogger.logQuery = (query = "", params: unknown[] = []) => {
    if (queryTrace.getStore() === store) statements.push(`${query} ${JSON.stringify(params)}`);
    counts();
  };
  const out = await queryTrace.run(store, work);
  tracingLogger.logQuery = counts;
  return { out, statements };
}

test("a run's list and call through the bridge on warm caches, with every tool source of the server: few statements, none twice", async () => {
  const { runId, list, call } = await bridgedRun();
  const listed = await traced(list);
  expect(listed.out.ok).toBe(true);
  expect(listed.statements.length).toBeLessThanOrEqual(13);
  expect(listed.statements.filter((s, i) => listed.statements.indexOf(s) !== i)).toEqual([]);

  const called = await traced(() => call("no_such_tool"));
  expect(called.out).toMatchObject({ ok: false, error: { code: "tool.unknown" } });
  expect(called.statements.length).toBeLessThanOrEqual(18);
  expect(called.statements.filter((s, i) => called.statements.indexOf(s) !== i)).toEqual([]);
  // Counted on the run without its transcript being read or rewritten.
  const [row] = await t.db
    .select({ transcript: schema.agentRuns.transcript })
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.id, runId));
  expect(row?.transcript).toEqual({ messages: [], bridgeCalls: 2 });
});

test("on warm caches, the bridge's next frame follows a change to what the run may do", async () => {
  const { orgId, agentId, runId, list, call } = await bridgedRun();
  const names = async () => {
    const out = await list();
    return out.ok ? out.tools.map((tool) => tool.name) : [];
  };
  const steered = (transcript: Record<string, unknown>) =>
    t.db.update(schema.agentRuns).set({ transcript }).where(eq(schema.agentRuns.id, runId));
  expect(await names()).toContain("ask_choices");

  // Nobody behind it, then a person who wrote into it: `ask_choices` is for a run a person is behind.
  const [routed] = await t.db
    .insert(schema.messages)
    .values({
      orgId,
      channelId: (await t.db.select().from(schema.agentRuns))[0]?.channelId as string,
      authorType: "agent",
      authorAgentId: agentId,
      body: "on it",
    })
    .returning();
  await t.db
    .update(schema.agentRuns)
    .set({ triggerMessageId: routed?.id as string })
    .where(eq(schema.agentRuns.id, runId));
  expect(await names()).not.toContain("ask_choices");
  const [person] = await t.db.select({ id: schema.users.id }).from(schema.users);
  await steered({ messages: [], steeredBy: person?.id });
  expect(await names()).toContain("ask_choices");

  await setAgentHold(t.db, orgId, agentId, { held: true, reason: "network.test" });
  expect(await list()).toMatchObject({ ok: false, error: { code: "agent.paused" } });
  expect(await call("list_issues")).toMatchObject({ ok: false, error: { code: "agent.paused" } });
  await setAgentHold(t.db, orgId, agentId, { held: false, reason: null });
  expect((await list()).ok).toBe(true);

  await t.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, runId));
  expect(await list()).toMatchObject({ ok: false, error: { code: "bridge.run_ended" } });
  expect(await call("list_issues")).toMatchObject({ ok: false, error: { code: "bridge.run_ended" } });

  await t.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, runId));
  expect((await list()).ok).toBe(true);
  await revokeRunToolTokens(t.db, { runId });
  expect(await list()).toMatchObject({ ok: false, error: { code: "bridge.invalid_token" } });
});
