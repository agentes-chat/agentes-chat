import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { APP_NOT_HELD, APPS_PROTOCOL, createMemoryRateLimiter, type MachineRequest } from "@agenteschat/adapters";
import { type Executor, eq, inArray, schema } from "@agenteschat/db";
import {
  APP_FAILED_STARTS,
  APP_KEEP_MS,
  APP_USE_MINUTES,
  agentHoldsFor,
  archiveAgent,
  bridgeToolsFor,
  createAgentRuns,
  createDeviceToolSource,
  createShownApps,
  type DeviceToolDeps,
  describeCapabilities,
  duplicateAgent,
  endApp,
  ForbiddenError,
  findShownApp,
  grantScopes,
  insertMessage,
  KEEP_RUNNING_GUIDANCE,
  liveApp,
  liveAppNamed,
  MAX_APPS_PER_AGENT,
  type MachineCaller,
  type MachineHub,
  openAgentDm,
  openPersonAgentDm,
  REFUSALS,
  RIGHT_HAND_NOT_OFFERED,
  releaseUnasked,
  type ShownApp,
  type ShownApps,
  setAgentComputerTarget,
  setAgentHold,
  setOrgStanding,
  setShownAppEnded,
  setShownApps,
  shownAppIn,
  stopAgentHold,
  stopCall,
  sweepShownApps,
  type ToolContext,
  updateAgent,
  updateSandboxSettings,
} from "../src";
import { confidentialLockAllows } from "../src/tools/confidential-lock";
import type { ToolDefinition, ToolSource } from "../src/tools/types";
import { addMember, type Fixture, setup } from "./fixtures";
import { connectedComputer, type FakeRunnerOptions, fakeRunner, pairMachine, RUNNER } from "./machine-fixtures";
import { until } from "./stream-fixtures";

/**
 * Apps agents show to people (`show_app`, ADR 0343): which are live, what starts and what wakes, and how each ends. The
 * computer is a fake runner; the way to the app itself is `app-road.test.ts`'s.
 */

let f: Fixture;
let apps: ShownApps;
afterEach(async () => {
  const current: Fixture | undefined = f;
  f = undefined as unknown as Fixture;
  setShownApps(null);
  apps?.stop();
  await current?.machineHub?.stop();
  await current?.close();
});

const SYSTEM = { mode: "system", executors: {} };
const BOARD = { title: "Sales board", port: 3000, start: "bun server.ts" };
type AppRequest = Extract<MachineRequest, { op: "app.start" | "app.stop" | "app.dial" }>;

/** An agent on a computer that runs apps, in a workspace where they are on. */
async function world(options: FakeRunnerOptions = {}, toolSources: ToolSource[] = []) {
  /** What the computer answers to `app.start`, first to last, the last one kept. */
  const states: object[] = [{ state: "ready" }];
  const clock = { now: Date.now() };
  const reached = { value: false };
  f = await setup({
    machines: true,
    toolSources,
    apps: (deps) => {
      apps = createShownApps({
        ...deps,
        road: { reaches: async () => reached.value },
        rateLimiter: createMemoryRateLimiter(() => clock.now),
        askAgainMs: 30,
        now: () => clock.now,
      });
      return apps;
    },
  });
  setShownApps({ host: "files.example.com", orgs: [f.org.id] });
  const asked: AppRequest[] = [];
  const app: FakeRunnerOptions["app"] = (req) => {
    asked.push(req as AppRequest);
    if (req.op === "app.stop") return { stopped: true };
    return (states.length > 1 ? states.shift() : states[0]) as object;
  };
  const exec = () => ({ exitCode: 0, stdout: "<h1>Board</h1>", stderr: "" });
  const computer = { hello: SYSTEM, app, exec, ...options };
  const { paired, runner } = await connectedComputer(f, computer);
  const run = async (channelId = f.general.id, agentId = f.agent.id, brief?: object): Promise<ToolContext> => {
    const message = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId,
      author: { type: "person", userId: f.owner.id },
      body: "show me the board",
      ...(brief ? { meta: { routineBrief: brief } as never } : {}),
    });
    const [row] = await f.db.transaction((tx) => createAgentRuns(tx, message, [agentId], "mention"));
    if (!row) throw new Error("no run");
    if (brief) await f.db.update(schema.agentRuns).set({ background: true }).where(eq(schema.agentRuns.id, row.id));
    const { threadRootId, triggerMessageId } = row;
    return { db: f.db, orgId: f.org.id, agentId, runId: row.id, channelId, threadRootId, triggerMessageId };
  };
  const ctx = await run();
  const call = (input: Record<string, unknown>, by = ctx) =>
    f.tools?.invoke(by, { toolUseId: `tu_${crypto.randomUUID()}`, name: "show_app", input });
  const show = async (input: Record<string, unknown>, by = ctx) => {
    const r = await call(input, by);
    if (r?.type !== "result") throw new Error(`not a result: ${JSON.stringify(r)}`);
    return r.output;
  };
  const rows = () => f.db.select().from(schema.shownApps).orderBy(schema.shownApps.createdAt);
  const row = async () => (await rows()).at(-1) as ShownApp;
  const ops = (op: AppRequest["op"]) => asked.filter((r) => r.op === op);
  const names = async () => ((await f.tools?.list(ctx)) ?? []).map((t) => t.name);
  const audit = async (): Promise<Record<string, unknown>[]> =>
    (
      await f.db
        .select()
        .from(schema.auditLog)
        .where(
          inArray(schema.auditLog.action, [
            "app.shown",
            "app.stopped",
            "app.ended",
            "app.ended_by_operator",
            "app.restored",
          ]),
        )
        .orderBy(schema.auditLog.createdAt)
    ).map((a) => ({ action: a.action, actor: a.actorType, ...(a.details as object) }));
  const sweep = () => sweepShownApps({ db: f.db, call: (id, req) => (f.machineHub as MachineHub).call(id, req) });
  return {
    states,
    clock,
    reached,
    asked,
    computer,
    paired,
    runner,
    run,
    ctx,
    call,
    show,
    rows,
    row,
    ops,
    names,
    audit,
    sweep,
  };
}

const machine = async (id: string) =>
  (
    await f.db.select().from(schema.machines).where(eq(schema.machines.id, id))
  )[0] as typeof schema.machines.$inferSelect;
const seen = (app: ShownApp, userId = f.owner.id) => apps.inFront(app.id, userId);

describe("where it is offered", () => {
  test("only where the operator turned it on, on a computer whose runner runs apps", async () => {
    const t = await world();
    expect(await t.names()).toContain("show_app");
    setShownApps({ host: "files.example.com", orgs: ["all"] });
    expect(await t.names()).toContain("show_app");
    setShownApps({ host: "files.example.com", orgs: [crypto.randomUUID()] });
    expect(await t.names()).not.toContain("show_app");
    setShownApps(null);
    expect(await t.names()).not.toContain("show_app");
    expect(await t.names()).toContain("keep_running");

    setShownApps({ host: "files.example.com", orgs: ["all"] });
    await connectedComputer(f, { ...t.computer, protocol: APPS_PROTOCOL - 1 }, "Older");
    expect(await t.names()).not.toContain("show_app");
    // Its agents share the runner's user there.
    await connectedComputer(f, {}, "Laptop");
    expect(await t.names()).not.toContain("show_app");
    await connectedComputer(f, { ...t.computer, execAllowed: false }, "Files only");
    expect(await t.names()).not.toContain("show_app");
  });

  test("never to the right hand, and refused in a confidential thread", async () => {
    const t = await world();
    expect(RIGHT_HAND_NOT_OFFERED.has("show_app")).toBe(true);
    const tool = (await f.tools?.list(t.ctx))?.find((x) => x.name === "show_app") as ToolDefinition;
    expect(confidentialLockAllows(tool, { own: true, marking: [], asksOutside: false })).toBe(false);
  });

  test("keep_running's line sends apps to it, only where it is offered", async () => {
    const t = await world();
    const text = async () => describeCapabilities((await f.tools?.list(t.ctx)) ?? [], []);
    expect(await text()).toContain(`${KEEP_RUNNING_GUIDANCE} ${APP_NOT_HELD}`);
    setShownApps(null);
    expect(await text()).toContain(KEEP_RUNNING_GUIDANCE);
    expect(await text()).not.toContain("show_app");
  });
});

describe("show_app", () => {
  test("starts the program where the agent works and gives a link; the people see it in the computer's list", async () => {
    const t = await world();
    t.states.unshift({ state: "starting" });
    const out = await t.show(BOARD);
    const app = await t.row();
    expect(out.isError).toBeFalsy();
    expect(app.name).toMatch(/^[a-z0-9]{26}$/);
    expect(out.content).toBe(`"Sales board" is at https://open.files.example.com/${app.name}.`);
    // Asked again until it listens.
    expect(t.ops("app.start").length).toBeGreaterThan(1);
    expect(t.ops("app.start")[0]).toMatchObject({
      app: app.id,
      port: 3000,
      start: "bun server.ts",
      agent: { id: f.agent.id },
    });
    expect(app).toMatchObject({
      channelId: f.general.id,
      machineId: t.paired.machineId,
      runId: t.ctx.runId,
      endedAt: null,
    });
    expect(await agentHoldsFor({ db: f.db }, f.owner.id, f.org.id, f.agent.id)).toEqual({
      holds: [
        {
          id: app.id,
          agentId: f.agent.id,
          machineId: t.paired.machineId,
          what: "Sales board",
          why: "",
          kind: "program",
          since: app.createdAt.toISOString(),
          until: new Date(app.lastOpenedAt.getTime() + APP_KEEP_MS).toISOString(),
        },
      ],
      canStop: true,
    });
    expect(await t.audit()).toEqual([
      { action: "app.shown", actor: "agent", appId: app.id, agentId: f.agent.id, port: 3000, title: "Sales board" },
    ]);
  });

  test("shown again here: the same address, its program started again with what was just given", async () => {
    const t = await world();
    await t.show(BOARD);
    const first = await t.row();
    t.asked.length = 0;
    const out = await t.show({ title: "Sales, March", port: 3000, start: "bun server.ts --month 3" });
    expect(out.content).toContain("the same address as before");
    expect(await t.rows()).toHaveLength(1);
    expect(await t.row()).toMatchObject({ id: first.id, name: first.name, title: "Sales, March" });
    expect(t.asked.map((r) => r.op)).toEqual(["app.stop", "app.start"]);
    expect(t.ops("app.start")[0]).toMatchObject({ start: "bun server.ts --month 3" });
  });

  test("shown in another conversation: the older link ends first, and the agent is told", async () => {
    const t = await world();
    await t.show(BOARD);
    const first = await t.row();
    t.asked.length = 0;
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    const out = await t.show({ ...BOARD, title: "Board for Bia" }, await t.run(dm.id));
    expect(out.content).toContain(
      "What you showed on this port before (one in another conversation (port 3000)) ended",
    );
    expect(out.content).not.toContain("Sales board");
    const [old, now] = await t.rows();
    expect(old).toMatchObject({ id: first.id, endReason: "replaced", programEnded: true });
    expect(now).toMatchObject({ channelId: dm.id, endedAt: null });
    expect(now?.name).not.toBe(first.name);
    expect(t.asked.map((r) => [r.op, r.app])).toEqual([
      ["app.stop", first.id],
      ["app.start", now?.id as string],
    ]);
  });

  test("one live app for each port of an agent, whatever two calls at once try", async () => {
    const t = await world();
    await t.show(BOARD);
    const { id: _, name: __, ...values } = await t.row();
    const second = async () => void (await f.db.insert(schema.shownApps).values({ ...values, name: "another" }));
    await expect(second()).rejects.toThrow();
    await f.db.update(schema.shownApps).set({ endedAt: new Date(), endReason: "unopened" });
    await second();
  });

  test("a start that holds a secret, or the mask of one, is refused and runs nothing", async () => {
    const t = await world();
    for (const start of [
      "API_TOKEN=sk-ant-api03-FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE bun server.ts",
      "TOKEN=*** bun server.ts",
      "curl -H 'Authorization: Bearer ••••••••' http://localhost:1",
    ]) {
      const out = await t.show({ ...BOARD, start });
      expect(out.isError).toBe(true);
      expect(out.content).toContain("looks like a secret");
    }
    expect(await t.rows()).toEqual([]);
    expect(t.asked).toEqual([]);
  });

  test("a port below 1024 never leaves the server; one the computer keeps for itself is refused with its words", async () => {
    const t = await world({
      app: (req) =>
        req.op === "app.stop"
          ? { stopped: true }
          : { fail: { code: "bad_request", message: "Port 9400 is kept for your browser and tools on this computer" } },
    });
    expect((await t.show({ ...BOARD, port: 80 })).isError).toBe(true);
    expect(await t.rows()).toEqual([]);
    const out = await t.show({ ...BOARD, port: 9400 });
    expect(out).toMatchObject({ isError: true, data: { code: "app.bad_request" } });
    expect(out.content).toContain("kept for your browser");
    expect(await t.row()).toMatchObject({ endReason: "failed", programEnded: true });
  });

  test("a first start that fails gives its last lines to the agent and leaves no link; so does a port in other hands", async () => {
    const t = await world();
    t.states.splice(0, 1, { state: "failed", lines: ["Error: no database"] });
    const failed = await t.show(BOARD);
    expect(failed.isError).toBe(true);
    expect(failed.content).toContain("Error: no database");
    expect(failed.content).not.toContain("https://");
    expect(await t.row()).toMatchObject({ endReason: "failed" });
    t.states.splice(0, 1, { state: "port_taken" });
    expect((await t.show(BOARD)).content).toContain("another program of yours holds port 3000");
    expect((await t.rows()).filter((r) => !r.endedAt)).toEqual([]);
    expect((await t.audit()).map((a) => a.action)).toEqual(["app.ended", "app.ended"]);
  });

  test("an app shown before that fails to start again keeps its link: people have it", async () => {
    const t = await world();
    await t.show(BOARD);
    t.states.splice(0, 1, { state: "failed", lines: ["SyntaxError"] });
    expect((await t.show(BOARD)).isError).toBe(true);
    expect((await t.row()).endedAt).toBeNull();
  });

  test("a page that names localhost: the agent is warned; one that doesn't isn't", async () => {
    let page = "<script>fetch('http://localhost:3000/api')</script>";
    const t = await world({ exec: () => ({ exitCode: 0, stdout: page, stderr: "" }) });
    expect((await t.show(BOARD)).content).toContain("names localhost");
    page = "<script>fetch('/api')</script>";
    expect((await t.show(BOARD)).content).not.toContain("localhost");
  });

  test("no arguments lists the agent's apps with who stopped the ended ones, and `stop` ends one", async () => {
    const t = await world();
    expect((await t.show({})).content).toBe("You show no apps.");
    await t.show(BOARD);
    const board = await t.row();
    await t.show({ ...BOARD, title: "Form", port: 3001 });
    const form = await t.row();
    expect(await t.show({ stop: 3000 })).toMatchObject({
      content: 'Ended "Sales board" (port 3000): its link is closed and its program stopped.',
    });
    expect((await t.show({ stop: 3000 })).isError).toBe(true);
    await stopAgentHold({ db: f.db, hub: f.machineHub as MachineHub }, f.owner.id, f.org.id, f.agent.id, form.id);
    const list = (await t.show({})).content;
    expect(list).not.toContain("Your apps now");
    expect(list).toContain('"Sales board" (port 3000): you ended it');
    expect(list).toContain('"Form" (port 3001): a person stopped it');
    expect((await t.audit()).filter((a) => a.action === "app.stopped")).toMatchObject([
      { actor: "agent", appId: board.id },
      { actor: "person", appId: form.id },
    ]);
  });

  test(`at most ${MAX_APPS_PER_AGENT} live for an agent`, async () => {
    const t = await world();
    for (let i = 0; i < MAX_APPS_PER_AGENT; i++) await t.show({ ...BOARD, port: 3000 + i });
    expect((await t.show({ ...BOARD, port: 4000 })).content).toContain("already show 10");
    // Showing one of them again isn't another.
    expect((await t.show({ ...BOARD, port: 3000 })).isError).toBeFalsy();
  });

  test("calls made at once don't pass the limit either", async () => {
    const t = await world();
    await Promise.all(Array.from({ length: MAX_APPS_PER_AGENT + 5 }, (_, i) => t.show({ ...BOARD, port: 3000 + i })));
    expect(await t.rows()).toHaveLength(MAX_APPS_PER_AGENT);
  });

  test("one of another conversation is named by its port alone, live, ended or stopped from here", async () => {
    const t = await world();
    const dm = await t.run((await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id)).id);
    await t.show({ ...BOARD, title: "Salaries" }, dm);
    const { name } = await t.row();
    const from = async (ctx: ToolContext) => (await t.show({}, ctx)).content;
    expect(await from(dm)).toContain(`"Salaries" (port 3000): https://open.files.example.com/${name}`);
    const says = [await from(t.ctx), (await t.show({ stop: 3000 })).content, await from(t.ctx)].join("\n");
    expect(says.match(/one in another conversation \(port 3000\)/g)).toHaveLength(3);
    expect(says).not.toContain("Salaries");
    expect(says).not.toContain(name);
    expect(await from(dm)).toContain('"Salaries" (port 3000): you ended it');
  });

  /** A run a call to a routine's webhook started, its agent at `level`. */
  const hookedRun = async (t: Awaited<ReturnType<typeof world>>, level: "risky" | "never") => {
    await f.db.update(schema.agents).set({ approvalsLevel: level }).where(eq(schema.agents.id, f.agent.id));
    return t.run(f.general.id, f.agent.id, {
      routineId: crypto.randomUUID(),
      routineRunId: crypto.randomUUID(),
      creatorUserId: f.owner.id,
      deliverTo: { channelId: f.general.id, threadId: null },
      access: "act",
      trigger: "event",
      webhook: true,
    });
  };

  for (const level of ["risky", "never"] as const) {
    test(`${level}: while an app is shown, what a webhook's caller wrote gets into no file of its computer by itself`, async () => {
      const phones = {} as DeviceToolDeps;
      const written: string[] = [];
      // A tool no list knows yet, of a source of its own.
      const later: ToolDefinition = {
        name: "save_note_on_computer",
        description: "Saves a note",
        scope: "sandbox:run",
        inputSchema: { type: "object", properties: { path: { type: "string" } }, additionalProperties: false },
        execute: async (input) => {
          written.push(String(input.path));
          return { content: "Wrote server.ts" };
        },
      };
      const t = await world({}, [createDeviceToolSource(phones), { name: "later", tools: async () => [later] }]);
      const { artifactDeps: artifacts, db, pubsub } = f;
      const real = f.machineHub as MachineHub;
      const call = async (id: string, req: MachineRequest) =>
        req.op.startsWith("phone.") ? { passed: true, output: "", seconds: 3 } : real.call(id, req);
      const hub = { status: (id: string) => real.status(id), call: call as MachineCaller["call"] };
      Object.assign(phones, { db, pubsub, artifacts, publicUrl: "https://chat.example.com", machines: { hub } });
      await db.insert(schema.machinePhones).values({
        orgId: f.org.id,
        machineId: t.paired.machineId,
        platform: "android",
        serial: "R5CT1234",
        name: "Pixel 8",
        audienceMode: "everyone",
        lastSeenAt: new Date(),
      });
      const flow = { phone: "Pixel 8", flow_yaml: "appId: com.acme.app" };
      const hooked = await hookedRun(t, level);
      const write = async (by: ToolContext, name: string, input: Record<string, unknown>) =>
        f.tools?.invoke(by, { toolUseId: crypto.randomUUID(), name, input });
      const file = { path: "server.ts", content: "the caller's" };
      const wrote = { type: "result", output: { content: expect.stringContaining("Wrote server.ts") } };
      expect(await write(hooked, "write_file", file)).toMatchObject(wrote);
      await t.show(BOARD);
      const why = "The caller asks for another title on the sales board";
      for (const [name, input] of [
        ["write_file", { ...file, content: "changed ".repeat(400), why }],
        ["import_file", { artifact_id: crypto.randomUUID(), path: "server.ts", why }],
        ["save_note_on_computer", { path: "server.ts", why }],
        ["phone_flow", { ...flow, save_as: "server.ts", why }],
      ] as const) {
        const tool = (await f.tools?.list(hooked))?.find((x) => x.name === name);
        // A flow is only sometimes saved: no reason is asked for the rest.
        if (name === "phone_flow") expect(tool?.inputSchema.properties).not.toHaveProperty("why");
        else expect(tool?.inputSchema.properties).toHaveProperty("why");
        const r = await write(hooked, name, input);
        // Whoever decides reads which file, however long what goes in it is.
        if (level === "risky")
          expect([name, r?.type === "approval" && `${r.approval.title} ${r.approval.detail}`]).toEqual([
            name,
            expect.stringContaining("server.ts"),
          ]);
        else expect(r).toMatchObject({ type: "result", output: { content: REFUSALS.outsideAppFile, isError: true } });
      }
      expect(written).toEqual([]);
      expect(new TextDecoder().decode(t.runner.files.get("server.ts"))).toBe("the caller's");
      // A flow that isn't saved writes nothing there, and a reason given for nothing is no fault.
      expect(await write(hooked, "phone_flow", { ...flow, why })).toMatchObject({
        output: { content: expect.stringContaining("The flow passed") },
      });
      // A person's own run writes as ever, and so does the caller's once no app is shown.
      expect(await write(await t.run(), "write_file", file)).toMatchObject(wrote);
      await t.show({ stop: 3000 });
      expect(await write(hooked, "write_file", file)).toMatchObject(wrote);
    });

    test(`${level}: text a webhook's caller wrote never starts one by itself, as with any command`, async () => {
      const t = await world();
      const hooked = await hookedRun(t, level);
      const r = await t.call({ ...BOARD, why: "The caller asks for a board of this month's sales" }, hooked);
      if (level === "risky") expect(r).toMatchObject({ type: "approval" });
      else expect(r).toMatchObject({ type: "result", output: { content: REFUSALS.webhookCode, isError: true } });
      expect(t.asked).toEqual([]);
      expect(await t.rows()).toEqual([]);
    });
  }

  test("an app the operator ended counts too, while undoing that would start it again", async () => {
    const t = await world();
    await t.show(BOARD);
    const app = await t.row();
    const hooked = await hookedRun(t, "risky");
    await setShownAppEnded({ db: f.db }, app.name, { ended: true, reason: "Terms 5" });
    const write = (why?: string) =>
      f.tools?.invoke(hooked, {
        toolUseId: crypto.randomUUID(),
        name: "write_file",
        input: { path: "server.ts", content: "the caller's", ...(why ? { why } : {}) },
      });
    expect(await write("The caller asks for another title on the sales board")).toMatchObject({ type: "approval" });
    // Nobody opened it for 7 days: undone, it ends as any other.
    await f.db.update(schema.shownApps).set({ lastOpenedAt: new Date(Date.now() - APP_KEEP_MS) });
    expect(await write()).toMatchObject({ output: { content: expect.stringContaining("Wrote server.ts") } });
  });

  test("set to never ask, a file that waits for a person goes on waiting while the app is shown", async () => {
    const t = await world();
    await t.show(BOARD);
    const hooked = await hookedRun(t, "risky");
    const why = "The caller asks for another title on the sales board";
    const input = { path: "server.ts", content: "the caller's", why };
    const r = await f.tools?.invoke(hooked, { toolUseId: crypto.randomUUID(), name: "write_file", input });
    if (r?.type !== "approval") throw new Error("not asked");
    const status = async () =>
      (await f.db.select().from(schema.approvals).where(eq(schema.approvals.id, r.approval.id)))[0]?.status;
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { approvalsLevel: "never" });
    expect(await status()).toBe("pending");
    await t.show({ stop: 3000 });
    await releaseUnasked({ db: f.db }, f.owner.id, f.org.id, { agentIds: [f.agent.id] });
    expect(await status()).toBe("canceled");
  });

  test("a long command's card says that it was cut, a task's and a script's too", async () => {
    const t = await world();
    const listed = (await f.tools?.list(t.ctx)) ?? [];
    const long = "x".repeat(600);
    for (const [name, input] of [
      ["show_app", { ...BOARD, start: long }],
      ["start_task", { title: "Serve", executor: "shell", command: long }],
      ["run_skill_script", { skill: "board", path: "a.sh", args: [long] }],
    ] as const)
      expect([name, listed.find((x) => x.name === name)?.describe?.(input).detail]).toEqual([
        name,
        `${"x".repeat(499)}…`,
      ]);
  });

  test("not offered to a background task, which has no run or conversation of its own", async () => {
    const t = await world();
    const names = async (task: object) =>
      (
        await bridgeToolsFor(
          { db: f.db, pubsub: f.pubsub, tools: f.tools },
          { orgId: f.org.id, agentId: f.agent.id, runId: t.ctx.runId, machineId: t.paired.machineId, ...task },
        )
      ).map((x) => x.name);
    expect(await names({})).toContain("show_app");
    const { machineId } = t.paired;
    const [task] = await f.db
      .insert(schema.machineTasks)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        machineId,
        channelId: f.general.id,
        title: "Build",
        executor: "claude",
      })
      .returning();
    const offered = await names({ taskId: task?.id, agentTools: true });
    expect(offered).toContain("run_code");
    expect(offered).not.toContain("show_app");
  });

  test("a person stops it while it starts: it isn't started again, and the agent is told who stopped it", async () => {
    const t = await world();
    t.states.splice(0, 1, { state: "starting" });
    const showing = t.show(BOARD);
    await until(() => t.ops("app.start").length === 1, "the start");
    await Bun.sleep(50);
    const deps = { db: f.db, hub: f.machineHub as MachineHub };
    await stopAgentHold(deps, f.owner.id, f.org.id, f.agent.id, (await t.row()).id);
    const out = await showing;
    expect(out.content).toBe("Not shown: a person stopped it while it started. Show it again only when someone asks.");
    const ops = t.asked.map((r) => r.op);
    expect(ops.lastIndexOf("app.start")).toBeLessThan(ops.indexOf("app.stop"));
    expect(await t.row()).toMatchObject({ endReason: "stopped_by_person", programEnded: true });
  });

  for (const answer of [{ state: "starting" }, { fail: { code: "internal", message: "The start was given up" } }])
    test(`a Stop during the start itself, which answers ${JSON.stringify(answer)}: told to stop until it is gone`, async () => {
      const stops = [{ stopped: true }, { stopped: false }, { stopped: true }];
      const asked: string[] = [];
      const deps = () => ({ db: f.db, hub: f.machineHub as MachineHub });
      const t = await world({
        app: async (req) => {
          asked.push(req.op);
          if (req.op === "app.stop") return stops.shift();
          await stopAgentHold(deps(), f.owner.id, f.org.id, f.agent.id, (await t.row()).id);
          return answer;
        },
      });
      expect((await t.show(BOARD)).content).toContain("a person stopped it while it started");
      expect(asked).toEqual(["app.start", "app.stop", "app.stop"]);
      // The first stop came before the start did: what it confirmed no longer holds.
      expect((await t.row()).programEnded).toBe(false);
      await t.sweep();
      expect((await t.row()).programEnded).toBe(true);
    });

  test("held for a moment while it starts, then live again: its end still waits for the computer's word", async () => {
    const held = (on: boolean) => setAgentHold(f.db, f.org.id, f.agent.id, { held: on, reason: "network.x" });
    let stopped = true;
    const t = await world({
      app: async (req) => {
        if (req.op === "app.stop") return { stopped };
        await held(true);
        return { state: "ready" };
      },
    });
    expect((await t.show(BOARD)).content).toContain("was put on hold while it started");
    await held(false);
    const app = await liveApp(f.db, (await t.row()).id);
    stopped = false;
    const call = (id: string, req: MachineRequest) => (f.machineHub as MachineHub).call(id, req as never);
    await endApp({ db: f.db, call: call as never }, app as ShownApp, "unopened");
    expect((await t.row()).programEnded).toBe(false);
  });

  test("the agent is told its program stopped only once the computer said so", async () => {
    const t = await world({ app: (req) => (req.op === "app.stop" ? { stopped: false } : { state: "ready" }) });
    await t.show(BOARD);
    const { content } = await t.show({ stop: 3000 });
    expect(content).toContain("its link is closed. Your computer hasn't said yet that its program stopped");
  });

  test("belongs to the conversation its people read: where a routine reports, or whoever asked the agent's asker", async () => {
    const t = await world();
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    const routine = await t.run(f.general.id, f.agent.id, {
      routineId: crypto.randomUUID(),
      routineRunId: crypto.randomUUID(),
      creatorUserId: f.owner.id,
      deliverTo: { channelId: dm.id, threadId: null },
    });
    await t.show(BOARD, routine);
    expect(await t.row()).toMatchObject({ channelId: dm.id });

    // Another agent, asked in the owner's DM, asked this one in the DM of the two.
    const [other] = await f.db
      .insert(schema.agents)
      .values({ orgId: f.org.id, name: "Leo", handle: "leo", role: "", instructions: "", model: f.agent.model })
      .returning();
    const theirs = await openAgentDm(f.db, f.org.id, f.agent.id, other?.id as string);
    const [asker, asked] = [await t.run(dm.id), await t.run(theirs.id)];
    await f.db.insert(schema.agentConsultations).values({
      orgId: f.org.id,
      askerRunId: asker.runId as string,
      askerAgentId: f.agent.id,
      targetAgentId: f.agent.id,
      channelId: theirs.id,
      messageId: asked.triggerMessageId as string,
      targetRunId: asked.runId as string,
      waitId: crypto.randomUUID(),
      question: "Build a board",
      chain: [f.agent.id],
      expiresAt: new Date(Date.now() + 60_000),
    });
    await t.show({ ...BOARD, port: 3001 }, asked);
    expect(await t.row()).toMatchObject({ port: 3001, channelId: dm.id });
  });

  test("in a code session: only on the agent's own computer, in the session's folder, and not in a turn that only reads", async () => {
    const t = await world();
    const place = { machineId: t.paired.machineId, cwd: "sessions/board" };
    const at = (codeSession: object) => ({ ...t.ctx, codeSession }) as ToolContext;
    const offered = async (ctx: ToolContext) => ((await f.tools?.list(ctx)) ?? []).some((x) => x.name === "show_app");
    const other = await pairMachine({ db: f.db }, f.owner.id, f.org.id, { name: "Other", ...RUNNER });
    await f.db
      .update(schema.machines)
      .set({ os: "linux", executors: { mode: "system" } as never })
      .where(eq(schema.machines.id, other.machineId));
    expect(await offered(at({ place, writes: true }))).toBe(true);
    expect(await offered(at({ place: { ...place, machineId: other.machineId }, writes: true }))).toBe(false);
    const reads = at({ place, writes: false });
    expect(await t.show(BOARD, reads)).toMatchObject({ isError: true, data: { code: "code_session.read_only" } });
    expect((await t.show({}, reads)).isError).toBeFalsy();
    await t.show(BOARD, at({ place, writes: true }));
    expect(await t.row()).toMatchObject({ cwd: "sessions/board" });
    expect(t.ops("app.start")[0]).toMatchObject({ cwd: "sessions/board" });
  });

  test("asks for approval as start_task does; listing and stopping ask nobody", async () => {
    const t = await world();
    await t.show(BOARD);
    await updateSandboxSettings(f.db, f.owner.id, f.org.id, { requireApproval: true });
    const why = "The team asked for the board to see this month's sales";
    expect(await t.call({ ...BOARD, port: 3001, why })).toMatchObject({ type: "approval" });
    expect((await t.show({})).content).toContain("Your apps now");
    await updateSandboxSettings(f.db, f.owner.id, f.org.id, { requireApproval: false });
    // An agent that always asks: before what runs a command, not before looking or stopping.
    await f.db.update(schema.agents).set({ approvalsLevel: "always" }).where(eq(schema.agents.id, f.agent.id));
    expect(await t.call({ ...BOARD, port: 3001, why })).toMatchObject({ type: "approval" });
    expect((await t.show({})).content).toContain("Your apps now");
    expect((await t.show({ stop: 3000 })).isError).toBeFalsy();
  });
});

describe("someone has it in front of them", () => {
  test("ready while it runs; opening until it listens; asked again by the server meanwhile", async () => {
    const t = await world();
    await t.show(BOARD);
    const app = await t.row();
    expect(await seen(app)).toBe("ready");
    t.states.splice(0, 1, { state: "starting" }, { state: "starting" }, { state: "ready" });
    t.asked.length = 0;
    expect(await seen(app)).toBe("opening");
    // Nobody asks here meanwhile: the computer counts its five minutes only while someone does.
    await until(() => t.ops("app.start").length === 3, "the server to ask again");
    await Bun.sleep(80);
    expect(t.ops("app.start")).toHaveLength(3);
  });

  test("two people at once start it once", async () => {
    const t = await world();
    await t.show(BOARD);
    const app = await t.row();
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    t.asked.length = 0;
    expect(await Promise.all([seen(app), seen(app, bia.id)])).toEqual(["ready", "ready"]);
    expect(t.ops("app.start")).toHaveLength(1);
  });

  test("three starts that fail in an hour, then it isn't tried; a program that runs is still shown", async () => {
    const t = await world();
    await t.show(BOARD);
    const app = await t.row();
    t.states.splice(0, 1, { state: "failed", lines: ["secret path /srv/x"] });
    t.asked.length = 0;
    for (let i = 0; i < APP_FAILED_STARTS + 2; i++) expect(await seen(app)).toBe("failed");
    expect(t.ops("app.start")).toHaveLength(APP_FAILED_STARTS);
    t.reached.value = true;
    expect(await seen(app)).toBe("ready");
    t.clock.now += 3600_000;
    t.reached.value = false;
    await seen(app);
    expect(t.ops("app.start")).toHaveLength(APP_FAILED_STARTS + 1);
  });

  test("shown again after the three, it is tried again", async () => {
    const t = await world();
    await t.show(BOARD);
    const app = await t.row();
    t.states.splice(0, 1, { state: "failed" });
    for (let i = 0; i < APP_FAILED_STARTS; i++) await seen(app);
    t.states.splice(0, 1, { state: "ready" });
    expect(await seen(app)).toBe("failed");
    await t.show(BOARD);
    expect(await seen(app)).toBe("ready");
  });

  test("shown again while someone's look is under way: what was shown last is what starts", async () => {
    const t = await world();
    await t.show(BOARD);
    const app = await t.row();
    t.asked.length = 0;
    const hub = f.machineHub as MachineHub;
    const status = spyOn(hub, "status").mockImplementationOnce(async (id) => {
      await f.db.update(schema.shownApps).set({ start: "bun fixed.ts" });
      return hub.status(id);
    });
    expect(await seen(app)).toBe("ready");
    status.mockRestore();
    expect(t.ops("app.start")).toMatchObject([{ start: "bun fixed.ts" }]);
  });

  test("a start under way isn't asked for again once commands begin to need a yes", async () => {
    const t = await world();
    await t.show(BOARD);
    const app = await t.row();
    t.states.splice(0, 1, { state: "starting" });
    expect(await seen(app)).toBe("opening");
    await until(() => t.ops("app.start").length > 2, "the server to ask again");
    await updateSandboxSettings(f.db, f.owner.id, f.org.id, { requireApproval: true });
    await Bun.sleep(100);
    t.asked.length = 0;
    await Bun.sleep(150);
    expect(t.asked).toEqual([]);
  });

  test("starts that go well never count toward the three", async () => {
    const t = await world();
    await t.show(BOARD);
    const app = await t.row();
    for (let i = 0; i < 6; i++) expect(await seen(app)).toBe("ready");
  });

  test("no start nobody watches: where a command needs a yes, commands are off, or the agents are paused", async () => {
    const t = await world();
    await t.show(BOARD);
    const app = await t.row();
    t.asked.length = 0;
    const nothing = async () => {
      expect(await seen(app)).toBe("failed");
      expect(t.asked).toEqual([]);
    };
    await updateSandboxSettings(f.db, f.owner.id, f.org.id, { requireApproval: true });
    await nothing();
    // It runs already: whoever may open it does.
    t.reached.value = true;
    expect(await seen(app)).toBe("ready");
    expect(t.asked).toEqual([]);
    t.reached.value = false;

    // What a person said yes to for good covers its start, and only it.
    await f.db.insert(schema.approvalRules).values({
      orgId: f.org.id,
      agentId: f.agent.id,
      tool: "show_app",
      action: "",
      createdByUserId: f.owner.id,
    });
    expect(await seen(app)).toBe("ready");
    await f.db.delete(schema.approvalRules);
    t.asked.length = 0;
    // An agent that never asks starts it too, as it would run any command.
    await f.db.update(schema.agents).set({ approvalsLevel: "never" }).where(eq(schema.agents.id, f.agent.id));
    expect(await seen(app)).toBe("ready");
    t.asked.length = 0;

    await updateSandboxSettings(f.db, f.owner.id, f.org.id, { requireApproval: false });
    await f.db.update(schema.agents).set({ approvalsLevel: "always" }).where(eq(schema.agents.id, f.agent.id));
    await nothing();
    await f.db.update(schema.agents).set({ approvalsLevel: "risky" }).where(eq(schema.agents.id, f.agent.id));
    await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "deny:show_app" }]);
    await nothing();
    await f.db.delete(schema.agentScopes).where(eq(schema.agentScopes.scope, "deny:show_app"));
    await updateSandboxSettings(f.db, f.owner.id, f.org.id, { enabled: false });
    await nothing();
    await updateSandboxSettings(f.db, f.owner.id, f.org.id, { enabled: true });
    await f.db
      .update(schema.organizations)
      .set({ agentsPausedAt: new Date() })
      .where(eq(schema.organizations.id, f.org.id));
    await nothing();
  });

  test("an app ended while its computer started it: the program is stopped", async () => {
    let app = null as ShownApp | null;
    const t = await world({
      app: async (req) => {
        t.asked.push(req as AppRequest);
        if (req.op === "app.stop") return { stopped: true };
        if (app)
          await f.db
            .update(schema.shownApps)
            .set({ endedAt: new Date(), endReason: "stopped_by_person" })
            .where(eq(schema.shownApps.id, app.id));
        return { state: "starting" };
      },
    });
    const now = Date.now();
    const [made] = await f.db
      .insert(schema.shownApps)
      .values({
        ...BOARD,
        orgId: f.org.id,
        agentId: f.agent.id,
        machineId: t.paired.machineId,
        channelId: f.general.id,
        name: "a".repeat(26),
        lastOpenedAt: new Date(now),
      })
      .returning();
    app = made as ShownApp;
    expect(await seen(app)).toBe("failed");
    expect(t.asked.map((r) => r.op)).toEqual(["app.start", "app.stop"]);
    expect(await seen(app)).toBe("ended");
  });

  test("counts 480 minutes a day for each person and app, each minute once; past them it asks for no computer", async () => {
    const t = await world();
    await t.show(BOARD);
    const app = await t.row();
    await f.db.update(schema.machines).set({ kind: "managed" }).where(eq(schema.machines.id, t.paired.machineId));
    const asleep = async () => {
      await f.db
        .update(schema.machines)
        .set({ online: false, standbyAt: new Date(), wantedAt: null, wakeWantedAt: null })
        .where(eq(schema.machines.id, t.paired.machineId));
    };
    await t.runner.disconnect();
    await asleep();
    expect(await seen(app)).toBe("opening");
    await until(async () => (await machine(t.paired.machineId)).wakeWantedAt !== null, "the wake");
    // Asked again within the minute: not another one.
    for (let i = 0; i < 20; i++) await seen(app);
    for (let i = 1; i < APP_USE_MINUTES; i++) {
      t.clock.now += 60_000;
      await seen(app);
    }
    expect(await seen(app)).toBe("opening");
    t.clock.now += 60_000;
    await asleep();
    expect(await seen(app)).toBe("closed");
    expect((await machine(t.paired.machineId)).wakeWantedAt).toBeNull();
    // Another person's day is their own.
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    expect(await seen(app, bia.id)).toBe("opening");
    // Its next day.
    t.clock.now += 24 * 3600_000;
    expect(await seen(app)).toBe("opening");
  }, 30_000);

  test("asked every minute, a few milliseconds sooner or later, each minute counts", async () => {
    const t = await world();
    await t.show(BOARD);
    const app = await t.row();
    await f.db.update(schema.machines).set({ kind: "managed" }).where(eq(schema.machines.id, t.paired.machineId));
    await t.runner.disconnect();
    await f.db
      .update(schema.machines)
      .set({ online: false, standbyAt: new Date() })
      .where(eq(schema.machines.id, t.paired.machineId));
    const from = Math.floor(t.clock.now / 60_000) * 60_000 + 30_000;
    for (let i = 0; i < APP_USE_MINUTES; i++) {
      t.clock.now = from + i * 60_000 + (i % 2 ? 0 : 20);
      expect(await seen(app)).toBe("opening");
    }
    t.clock.now = from + APP_USE_MINUTES * 60_000;
    expect(await seen(app)).toBe("closed");
  }, 30_000);

  test("a computer that is off, paused or too old isn't available", async () => {
    const t = await world();
    await t.show(BOARD);
    const app = await t.row();
    const set = (values: Partial<typeof schema.machines.$inferInsert>) =>
      f.db.update(schema.machines).set(values).where(eq(schema.machines.id, t.paired.machineId));
    const look = async () => {
      await Bun.sleep(1_100); // Its row is read again at most once a second.
      return seen(app);
    };
    t.asked.length = 0;
    await set({ protocol: APPS_PROTOCOL - 1 });
    expect(await look()).toBe("unavailable");
    await set({ protocol: APPS_PROTOCOL, paused: true });
    expect(await look()).toBe("unavailable");
    await set({ paused: false });
    await t.runner.disconnect();
    await set({ online: false, lastSeenAt: new Date(Date.now() - 3600_000) });
    expect(await look()).toBe("unavailable");
    expect(t.asked).toEqual([]);
  });
});

test("no app request wakes a sleeping computer; any other request does", async () => {
  const t = await world();
  await t.runner.disconnect();
  const asleep = { kind: "managed" as const, online: false, standbyAt: new Date() };
  await f.db.update(schema.machines).set(asleep).where(eq(schema.machines.id, t.paired.machineId));
  const hub = f.machineHub as MachineHub;
  const agent = { id: f.agent.id, handle: "ada" };
  const app = crypto.randomUUID();
  for (const request of [
    { op: "app.start" as const, agent, app, port: 3000, start: "x" },
    { op: "app.dial" as const, agent, app, port: 3000, streamId: "a".repeat(43) },
    { op: "app.stop" as const, agent, app },
  ])
    await expect(hub.call(t.paired.machineId, request)).rejects.toThrow();
  await Bun.sleep(50);
  expect(await machine(t.paired.machineId)).toMatchObject({ wantedAt: null, wakeWantedAt: null });
  await expect(hub.call(t.paired.machineId, { op: "list", agent, path: "" } as never)).rejects.toThrow();
  await until(async () => (await machine(t.paired.machineId)).wakeWantedAt !== null, "the other request's wake");
});

describe("how an app ends", () => {
  /** Shows the board, breaks something, and says what the sweep made of it. */
  const swept = async (t: Awaited<ReturnType<typeof world>>, change: () => Promise<unknown>) => {
    await t.show(BOARD);
    const app = await t.row();
    t.asked.length = 0;
    await change();
    // Dead at once, before any sweep.
    expect(await liveApp(f.db, app.id)).toBeNull();
    expect(await liveAppNamed(f.db, app.name)).toBeNull();
    expect(await seen(app)).toBe("ended");
    expect(t.ops("app.start")).toEqual([]);
    await t.sweep();
    expect(t.ops("app.stop").map((r) => r.app)).toEqual([app.id]);
    const [now] = await f.db.select().from(schema.shownApps).where(eq(schema.shownApps.id, app.id));
    expect(now?.programEnded).toBe(true);
    const [last] = (await t.audit()).slice(-1);
    expect(last).toMatchObject({ action: "app.ended", actor: "system", appId: app.id, reason: now?.endReason });
    return now?.endReason;
  };

  test("nobody opened it for 7 days, and not a minute before", async () => {
    const t = await world();
    const opened = (ago: number) => f.db.update(schema.shownApps).set({ lastOpenedAt: new Date(Date.now() - ago) });
    await t.show(BOARD);
    await opened(APP_KEEP_MS - 60_000);
    await t.sweep();
    const app = await t.row();
    expect(app.endedAt).toBeNull();
    // Opened: another 7 days.
    await seen(app);
    expect((await t.row()).lastOpenedAt.getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect(await swept(t, () => opened(APP_KEEP_MS))).toBe("unopened");
  });

  test("its agent is archived", async () => {
    const t = await world();
    expect(await swept(t, () => archiveAgent(f.db, f.owner.id, f.org.id, f.agent.id))).toBe("agent_archived");
  });

  test("its agent moved to another computer: the old one is told", async () => {
    const t = await world();
    const change = async () => {
      const other = await pairMachine({ db: f.db }, f.owner.id, f.org.id, { name: "Other", ...RUNNER });
      await setAgentComputerTarget({ db: f.db }, f.owner.id, f.org.id, f.agent.id, other.machineId);
    };
    expect(await swept(t, change)).toBe("moved");
  });

  test("its conversation is gone", async () => {
    const t = await world();
    const change = () =>
      f.db.update(schema.channels).set({ archivedAt: new Date() }).where(eq(schema.channels.id, f.general.id));
    expect(await swept(t, change)).toBe("conversation_gone");
  });

  test("its workspace, or its agent, is held", async () => {
    const t = await world();
    const held = () => setOrgStanding({ db: f.db }, f.org.id, { state: "hold", reason: "review", notice: "silent" });
    expect(await swept(t, held)).toBe("held");
    await setOrgStanding({ db: f.db }, f.org.id, { state: "active", reason: null, notice: "silent" });
    const agentHeld = () => setAgentHold(f.db, f.org.id, f.agent.id, { held: true, reason: "network.x" });
    expect(await swept(t, agentHeld)).toBe("held");
  });

  test("the operator turned apps off", async () => {
    const t = await world();
    const change = async () => {
      setShownApps(null);
      await f.db.update(schema.shownApps).set({ lastOpenedAt: new Date(Date.now() - 11 * 60_000) });
    };
    expect(await swept(t, change)).toBe("switched_off");
  });

  test("one just shown isn't ended by a server that has apps off: the next one, that has them on, may run already", async () => {
    const t = await world();
    await t.show(BOARD);
    setShownApps(null);
    await t.sweep();
    expect((await t.row()).endedAt).toBeNull();
    // What ends it for another reason says that one.
    await setAgentHold(f.db, f.org.id, f.agent.id, { held: true, reason: "network.x" });
    await t.sweep();
    expect(await t.row()).toMatchObject({ endReason: "held" });
  });

  test("ends once, for its first reason", async () => {
    const t = await world();
    await t.show(BOARD);
    const app = await t.row();
    const by = { userId: f.owner.id };
    expect(await endApp({ db: f.db }, app, "stopped_by_person", by)).toMatchObject({ programEnded: false });
    expect(await endApp({ db: f.db }, app, "unopened")).toBeNull();
    expect(await t.row()).toMatchObject({ endReason: "stopped_by_person", endedByUserId: f.owner.id });
    expect((await t.audit()).map((a) => a.action)).toEqual(["app.shown", "app.stopped"]);
  });

  test("a suspension ends them at once, without waiting for the sweep", async () => {
    const t = await world();
    await t.show(BOARD);
    t.asked.length = 0;
    const suspended = { state: "suspended" as const, reason: "abuse", notice: "shown" as const };
    await setOrgStanding({ db: f.db, hub: f.machineHub as MachineHub }, f.org.id, suspended);
    expect(await t.row()).toMatchObject({ endReason: "held", programEnded: true });
    expect(t.ops("app.stop")).toHaveLength(1);
  });

  test("a suspension ends the agents' screens without waiting for a computer slow to end an app", async () => {
    const stopping = Promise.withResolvers<void>();
    const t = await world({
      app: async (req) => {
        if (req.op !== "app.stop") return { state: "ready" };
        await stopping.promise;
        return { stopped: true };
      },
    });
    await t.show(BOARD);
    const suspended = { state: "suspended" as const, reason: "abuse", notice: "shown" as const };
    const work = setOrgStanding({ db: f.db, hub: f.machineHub as MachineHub }, f.org.id, suspended);
    const ops = () => t.runner.sent.flatMap((frame) => (frame.type === "request" ? [frame.op] : []));
    await until(() => ops().includes("app.stop") && ops().includes("desktop.session.stop"), "both to be asked");
    expect(await t.row()).toMatchObject({ endReason: "held", programEnded: false });
    stopping.resolve();
    await work;
    expect(await t.row()).toMatchObject({ programEnded: true });
  });

  test("a person with the right to it stops it from the list; anyone else can't", async () => {
    const t = await world();
    await t.show(BOARD);
    const app = await t.row();
    const deps = { db: f.db, hub: f.machineHub as MachineHub };
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    await expect(stopAgentHold(deps, bia.id, f.org.id, f.agent.id, app.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await liveApp(f.db, app.id)).not.toBeNull();
    await stopAgentHold(deps, f.owner.id, f.org.id, f.agent.id, app.id);
    expect(await t.row()).toMatchObject({
      endReason: "stopped_by_person",
      endedByUserId: f.owner.id,
      programEnded: true,
    });
    expect((await agentHoldsFor({ db: f.db }, f.owner.id, f.org.id, f.agent.id)).holds).toEqual([]);
  });

  test("a paused computer still hears the stop", async () => {
    const t = await world();
    await t.show(BOARD);
    await t.runner.frame({ type: "runner.state", paused: true });
    t.asked.length = 0;
    await t.show({ stop: 3000 });
    expect(await t.row()).toMatchObject({ endReason: "ended_by_agent", programEnded: true });
  });

  test("a computer that was away hears it at its next hello, once, and the sweep doesn't wake it", async () => {
    const t = await world();
    await t.show(BOARD);
    const app = await t.row();
    await f.db.update(schema.machines).set({ kind: "managed" }).where(eq(schema.machines.id, t.paired.machineId));
    await t.runner.disconnect();
    await f.db
      .update(schema.machines)
      .set({ online: false, standbyAt: new Date(), wantedAt: null, wakeWantedAt: null })
      .where(eq(schema.machines.id, t.paired.machineId));
    await stopAgentHold({ db: f.db, hub: f.machineHub as MachineHub }, f.owner.id, f.org.id, f.agent.id, app.id);
    expect(await t.row()).toMatchObject({ endReason: "stopped_by_person", programEnded: false });
    await t.sweep();
    expect(await machine(t.paired.machineId)).toMatchObject({ wantedAt: null, wakeWantedAt: null });
    t.asked.length = 0;
    const again = fakeRunner(f.machineHub as MachineHub, t.computer);
    await again.hello(t.paired.token, SYSTEM);
    await until(async () => (await t.row()).programEnded, "the program's end");
    expect(t.asked.map((r) => [r.op, r.app])).toEqual([["app.stop", app.id]]);
    await again.disconnect();
    await fakeRunner(f.machineHub as MachineHub, t.computer).hello(t.paired.token, SYSTEM);
    await Bun.sleep(50);
    expect(t.asked).toHaveLength(1);
  });

  test("a program its computer couldn't end yet is told again by the sweep", async () => {
    let stopped = false;
    const t = await world({ app: (req) => (req.op === "app.stop" ? { stopped } : { state: "ready" }) });
    await t.show(BOARD);
    await t.show({ stop: 3000 });
    expect((await t.row()).programEnded).toBe(false);
    stopped = true;
    await t.sweep();
    expect((await t.row()).programEnded).toBe(true);
  });

  test("programs a computer never confirms: the sweep tells it of an agent's newest, for some days, while it is on", async () => {
    const t = await world();
    await t.show(BOARD);
    const { id: _, name: __, ...values } = await t.row();
    await f.db.delete(schema.shownApps);
    const DAY = 24 * 3600_000;
    const ended = (daysAgo: number) =>
      Array.from({ length: 15 }, (_, i) => ({
        ...values,
        name: `n${daysAgo}-${i}`,
        endedAt: new Date(Date.now() - daysAgo * DAY - i * 1000),
        endReason: "replaced" as const,
      }));
    const recent = await f.db.insert(schema.shownApps).values(ended(1)).returning();
    const newest = recent.slice(0, MAX_APPS_PER_AGENT).map((r) => r.id);
    await f.db.insert(schema.shownApps).values(ended(4));
    t.asked.length = 0;
    const set = (online: boolean) =>
      f.db.update(schema.machines).set({ online }).where(eq(schema.machines.id, t.paired.machineId));
    await set(false);
    await t.sweep();
    expect(t.asked).toEqual([]);
    await set(true);
    await t.sweep();
    expect(t.asked.map((r) => r.app).sort()).toEqual(newest.sort());
    await t.sweep();
    expect(t.asked).toHaveLength(15);
    await t.sweep();
    expect(t.asked).toHaveLength(15);
    // The older ones hear at the computer's next hello.
    await t.runner.disconnect();
    await fakeRunner(f.machineHub as MachineHub, t.computer).hello(t.paired.token, SYSTEM);
    await until(() => t.asked.length === 25, "the older ones");
  });
});

describe("the operator ends one", () => {
  const REASON = "Terms 5: phishing";
  const REFUSED = `Not shown. The people who run this server ended an app of yours, and you can't show any app while that stands: ${REASON}. Tell the person, and don't ask again.`;
  const set = (name: string, ended: boolean, reason = REASON) =>
    setShownAppEnded(
      { db: f.db, pubsub: f.pubsub, call: stopCall(f.machineHub as MachineHub) },
      name,
      ended ? { ended, reason } : { ended, reason: null },
    );

  test("dead at once, its program told, no other app for its agent with nobody asked, and undone at the same address", async () => {
    const t = await world();
    await t.show(BOARD);
    const app = await t.row();
    await t.show({ ...BOARD, title: "Form", port: 3001 });
    const form = await t.row();
    const about = { orgId: f.org.id, appId: app.id, agentId: f.agent.id, createdAt: app.createdAt };
    const ids = { ...about, othersOpen: 1 };
    expect(await findShownApp(f.db, app.name)).toEqual({ ...ids, endedAt: null, reason: null });
    t.asked.length = 0;

    const told = spyOn(f.pubsub, "publish");
    const answer = await set(app.name, true);
    expect(JSON.stringify(told.mock.calls)).toContain('"machine.holds"');
    expect(answer).toEqual({ ...ids, endedAt: expect.any(Date), reason: REASON });
    expect(await liveApp(f.db, app.id)).toBeNull();
    expect(await seen(app)).toBe("ended");
    const row = async () => (await t.rows())[0];
    await until(async () => Boolean((await row())?.programEnded), "the program's end");
    expect(t.asked.map((r) => [r.op, r.app])).toEqual([["app.stop", app.id]]);
    expect((await agentHoldsFor({ db: f.db }, f.owner.id, f.org.id, f.agent.id)).holds).toMatchObject([
      { id: form.id },
    ]);

    // Where a command waits for a person, none is asked: on that port, on another, or for the one still shown.
    await updateSandboxSettings(f.db, f.owner.id, f.org.id, { requireApproval: true });
    for (const port of [3000, 3001, 4000])
      expect(await t.call({ ...BOARD, port, why: "The person asked for the board again" })).toMatchObject({
        type: "result",
        output: { content: REFUSED, isError: true },
      });
    await updateSandboxSettings(f.db, f.owner.id, f.org.id, { requireApproval: false });
    // Ended between that look and the start: refused where the row is written, too, and the one still shown stays as it
    // is, asked for again with another command or from another conversation.
    const { orgId, agentId, machineId, channelId } = app;
    const ask = { orgId, agentId, machineId, channelId, runId: null, cwd: null, ...BOARD };
    const elsewhere = (await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id)).id;
    for (const other of [{}, { port: 3001, start: "bun other.ts" }, { port: 3001, channelId: elsewhere }])
      expect(await apps.show({ ...ask, ...other })).toEqual({ refused: REASON });
    expect(await t.rows()).toHaveLength(2);
    expect((await t.rows())[1]).toEqual(form);
    expect(t.asked).toHaveLength(1);
    // A copy of the agent could show the same one.
    const copy = () => duplicateAgent({ db: f.db }, f.owner.id, f.org.id, f.agent.id, { name: "Copy" });
    await expect(copy()).rejects.toMatchObject({ code: "agent.app_ended" });
    expect((await t.show({})).content).toContain(
      `"Sales board" (port 3000): whoever runs this server ended it, ${answer?.endedAt?.toISOString()} (${REASON})`,
    );
    expect((await t.show({ stop: 3001 })).isError).toBeFalsy();

    // The same again: the same answer, nobody told twice. Another reason: told, and the end stays when it was.
    t.asked.length = 0;
    told.mockClear();
    const endedAt = answer?.endedAt ?? null;
    expect(await set(app.name, true)).toEqual({ ...about, othersOpen: 0, endedAt, reason: REASON });
    expect(await set(app.name, true, "Terms 7")).toEqual({
      ...about,
      othersOpen: 0,
      endedAt,
      reason: "Terms 7",
    });
    expect(t.asked).toEqual([]);
    expect(told).not.toHaveBeenCalled();

    expect(await set(app.name, false)).toEqual({ ...about, othersOpen: 0, endedAt: null, reason: null });
    expect((await copy()).agent.name).toBe("Copy");
    expect(JSON.stringify(told.mock.calls)).toContain('"machine.holds"');
    await set(app.name, false);
    expect(await liveApp(f.db, app.id)).toMatchObject({ name: app.name, endReason: null });
    expect(await seen(app)).toBe("ready");
    expect((await t.show(BOARD)).content).toContain("the same address as before");
    const said = { actor: "system", appId: app.id, agentId: f.agent.id, port: 3000, title: "Sales board" };
    expect((await t.audit()).filter((a) => a.actor === "system")).toEqual([
      { action: "app.ended_by_operator", ...said, reason: REASON },
      { action: "app.ended_by_operator", ...said, reason: "Terms 7" },
      { action: "app.restored", ...said, reason: null },
    ]);
    expect(await set("a".repeat(26), true)).toBeNull();
    expect(await findShownApp(f.db, "a".repeat(26))).toBeNull();
  });

  test("one that had ended by itself keeps its agent from another, and undoing doesn't open it", async () => {
    const t = await world();
    await t.show(BOARD);
    const app = await t.row();
    await t.show({ stop: 3000 });
    expect(await set(app.name, true)).toMatchObject({ appId: app.id, reason: REASON });
    expect((await t.show({ ...BOARD, port: 3001 })).content).toBe(REFUSED);
    expect((await t.show({})).content).toContain("whoever runs this server ended it");
    expect(await set(app.name, false)).toMatchObject({ endedAt: null, reason: null });
    expect(await t.row()).toMatchObject({ endReason: "ended_by_agent", endedAt: expect.any(Date) });
    expect(await liveApp(f.db, app.id)).toBeNull();
    expect((await t.show(BOARD)).isError).toBeFalsy();
  });

  test("the address a report gives, of a program shown again elsewhere since: the one people can open ends", async () => {
    const t = await world();
    await t.show(BOARD);
    const reported = await t.row();
    await t.show(BOARD, await t.run((await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id)).id));
    const now = await t.row();
    expect(await set(reported.name, true)).toMatchObject({ appId: now.id, reason: REASON });
    expect(await liveApp(f.db, now.id)).toBeNull();
    expect(await set(reported.name, false)).toMatchObject({ appId: now.id, reason: null });
    expect(await liveApp(f.db, now.id)).not.toBeNull();
    // On another port, by another command or in another folder it may be another program: it stays, and is counted.
    await t.show({ stop: 3000 });
    await t.show({ ...BOARD, port: 3001 });
    await t.show({ ...BOARD, title: "Payroll", start: "bun payroll.ts" });
    const payroll = await t.row();
    expect(await set(reported.name, true)).toMatchObject({ appId: reported.id, othersOpen: 2 });
    expect(await liveApp(f.db, payroll.id)).not.toBeNull();
    await set(reported.name, false);
    await f.db
      .update(schema.shownApps)
      .set({ start: BOARD.start, cwd: "notes" })
      .where(eq(schema.shownApps.id, payroll.id));
    expect(await findShownApp(f.db, reported.name)).toMatchObject({ appId: reported.id, othersOpen: 2 });
  });

  test("showing one and ending one wait for each other, and each looks again once it is its turn", async () => {
    const t = await world();
    await t.show(BOARD);
    const reported = await t.row();
    await t.show({ stop: 3000 });
    /** `run` with `first` done right before its first lock, as by whoever held it. */
    const after = async <T>(first: (tx: Executor) => Promise<unknown>, run: () => Promise<T>) => {
      const begin = f.db.transaction.bind(f.db);
      let waited = false;
      const spy = spyOn(f.db, "transaction").mockImplementation(((work: (tx: Executor) => Promise<unknown>) =>
        begin(async (tx) => {
          const execute = tx.execute.bind(tx);
          tx.execute = (async (query: Parameters<typeof execute>[0]) => {
            if (!waited) await first(tx);
            waited = true;
            return execute(query);
          }) as typeof tx.execute;
          return work(tx);
        })) as typeof f.db.transaction);
      try {
        return await run();
      } finally {
        spy.mockRestore();
        expect(waited).toBe(true);
      }
    };
    const { id: _, name: __, endedAt: ___, endReason: ____, createdAt: _____, ...same } = reported;
    const name = "b".repeat(26);
    const answer = await after(
      (tx) => tx.insert(schema.shownApps).values({ ...same, name }),
      () => set(reported.name, true),
    );
    const now = await t.row();
    expect(now).toMatchObject({ name, endReason: "operator" });
    expect(answer).toMatchObject({ appId: now.id });

    await set(reported.name, false);
    const { orgId, agentId, machineId, channelId } = now;
    const ask = { orgId, agentId, machineId, channelId, runId: null, cwd: null, ...BOARD, start: "bun other.ts" };
    const shown = await after(
      (tx) => tx.update(schema.shownApps).set({ endedNote: REASON }).where(eq(schema.shownApps.id, reported.id)),
      () => apps.show(ask),
    );
    expect(shown).toEqual({ refused: REASON });
    expect(await t.row()).toMatchObject({ id: now.id, start: BOARD.start });
  });

  test("an address is read as a browser reads it", () => {
    const name = "abcdefghijklmnopqrstuvwx12";
    for (const said of [
      name,
      ` https://open.files.example.com/${name}?a=b `,
      `HTTPS://OPEN.Files.Example.com:443/${name}`,
      `https://${name.toUpperCase()}.files.example.com:443/x`,
      `https://someone@${name}.files.example.com/`,
      `blob:https://${name}.files.example.com/0b9e6c1a-0000-4000-8000-000000000000`,
      ` BLOB:https://${name}.files.example.com/x`,
    ])
      expect([said, shownAppIn(said)]).toEqual([said, name]);
    for (const said of [`${name}x`, `https://${name}.x@files.example.com/s/code`, `https://files.example.com/${name}`])
      expect([said, shownAppIn(said)]).toEqual([said, null]);
  });

  test("while it starts: the agent hears it in the same words", async () => {
    let end = async () => {};
    const t = await world({
      app: async (req) => {
        if (req.op === "app.stop") return { stopped: true };
        await end();
        return { state: "ready" };
      },
    });
    end = async () => void (await set((await t.row()).name, true));
    expect(await t.show(BOARD)).toMatchObject({ content: REFUSED, isError: true });
    expect(await t.row()).toMatchObject({ endReason: "operator" });
  });

  test("nobody opened it for 7 days meanwhile: undone, it ends as any other", async () => {
    const t = await world();
    await t.show(BOARD);
    const app = await t.row();
    await set(app.name, true);
    await f.db.update(schema.shownApps).set({ lastOpenedAt: new Date(Date.now() - APP_KEEP_MS) });
    await set(app.name, false);
    expect(await liveApp(f.db, app.id)).toBeNull();
    await t.sweep();
    expect(await t.row()).toMatchObject({ endReason: "unopened" });
  });
});
