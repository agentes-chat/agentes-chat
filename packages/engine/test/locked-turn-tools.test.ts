import { afterEach, expect, test } from "bun:test";
import {
  channelTopic,
  createMemoryPubSub,
  createMemoryRateLimiter,
  MACHINE_PROTOCOL_VERSION,
} from "@agenteschat/adapters";
import { and, desc, eq, schema, sql, tracingLogger } from "@agenteschat/db";
import { type ModelRequest, ProviderError } from "@agenteschat/providers";
import { everyToolSource } from "../eval/turns";
import {
  answerQuestion,
  authenticateIntegrationApp,
  type BrainEvent,
  type BrainTool,
  type BrainTurn,
  bridgeToolsFor,
  createApprovalRequestToolSource,
  createDashboard,
  createIntegrationApp,
  createJobHandlers,
  createPersonalBrowserToolSource,
  createProductHelpToolSource,
  createTeamStatusToolSource,
  decideApproval,
  drainOutbox,
  EVERY_TOOL,
  executeRoutineRun,
  executeToolForRun,
  grantScopes,
  insertWidget,
  listApprovals,
  type MachineStatus,
  openDm,
  postAsApp,
  postPersonMessage,
  queueRoutineRun,
  RIGHT_HAND,
  rightHandPrompt,
  setAgentBrain,
  syncWidgetRoutine,
  type ToolDefinition,
  type ToolSource,
  turnLock,
} from "../src";
import { enableCaches } from "../src/cache";
import { absorbBrowserCall, type ToolSideEffects } from "../src/run-tools";
import { computerAgent, scriptedComputerBrain, statusOf } from "./engine-brains-fixtures";
import { addMember, type Fixture, setup } from "./fixtures";
import { routineDeps, routineRow } from "./routine-fixtures";

/**
 * A Claude Code turn locked to our tools (`turnLock` `chat`) has no ToolSearch, so every tool it is given goes whole on
 * each model call (ADR 0043, addendum of 2026-12-25): its run lists the same short list every time, and finds the rest.
 */

let f: Fixture | undefined;
const logQuery = tracingLogger.logQuery;
afterEach(async () => {
  tracingLogger.logQuery = logQuery;
  enableCaches(false);
  const current = f;
  f = undefined;
  await current?.close();
});

/** A locked run's groups, but the right hand's. */
const LOCKED = ["locked_run", "tool:personal_browser"];

type Listed = { groups: string[] | undefined; tools: BrainTool[]; every: BrainTool[]; turn: BrainTurn };

const names = (tools: readonly { name: string }[] = []) => tools.map((t) => t.name);
const sizeOf = (tools: readonly { name: string; description: string; inputSchema: unknown }[] = []) =>
  JSON.stringify(tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }))).length;
const said = (what: string, l: Listed) =>
  console.log(
    `${what}: ${sizeOf(l.every)} characters of ${l.every.length} tools, ${sizeOf(l.tools)} of the ${l.tools.length} listed`,
  );

const done = (text = "ok"): BrainEvent[] => [
  { type: "usage", input: 1, output: 1, source: "plan", model: "claude-sonnet-5-5" },
  { type: "done", text },
];

/** `@dev` on Claude Code with every tool source of the server, and what each of its turns, and the right hand's, lists. */
async function world(
  options: {
    status?: Partial<MachineStatus>;
    reply?: NonNullable<Parameters<typeof setup>[0]>["reply"];
    toolSources?: ToolSource[];
    script?: (n: number, turn: BrainTurn, machineId: string) => AsyncIterable<BrainEvent> | BrainEvent[];
  } = {},
) {
  const every = everyToolSource();
  const judged: string[] = [];
  const fx = await setup({
    ...every,
    rightHand: true,
    judge: (kind) => {
      judged.push(kind);
      return 0;
    },
    reply: options.reply ?? (() => ({ chunks: ["ok"] })),
    toolSources: [
      ...every.toolSources,
      createApprovalRequestToolSource(),
      createProductHelpToolSource("selfhost"),
      createTeamStatusToolSource(),
      createPersonalBrowserToolSource({ pubsub: createMemoryPubSub(), secret: "test" }),
      ...(options.toolSources ?? []),
    ],
  });
  f = fx;
  await grantScopes(
    fx.db,
    fx.org.id,
    fx.agent.id,
    ["sandbox:run", "issues:write", "drive:read", "drive:write", "deploys:read", "deploys:run"].map((scope) => ({
      connectionId: null,
      scope,
    })),
  );
  const machineId = await computerAgent(fx);
  const listed: Listed[] = [];
  const { brain } = scriptedComputerBrain(async function* (n, turn) {
    const id = { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId };
    const list = () => bridgeToolsFor({ db: fx.db, pubsub: fx.pubsub, tools: fx.tools }, id);
    const keep = (groups: string[]) =>
      fx.db
        .update(schema.agentRuns)
        .set({
          transcript: sql`jsonb_set(${schema.agentRuns.transcript}, '{toolGroups}', ${JSON.stringify(groups)}::jsonb)`,
        })
        .where(eq(schema.agentRuns.id, turn.runId));
    const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, turn.runId));
    const groups = (run?.transcript as { toolGroups?: string[] } | null)?.toolGroups;
    const tools = await list();
    // The same run with every tool it is granted, as an unlocked turn lists them.
    await keep([EVERY_TOOL]);
    const whole = await list();
    await keep(groups ?? []);
    listed.push({ groups, tools, every: whole, turn });
    yield* options.script ? options.script(n, turn, machineId) : done();
  });
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: { claude_code: () => brain },
    machines: {
      status: async (id) => statusOf(id, { orgId: fx.org.id, protocol: MACHINE_PROTOCOL_VERSION, ...options.status }),
    },
  });
  const drain = () => drainOutbox(fx.db, handlers);
  const post = async (channelId: string, body: string) => {
    await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, channelId, { body });
    await drain();
  };
  /** Lodi, on the owner's Claude plan signed in on that computer. */
  const lodi = async () => {
    const [row] = await fx.db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, fx.org.id), eq(schema.agents.builtin, RIGHT_HAND)));
    if (!row) throw new Error("no right hand");
    const account = "0193dddd-0000-4000-8000-0000000000a1";
    await fx.db
      .update(schema.machines)
      .set({ executors: { claude: { version: "2.1.318", loggedIn: true }, detectedAt: new Date().toISOString() } })
      .where(eq(schema.machines.id, machineId));
    await fx.db.insert(schema.machineAccounts).values({
      id: account,
      orgId: fx.org.id,
      machineId,
      kind: "claude_code",
      label: "Claude",
      status: "active",
      createdBy: fx.owner.id,
      shared: true,
    });
    await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, row.id, { brain: "claude_code", account });
    const dm = await openDm(fx.db, fx.owner.id, fx.org.id, { agentId: row.id });
    return { agent: row, dm };
  };
  /** An integration app's message in #general. */
  const app = async (text: string) => {
    const made = await createIntegrationApp({ db: fx.db, keyWrappers: [fx.keyWrapper] }, fx.owner.id, fx.org.id, {
      name: "Support bot",
      color: "teal",
      channels: [{ channelId: fx.general.id, canPost: true }],
    });
    const principal = await authenticateIntegrationApp(fx.db, `Bearer ${made.token}`);
    if (!principal) throw new Error("token refused");
    const traffic = { db: fx.db, pubsub: fx.pubsub, rateLimiter: createMemoryRateLimiter() };
    await postAsApp(traffic, principal, { channelId: fx.general.id, text });
    await drain();
  };
  return { fx, machineId, listed, judged, post, lodi, app, drain };
}

const lastRun = async (fx: Fixture) =>
  (await fx.db.select().from(schema.agentRuns).orderBy(desc(schema.agentRuns.createdAt)).limit(1))[0];

/** Tools Lodi's prompt names for work on a computer and pictures: found with `find_tools`, beside what they go with. */
const NAMED_ON_DEMAND = ["computer_status", "desktop_ask_person", "generate_image", "run_code", "start_task"];
/** Its prompt's other names: a field, `workspace_action`'s actions, and a core tool only an outside chat's run has. */
const NOT_ON_DEMAND = ["first_task", "track_kpi", "stop_kpi", "send_view_link"];

test("Lodi: the same short list in every run, with every tool its own prompt sends it to", async () => {
  const w = await world();
  const { agent, dm } = await w.lodi();
  await w.post(dm.id, "Hi! What can you do?");
  await w.post(w.fx.general.id, "@lodi who takes care of deploys here?");
  await w.post(dm.id, "Make an agent that answers our customers, please");
  const [first, second, third] = w.listed as [Listed, Listed, Listed];
  said("Lodi on Claude Code", first);
  // Byte for byte, whatever was asked and wherever: the start of what the provider keeps cached.
  expect(JSON.stringify(second.tools)).toBe(JSON.stringify(first.tools));
  expect(JSON.stringify(third.tools)).toBe(JSON.stringify(first.tools));
  expect(w.judged).not.toContain("tool_groups");
  expect(sizeOf(first.tools)).toBeLessThan(sizeOf(first.every) * 0.55);

  const listed = names(first.tools);
  const all = names(first.every);
  const prompt = await rightHandPrompt(
    { db: w.fx.db },
    {
      orgId: w.fx.org.id,
      agent,
      personId: w.fx.owner.id,
      inDm: true,
      seat: Promise.resolve({ state: "seat" }) as never,
    },
  );
  // Every word written as a tool's name counts too: this world lacks some of the server's tools (the desktop's).
  const named = [
    ...new Set([
      ...all.filter((name) => new RegExp(`(?<![\\w])${name}(?![\\w])`).test(prompt)),
      ...(prompt.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []),
    ]),
  ];
  expect(named.length).toBeGreaterThan(20);
  expect(named.filter((name) => ![...listed, ...NOT_ON_DEMAND].includes(name)).sort()).toEqual(NAMED_ON_DEMAND);
  for (const name of ["say_now", "react", "ask_user", "ask_choices", "expand", "work_in_background", "find_tools"])
    expect(listed).toContain(name);
  // The rest is named where the list would have it, and the prompt says how to run it.
  const search = first.tools.find((t) => t.name === "find_tools")?.description ?? "";
  for (const group of ["Issues", "Calendar", "Computer and code", "Files (Drive)"]) expect(search).toContain(group);
  // No count: a tool more in a group would write the whole conversation to the cache again.
  expect(search).not.toMatch(/\(\d+\)/);
  expect(first.turn.system + (first.turn.conversation ?? "")).toContain(
    "run it with `use_tool` (also any tool named here",
  );
}, 60_000);

/** What a turn does by calling tools it doesn't list: each through `use_tool`, over the runner bridge. */
async function* throughUseTool(
  fx: Fixture,
  turn: BrainTurn,
  machineId: string,
  calls: { tool: string; arguments: Record<string, unknown> }[],
): AsyncIterable<BrainEvent> {
  for (const [i, input] of calls.entries()) {
    const call = { id: `u-${i}`, name: "use_tool", input };
    const id = { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId };
    yield { type: "tool_call", ...call, executed: await executeToolForRun(fx.jobDeps, id, call) };
  }
  yield* done("");
}

test("what a locked turn doesn't list runs through use_tool, asks as itself, and the run goes on with the same list", async () => {
  const why = "You asked for the site to go live today, and staging has had this version since Monday.";
  const deploy = (service: string) => ({
    tool: "deploy_service",
    arguments: { service, environment: "production", why },
  });
  const w = await world({
    script: (n, turn, machineId) =>
      n > 0 ? done("Deployed.") : throughUseTool(w.fx, turn, machineId, [deploy("web"), deploy("billing")]),
  });
  // No Run code: the agent's Claude Code has no tool of its own.
  await w.fx.db.delete(schema.agentScopes).where(eq(schema.agentScopes.scope, "sandbox:run"));
  await w.post(w.fx.general.id, "@dev deploy the site");
  expect(await lastRun(w.fx)).toMatchObject({ status: "waiting_approval" });
  const asked = await listApprovals(w.fx.db, w.fx.owner.id, w.fx.org.id, { status: "pending" });
  expect(asked.map((a) => a.tool)).toEqual(["deploy_service", "deploy_service"]);
  for (const a of asked)
    await decideApproval({ db: w.fx.db, pubsub: w.fx.pubsub }, w.fx.owner.id, w.fx.org.id, a.id, {
      decision: JSON.stringify(a).includes("billing") ? "refuse" : "approve",
    });
  await w.drain();
  expect(await lastRun(w.fx)).toMatchObject({ status: "done" });
  const [before, after] = w.listed as [Listed, Listed];
  said("an agent with Run code off", before);
  expect(before.groups).toEqual(LOCKED);
  expect(names(before.tools)).not.toContain("deploy_service");
  expect(JSON.stringify(after.tools)).toBe(JSON.stringify(before.tools));
  // What was decided reads under the tool's own name, as after a direct call.
  const told = after.turn.trigger;
  expect(told).toContain("deploy_service: ");
  expect(told).toContain("deploy_service (not done): ");
  expect(told).not.toContain("use_tool");
}, 60_000);

test("a skill asked for in a locked turn: once its audience is chosen, the agent is told nothing was made yet", async () => {
  const w = await world({
    script: (n, turn, machineId) =>
      n > 0
        ? done()
        : throughUseTool(w.fx, turn, machineId, [
            {
              tool: "mcp__agentes__create_skill",
              arguments: { name: "weekly", description: "When posting the weekly report.", body: "# Weekly report" },
            },
          ]),
  });
  const { fx } = w;
  await addMember(fx.db, fx.org.id, "member", "luz");
  await fx.db.delete(schema.agentScopes).where(eq(schema.agentScopes.scope, "sandbox:run"));
  await w.post(fx.general.id, "@dev make a skill from the weekly report");
  expect(names(w.listed[0]?.tools)).not.toContain("create_skill");
  const [question] = await fx.db.select().from(schema.agentQuestions);
  await answerQuestion(fx, fx.owner.id, fx.org.id, question?.id ?? "", { choice: question?.choices?.[0] });
  await w.drain();
  expect(w.listed[1]?.turn.trigger).toContain("Nothing has changed yet. Call create_skill again");
}, 60_000);

test("an app's message lists short; a person's message and Files only list every tool", async () => {
  const w = await world();
  const { fx } = w;
  await w.post(fx.general.id, "@dev is the site up?");
  await w.app("@dev is the site up?");
  const [person, outside] = w.listed as [Listed, Listed];
  said("an app's message", outside);
  expect(person.groups).toEqual([EVERY_TOOL]);
  expect(JSON.stringify(person.tools)).toBe(JSON.stringify(person.every));
  expect(outside.groups).toEqual(LOCKED);
  expect(sizeOf(outside.tools)).toBeLessThan(sizeOf(outside.every) / 2);
  // Each run's list goes with the lock its turns get.
  const lock = async (runId: string) => {
    const [agent] = await fx.db.select().from(schema.agents).where(eq(schema.agents.id, fx.agent.id));
    return turnLock(fx.db, agent, { orgId: fx.org.id, runId });
  };
  expect(await lock(person.turn.runId)).toBeNull();
  expect(await lock(outside.turn.runId)).toBe("chat");

  // "Files only" keeps Claude Code's ToolSearch, so nothing changes there.
  await fx.db.delete(schema.agentScopes).where(eq(schema.agentScopes.scope, "sandbox:run"));
  await grantScopes(fx.db, fx.org.id, fx.agent.id, [{ connectionId: null, scope: "sandbox:files" }]);
  await w.post(fx.general.id, "@dev and now?");
  expect(w.listed[2]?.groups).toEqual([EVERY_TOOL]);
  expect(await lock(w.listed[2]?.turn.runId ?? "")).toBe("files");
}, 60_000);

test("a session goes on only with the list it started with: Claude Code refuses a tool that left it", async () => {
  const w = await world();
  const { dm } = await w.lodi();
  await w.post(dm.id, "Hi! What can you do?");
  await w.post(dm.id, "And what else?");
  const [first, second] = w.listed.map((l) => l.turn.session);
  expect(second).toMatchObject({ id: first?.id, resume: true });

  await w.post(w.fx.general.id, "@dev is the site up?");
  await w.app("@dev is the site up?");
  const [person, outside] = w.listed.slice(2).map((l) => l.turn.session);
  expect(outside?.id).not.toBe(person?.id);
  expect(outside?.resume).toBeFalsy();
}, 60_000);

test("a computer whose commands are off lists short", async () => {
  const access = { tools: { commands: false, claude: true } } as MachineStatus["access"];
  const w = await world({ status: { access } });
  await w.post(w.fx.general.id, "@dev is the site up?");
  expect(w.listed[0]?.groups).toEqual(LOCKED);
}, 60_000);

test("a widget's refresh in a locked turn has its connected apps' reads in hand, and no other tool of theirs", async () => {
  const crm = Bun.randomUUIDv7();
  const appTool = (name: string, scope: string): ToolDefinition => ({
    name,
    description: name,
    inputSchema: { type: "object", properties: {} },
    scope,
    connectionId: crm,
    connectorLabel: "CRM",
    execute: async () => ({ content: "ok" }),
  });
  const w = await world({
    toolSources: [
      {
        name: "crm",
        tools: async () => [appTool("crm_list_deals", "crm:read"), appTool("crm_update_deal", "crm:write")],
      },
    ],
  });
  const { fx } = w;
  await fx.db.insert(schema.connectorConnections).values({
    id: crm,
    orgId: fx.org.id,
    connector: "crm",
    label: "CRM",
    toolPrefix: "crm",
    serverUrl: "https://mcp.example.com",
    authType: "none",
  });
  await fx.db
    .insert(schema.agentScopes)
    .values(
      ["crm:read", "crm:write"].map((scope) => ({ orgId: fx.org.id, agentId: fx.agent.id, connectionId: crm, scope })),
    );
  await fx.db.delete(schema.agentScopes).where(eq(schema.agentScopes.scope, "sandbox:run"));
  const dash = { db: fx.db, pubsub: fx.pubsub, context: fx.context };
  const board = await createDashboard(dash, fx.owner.id, fx.org.id, {
    title: "Sales",
    audience: "private",
    editPolicy: "owner",
  });
  const widget = await insertWidget(dash, {
    orgId: fx.org.id,
    dashboardId: board.id,
    agentId: fx.agent.id,
    title: "Open deals",
    prompt: "How many deals are open.",
    format: "kpi",
    schedule: "manual",
    spec: { kind: "kpi", value: 1 },
    createdByUserId: fx.owner.id,
  });
  const routineId = (await syncWidgetRoutine(dash, fx.org.id, widget.id, { ensure: true })) ?? "";
  const queued = await queueRoutineRun({ db: fx.db }, await routineRow(fx, routineId), new Date(), "manual");
  await executeRoutineRun(routineDeps(fx), queued?.id ?? "");
  await w.drain();
  const refresh = w.listed[0] as Listed;
  said("a widget's refresh", refresh);
  expect(names(refresh.tools)).toContain("crm_list_deals");
  expect(names(refresh.tools)).not.toContain("crm_update_deal");
  expect(refresh.tools.find((t) => t.name === "crm_list_deals")?.upFront).toBe(true);
  // Any other run of the agent finds them.
  await w.post(fx.general.id, "@dev is the site up?");
  expect(w.listed.at(-1)?.groups).toEqual(LOCKED);
  expect(names(w.listed.at(-1)?.tools)).not.toContain("crm_list_deals");
}, 60_000);

test("the person's own browser is in hand in a locked turn, only where the run has it", async () => {
  const w = await world();
  const { fx } = w;
  const orgId = fx.org.id;
  const agentId = fx.agent.id;
  await fx.db.delete(schema.agentScopes).where(eq(schema.agentScopes.scope, "sandbox:run"));
  await grantScopes(fx.db, orgId, agentId, [{ connectionId: null, scope: "browser:use" }]);
  const [device] = await fx.db
    .insert(schema.browserDevices)
    .values({ orgId, ownerUserId: fx.owner.id, tokenHash: "x" })
    .returning();
  await fx.db.insert(schema.browserDeviceGrants).values({ orgId, deviceId: device?.id ?? "", agentId });
  const dm = await openDm(fx.db, fx.owner.id, orgId, { agentId });
  await w.post(dm.id, "Fill in the form in my browser");
  await w.post(fx.general.id, "@dev is the site up?");
  const [alone, channel] = w.listed as [Listed, Listed];
  expect(alone.groups).toEqual(LOCKED);
  expect(names(alone.tools)).toContain("personal_browser");
  expect(names(channel.every)).not.toContain("personal_browser");
  expect(names(channel.tools)).not.toContain("personal_browser");
}, 60_000);

test("the key standing in for Lodi's plan lists the core tools, and its plan's own list again when the key is refused", async () => {
  let refuse = false;
  const asked: ModelRequest[] = [];
  const status: Partial<MachineStatus> = {};
  const w = await world({
    status,
    reply: (request) => {
      if ((request.tools?.length ?? 0) > 0) asked.push(request);
      if (refuse) throw new ProviderError("Your credit balance is too low to access the API", false, 400);
      return { chunks: ["ok"] };
    },
  });
  const { dm } = await w.lodi();
  const groups = async () => ((await lastRun(w.fx))?.transcript as { toolGroups?: string[] } | null)?.toolGroups;
  await w.post(dm.id, "Hi");
  const own = await groups();
  expect(own).toEqual(expect.arrayContaining(["locked_run", "setup", "tool:create_issue"]));
  // The workspace's computer is away: the key answers, with what any other brain lists.
  Object.assign(status, { online: false, kind: "managed", lastSeenAt: new Date(0).toISOString() });
  await w.post(dm.id, "And now?");
  expect(await lastRun(w.fx)).toMatchObject({ status: "done", brain: "model" });
  expect(await groups()).toEqual([]);
  expect(names(asked.at(-1)?.tools)).toContain("remember");
  expect(names(asked.at(-1)?.tools)).not.toContain("propose_team");
  // The key refused: the run is its plan's again, waiting for the computer with the list it started with.
  refuse = true;
  await w.post(dm.id, "And tomorrow?");
  expect(await lastRun(w.fx)).toMatchObject({ status: "waiting_input", brain: "claude_code" });
  expect(await groups()).toEqual(own);
}, 60_000);

test("a browser or phone call through use_tool is the same step on the reply as a direct one", () => {
  const at = new Date(0);
  const input = { url: "https://example.com/menu" };
  const direct: ToolSideEffects = {};
  absorbBrowserCall(direct, { name: "browser_open", input }, false, at);
  const through: ToolSideEffects = {};
  absorbBrowserCall(through, { name: "use_tool", input: { tool: "browser_open", arguments: input } }, false, at);
  expect(direct.browser).toHaveLength(1);
  expect(through).toEqual(direct);
});

test("the live line of a browser call through use_tool says the site, as a direct one's does", async () => {
  const url = "https://example.com/menu";
  const w = await world({
    script: async function* (n, turn, machineId) {
      if (n > 0) return yield* done();
      const id = { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId };
      await executeToolForRun(w.fx.jobDeps, id, { id: "direct", name: "browser_open", input: { url } });
      yield* throughUseTool(w.fx, turn, machineId, [{ tool: "browser_open", arguments: { url } }]);
    },
  });
  const lines: unknown[] = [];
  w.fx.pubsub.subscribe(channelTopic(w.fx.general.id), (e) => {
    if (e.type === "agent.tool" && e.tool) lines.push([e.tool, e.detail]);
  });
  await w.post(w.fx.general.id, "@dev open the menu");
  const line = ["browser_open", "example.com/menu"];
  expect(lines).toEqual([line, line]);
}, 60_000);

test("a person's message to an ordinary agent: picking its list reads nothing its start didn't already", async () => {
  const w = await world();
  enableCaches();
  await w.post(w.fx.general.id, "@dev warm up");
  const read: string[] = [];
  tracingLogger.logQuery = (query = "") => {
    read.push(query);
    logQuery();
  };
  await w.post(w.fx.general.id, "@dev is the site up?");
  expect(w.listed.at(-1)?.groups).toEqual([EVERY_TOOL]);
  // The one read of its grants is the turn's own lock, always read fresh: the list goes by the cached ones.
  const grants = read.filter((query) => query.includes('from "agent_scopes"') && query.includes('"scope" in'));
  expect(grants).toHaveLength(1);
}, 60_000);
