import { afterEach, describe, expect, test } from "bun:test";
import { MAX_NOTIFY_BYTES, type McpToolInfo, type PubSub, type RealtimeEvent } from "@agenteschat/adapters";
import { type Database, schema } from "@agenteschat/db";
import {
  createMachineHub,
  createMissionHooks,
  grantScopes,
  issueRunToolToken,
  type MachineHub,
  type MachineMissionHooks,
  postPersonMessage,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { type FakeRunnerOptions, fakeRunner, pairMachine, RUNNER } from "./machine-fixtures";
import { until } from "./stream-fixtures";
import { fakeGithub } from "./tool-fixtures";

let f: Fixture;
const hubs: MachineHub[] = [];
const turns: Promise<unknown>[] = [];
afterEach(async () => {
  for (const hub of hubs.splice(0)) await hub.stop();
  await f?.machineHub?.stop();
  await Promise.all(turns.splice(0));
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const TOKEN = `agr_${"x".repeat(43)}`;

/** Events as Postgres carries them (its size limit), with a filter on what this process publishes or hears. */
function wire(
  options: { out?: (e: RealtimeEvent) => boolean; heard?: (e: RealtimeEvent) => boolean | Promise<void> } = {},
) {
  const pubsub: PubSub = {
    async publish(topic, event) {
      const bytes = Buffer.byteLength(JSON.stringify({ t: topic, e: event }));
      if (bytes > MAX_NOTIFY_BYTES) throw new Error(`${event.type} is ${bytes} bytes`);
      if (options.out?.(event) ?? true) await f.pubsub.publish(topic, JSON.parse(JSON.stringify(event)));
    },
    subscribe: (topic, handler) =>
      f.pubsub.subscribe(topic, (event) => {
        const how = options.heard?.(event) ?? true;
        if (typeof how !== "boolean") void how.then(() => handler(event));
        else if (how) handler(event);
      }),
  };
  return pubsub;
}

/** `db`, counting the statements begun on it. */
function counted(db: Database) {
  const count = { statements: 0 };
  const proxy = new Proxy(db, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (["select", "insert", "update", "delete", "execute"].includes(String(prop))) count.statements++;
        return value.apply(target, args);
      };
    },
  });
  return { db: proxy, count };
}

type Hook = NonNullable<MachineMissionHooks["mcp"]>;

/** Hooks that say which process served what. */
function served(name: string, seen: string[], mcp?: Hook): MachineMissionHooks {
  return {
    mcp: async (machineId, frame) => {
      seen.push(`${name}:${frame.callId}`);
      return mcp ? mcp(machineId, frame) : { ok: true, text: `from ${name}` };
    },
    mcpList: async (_machineId, frame) => {
      seen.push(`${name}:${frame.callId}`);
      return { ok: true, tools: [{ name: `tool_${name}`, description: "", inputSchema: { type: "object" } }] };
    },
  };
}

function hubOn(replicaId: string, hooks: MachineMissionHooks, pubsub: PubSub = wire(), db: Database = f.db) {
  const hub = createMachineHub({ db, pubsub, replicaId, rpcPollMs: 10, mcpTakeMs: 200, mcpRepeatWaitMs: 100 });
  hub.setMissionHooks(hooks);
  hubs.push(hub);
  return hub;
}

function bridge(hub: MachineHub, options: FakeRunnerOptions = {}) {
  const runner = fakeRunner(hub, options);
  const answers = (callId: string) =>
    runner.sent.filter((s) => (s.type === "mcp.result" || s.type === "mcp.tools") && s.callId === callId);
  const answer = async (callId: string, nth = 1) => {
    await until(() => answers(callId).length >= nth, `the answer to ${callId}`);
    return answers(callId)[nth - 1];
  };
  const callFrame = (callId: string, args: Record<string, unknown> = {}, token = TOKEN, tool = "post_message") =>
    runner.frame({ type: "mcp.call", callId, taskId: "run", tool, args, token });
  const listFrame = (callId: string, token = TOKEN) => runner.frame({ type: "mcp.list", callId, taskId: "run", token });
  return {
    ...runner,
    answers,
    answer,
    callFrame,
    listFrame,
    async call(callId: string, args?: Record<string, unknown>, token?: string, tool?: string) {
      await callFrame(callId, args, token, tool);
      return answer(callId);
    },
    async list(callId: string, token?: string) {
      await listFrame(callId, token);
      return answer(callId);
    },
  };
}

type Bridge = ReturnType<typeof bridge>;

const pair = () =>
  pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { name: "Build box", ...RUNNER, exec: true });

/** `hub` asks for a turn whose tools use `token`; back once the runner has it. */
async function turnFrom(hub: MachineHub, machineId: string, runner: Bridge, token = TOKEN) {
  const asked = () => runner.sent.filter((s) => s.type === "request" && s.op === "brain.turn").length;
  const before = asked();
  turns.push(
    hub
      .call(machineId, {
        op: "brain.turn",
        runId: crypto.randomUUID(),
        kind: "claude_code",
        session: { id: crypto.randomUUID(), resume: true },
        cwd: "",
        system: "",
        prompt: "hi",
        mcp: { token },
      })
      .catch(() => undefined),
  );
  await until(() => asked() > before, "the turn on the computer");
}

describe("a turn's tools are served by the process running it (ADR 0032)", () => {
  test("its lists and calls go through the real tools there; the socket's process spends a statement or none", async () => {
    const gh = fakeGithub();
    f = await setup({ machines: true, toolSources: [gh.source], reply: () => ({ chunks: ["ok"] }) });
    await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "github:pr.read" }]);
    const here: string[] = [];
    const { db, count } = counted(f.db);
    const socket = hubOn("socket", served("socket", here), wire(), db);
    const worker = hubOn(
      "worker",
      createMissionHooks({ db: f.db, pubsub: f.pubsub, tools: f.tools } as Parameters<typeof createMissionHooks>[0]),
    );
    const paired = await pair();
    const msg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "hi",
    });
    const [run] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: msg.id,
        triggerMessageId: msg.id,
        trigger: "mention",
        hop: 1,
        status: "running",
        startedAt: new Date(),
      })
      .returning();
    const token = await issueRunToolToken(f.db, {
      orgId: f.org.id,
      agentId: f.agent.id,
      machineId: paired.machineId,
      runId: run?.id,
    });
    const runner = bridge(socket);
    await runner.hello(paired.token);
    await turnFrom(worker, paired.machineId, runner, token);
    await until(async () => (await f.db.select().from(schema.machineRpc))[0]?.status === "running");
    await runner.call("warm-up", { repo: "a/b", pr: 1 }, token, "github_get_pr");

    count.statements = 0;
    const list = await runner.list("list-1", token);
    expect(list).toMatchObject({ ok: true });
    expect(count.statements).toBe(1);
    // The same list again: known by its hash, sent again byte for byte without a read.
    const again = await runner.list("list-2", token);
    expect(count.statements).toBe(1);
    expect(JSON.stringify(again)).toBe(JSON.stringify(list).replace("list-1", "list-2"));
    // And byte for byte what a process working it out itself sends: a list that changed makes the CLI read it anew.
    const direct = await createMissionHooks({ db: f.db, pubsub: f.pubsub, tools: f.tools } as Parameters<
      typeof createMissionHooks
    >[0]).mcpList?.(paired.machineId, { type: "mcp.list", callId: "x", taskId: "run", token });
    expect(JSON.stringify((list as { tools?: McpToolInfo[] }).tools)).toBe(
      JSON.stringify((direct as { tools?: McpToolInfo[] }).tools),
    );

    count.statements = 0;
    const call = await runner.call("call-1", { repo: "a/b", pr: 3 }, token, "github_get_pr");
    expect(call).toEqual({ type: "mcp.result", callId: "call-1", ok: true, text: "github_get_pr ok: a/b#3" });
    expect(count.statements).toBe(1);
    // Refusals come back as they are.
    expect(await runner.call("call-2", { repo: "a/b" }, token, "github_get_pr")).toMatchObject({
      ok: false,
      error: { code: "tool.invalid_input" },
    });
    expect(here).toEqual([]);
  });

  test("arguments, results with pictures and lists far past what a NOTIFY carries cross whole, keys in order", async () => {
    f = await setup({ machines: true });
    const seen: string[] = [];
    const socket = hubOn("socket", served("socket", seen));
    const image = { mediaType: "image/png" as const, data: "A".repeat(200_000) };
    let got = "";
    const inputSchema = { type: "object", required: ["zeta"], properties: { zeta: { type: "string" }, alpha: {} } };
    const tools = [{ name: "big", description: "d".repeat(100_000), inputSchema }];
    const worker = hubOn("worker", {
      mcp: async (_m, frame) => {
        got = JSON.stringify(frame.args);
        return { ok: true, text: `${"r".repeat(30_000)}\0end`, images: [image] };
      },
      mcpList: async () => ({ ok: true, tools }),
    });
    const paired = await pair();
    const runner = bridge(socket);
    await runner.hello(paired.token);
    await turnFrom(worker, paired.machineId, runner);

    const args = { zeta: "\0é".repeat(20_000), alpha: { y: 1, b: 2 } };
    const result = await runner.call("call-1", args);
    expect(got).toBe(JSON.stringify(args));
    // A NUL Postgres can't keep is dropped; the rest of the answer isn't lost with it.
    expect(result).toEqual({
      type: "mcp.result",
      callId: "call-1",
      ok: true,
      text: `${"r".repeat(30_000)}end`,
      images: [image],
    });
    const listed = await runner.list("list-1");
    expect(JSON.stringify((listed as { tools?: unknown }).tools)).toBe(JSON.stringify(tools));
    // The row that carried the arguments is gone once read.
    expect((await f.db.select().from(schema.machineRpc)).map((r) => r.request.op)).toEqual(["brain.turn"]);
    expect(seen).toEqual([]);
  });

  test("a process gone before taking: served where the socket is, and what follows doesn't wait for it", async () => {
    f = await setup({ machines: true });
    const seen: string[] = [];
    const socket = hubOn("socket", served("socket", seen));
    let asked = 0;
    const worker = hubOn("worker", served("worker", seen), wire({ heard: (e) => e.type !== "mcp.ask" || ++asked < 0 }));
    const paired = await pair();
    const runner = bridge(socket);
    await runner.hello(paired.token);
    await turnFrom(worker, paired.machineId, runner);

    expect(await runner.call("call-1")).toMatchObject({ ok: true, text: "from socket" });
    expect(asked).toBe(1);
    expect(await runner.call("call-2")).toMatchObject({ ok: true, text: "from socket" });
    expect(await runner.list("list-1")).toMatchObject({ ok: true, tools: [{ name: "tool_socket" }] });
    expect(asked).toBe(1);
    expect(seen).toEqual(["socket:call-1", "socket:call-2", "socket:list-1"]);
  });

  test("not taken in time, then taken late: it runs once, where the socket is", async () => {
    f = await setup({ machines: true });
    const seen: string[] = [];
    const socket = hubOn("socket", served("socket", seen));
    const late = Promise.withResolvers<void>();
    const worker = hubOn(
      "worker",
      served("worker", seen),
      wire({ heard: (e) => (e.type === "mcp.ask" ? late.promise : true) }),
    );
    const paired = await pair();
    const runner = bridge(socket);
    await runner.hello(paired.token);
    await turnFrom(worker, paired.machineId, runner);

    expect(await runner.call("call-1")).toMatchObject({ ok: true, text: "from socket" });
    late.resolve();
    await Bun.sleep(150);
    expect(seen).toEqual(["socket:call-1"]);
  });

  test("a slow call is waited for as long as its process says it works on it", async () => {
    f = await setup({ machines: true });
    const seen: string[] = [];
    const socket = hubOn("socket", served("socket", seen));
    const slow: Hook = async () => {
      await Bun.sleep(1_500);
      return { ok: true, text: "done" };
    };
    const worker = hubOn("worker", served("worker", seen, slow));
    const paired = await pair();
    const runner = bridge(socket);
    await runner.hello(paired.token);
    await turnFrom(worker, paired.machineId, runner);
    expect(await runner.call("call-1")).toMatchObject({ ok: true, text: "done" });
    expect(seen).toEqual(["worker:call-1"]);
  });

  test("a process that dies half way: the call is cut off, and neither it nor its copy runs again", async () => {
    f = await setup({ machines: true });
    const seen: string[] = [];
    const socket = hubOn("socket", served("socket", seen));
    let dead = false;
    const never: Hook = () => new Promise(() => {});
    const worker = hubOn("worker", served("worker", seen, never), wire({ out: () => !dead, heard: () => !dead }));
    const paired = await pair();
    const runner = bridge(socket);
    await runner.hello(paired.token);
    await turnFrom(worker, paired.machineId, runner);

    await runner.callFrame("call-1");
    await until(() => seen.length === 1, "the call there");
    await Bun.sleep(400);
    expect(runner.answers("call-1")).toEqual([]);
    dead = true;
    expect(await runner.answer("call-1")).toMatchObject({ ok: false, error: { code: "bridge.cut_off" } });
    await runner.callFrame("call-1");
    expect(await runner.answer("call-1", 2)).toMatchObject({ ok: false, error: { code: "bridge.cut_off" } });
    expect(seen).toEqual(["worker:call-1"]);
  });

  test("its last word lost: the stored answer is read all the same", async () => {
    f = await setup({ machines: true });
    const seen: string[] = [];
    const socket = hubOn("socket", served("socket", seen));
    const worker = hubOn("worker", served("worker", seen), wire({ out: (e) => e.type !== "mcp.told" }));
    const paired = await pair();
    const runner = bridge(socket);
    await runner.hello(paired.token);
    await turnFrom(worker, paired.machineId, runner);
    expect(await runner.call("call-1")).toMatchObject({ ok: true, text: "from worker" });
    expect(seen).toEqual(["worker:call-1"]);
  });

  test("a copy after a reconnect, here or on another process, gets the one run's answer", async () => {
    f = await setup({ machines: true });
    const seen: string[] = [];
    const finish = Promise.withResolvers<void>();
    const socket = hubOn("socket", served("socket", seen));
    const other = hubOn("other", served("other", seen));
    const held: Hook = async () => {
      await finish.promise;
      return { ok: true, text: "once" };
    };
    const worker = hubOn("worker", served("worker", seen, held));
    const paired = await pair();
    const first = bridge(socket);
    await first.hello(paired.token);
    await turnFrom(worker, paired.machineId, first);
    await first.callFrame("call-1");
    await until(() => seen.length === 1, "the call there");

    const second = bridge(socket);
    await second.hello(paired.token);
    await second.callFrame("call-1");
    const third = bridge(other);
    await third.hello(paired.token);
    await turnFrom(worker, paired.machineId, third);
    await third.callFrame("call-1");
    await Bun.sleep(100);
    finish.resolve();
    expect(await third.answer("call-1")).toMatchObject({ ok: true, text: "once" });
    expect(seen).toEqual(["worker:call-1"]);
  });

  test("served here: a turn of this process's own, a token of no turn, a turn asked by an older version", async () => {
    f = await setup({ machines: true });
    const seen: string[] = [];
    const asks: string[] = [];
    const listening = wire({ out: (e) => asks.push(e.type) > 0 });
    const socket = hubOn("socket", served("socket", seen), listening);
    // An older version hears an unknown event and never says it takes frames.
    const old = createMachineHub({ db: f.db, pubsub: wire(), replicaId: "old", rpcPollMs: 10 });
    hubs.push(old);
    const paired = await pair();
    const runner = bridge(socket);
    await runner.hello(paired.token);
    await turnFrom(socket, paired.machineId, runner, `${TOKEN}1`);
    await turnFrom(old, paired.machineId, runner, `${TOKEN}2`);
    for (const token of [`${TOKEN}1`, `${TOKEN}2`, `${TOKEN}3`]) {
      expect(await runner.call(`call-${token.at(-1)}`, {}, token)).toMatchObject({ ok: true, text: "from socket" });
      expect(await runner.list(`list-${token.at(-1)}`, token)).toMatchObject({ ok: true });
    }
    expect(seen).toHaveLength(6);
    expect(asks).not.toContain("mcp.ask");
  });

  test("a command's live output reaches the process that asked for it", async () => {
    f = await setup({ machines: true });
    const socket = hubOn("socket", {});
    const worker = hubOn("worker", {});
    const paired = await pair();
    const runner = bridge(socket, {
      exec: (_req, out) => {
        out("stdout", "a".repeat(5_000));
        out("stderr", "warning");
        return { exitCode: 0, stdout: "all", stderr: "" };
      },
    });
    await runner.hello(paired.token);
    const heard = { stdout: "", stderr: "" };
    await worker.call(
      paired.machineId,
      { op: "exec", command: "make", timeoutSeconds: 5, stream: true },
      {
        onOutput: (stream, chunk) => {
          heard[stream] += chunk;
        },
      },
    );
    expect(heard).toEqual({ stdout: "a".repeat(5_000), stderr: "warning" });
  });
});
