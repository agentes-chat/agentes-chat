import { afterEach, describe, expect, test } from "bun:test";
import { HELD_TURN_PROTOCOL, machineRpcTopic } from "@agenteschat/adapters";
import { eq, schema, sql } from "@agenteschat/db";
import type { FakeReply } from "@agenteschat/providers/testing";
import {
  AgentsPausedError,
  answerNow,
  type BrainEvent,
  cancelRun,
  consultationWait,
  continueTasks,
  createJobHandlers,
  decideApproval,
  deliverNoticeToRun,
  drainLocalRuns,
  drainOutbox,
  endLatePausedRuns,
  enqueue,
  executeRoutineRun,
  holdsMessages,
  listenForRunCancels,
  listRoutines,
  longWaitOf,
  openPersonAgentDm,
  PAUSE_RESUME_GAP_MS,
  PAUSED_RUN_MAX_MS,
  pauseAgents,
  pauseLocalRun,
  postPersonMessage,
  queueRoutineRun,
  RUN_STALE_MS,
  recoverStaleRuns,
  registerRunAbort,
  resumeAgents,
  runErrorDetail,
  setOrgStanding,
  standingRefusal,
  stopOf,
  type ToolSource,
  taskManager,
  unregisterRunAbort,
  withCallSignal,
} from "../src";
import { computerAgent, justBefore, post, readsOf, scriptedComputerBrain, statusOf } from "./engine-brains-fixtures";
import { addMember, type Fixture, setup } from "./fixtures";
import { channelRoutine, fire, routineDeps, routineRow, routineRunRow } from "./routine-fixtures";

let f: Fixture;
let off: () => void = () => {};
afterEach(async () => {
  off();
  off = () => {};
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const deps = () => ({ db: f.db, pubsub: f.pubsub });
const pause = () => pauseAgents(deps(), f.owner.id, f.org.id);
const resume = (now?: Date) => resumeAgents(deps(), f.owner.id, f.org.id, now);
const runs = () => f.db.select().from(schema.agentRuns).orderBy(schema.agentRuns.createdAt);
const waitOf = (run: { transcript: unknown }) =>
  (run.transcript as { waitingForBrain?: { code?: string; waitId?: string; since?: number } } | null)?.waitingForBrain;
const jobsFor = async (runId: string) =>
  (await f.db.select().from(schema.outbox)).filter(
    (j) =>
      j.kind === "agent_run.execute" && j.status === "pending" && (j.payload as { runId?: string }).runId === runId,
  );
/** Whatever is due within the next hour, as if it had passed. */
const drainAll = () => drainOutbox(f.db, f.handlers, { now: new Date(Date.now() + 3600_000) });

/** News for the agent where `run` works, as a finished background task brings it. */
async function notice(run: typeof schema.agentRuns.$inferSelect) {
  const { message } = await f.db.transaction((tx) =>
    deliverNoticeToRun(tx, run, { kind: "wait_result", text: "The build ended.", refs: {} }),
  );
  return message.id;
}

/** Two tools: one that pauses every agent while it runs, and one that asks for an approval. */
function tools() {
  const ran = { long_task: 0, deploy_app: 0 };
  const inputSchema = { type: "object" as const, properties: {}, additionalProperties: false };
  const source: ToolSource = {
    name: "pause-sim",
    tools: async () => [
      {
        name: "long_task",
        description: "A long task",
        scope: "",
        inputSchema,
        async execute() {
          if (++ran.long_task === 1) await pause();
          return { content: "task ok" };
        },
      },
      {
        name: "deploy_app",
        description: "Deploy the app",
        scope: "",
        sensitive: true,
        inputSchema,
        describe: () => ({ title: "Deploy to production" }),
        async execute() {
          ran.deploy_app++;
          return { content: "deployed" };
        },
      },
    ],
  };
  return { source, ran };
}

const calling = (name: string): FakeReply => ({
  chunks: ["Working on it."],
  toolUses: [
    { name, input: name === "deploy_app" ? { why: "Yesterday's deploy broke the sign-in for everyone." } : {} },
  ],
});

async function start(first: string | null = null) {
  const sim = tools();
  f = await setup({
    toolSources: [sim.source],
    reply: (_req, call) => (first && call === 1 ? calling(first) : { chunks: ["Done."] }),
  });
  off = listenForRunCancels(f.pubsub);
  return sim.ran;
}

describe("what is under way", () => {
  test("a run at work stops at its step, waits with no job, and goes on from there without repeating its tool", async () => {
    const ran = await start("long_task");
    await post(f, "@dev do the long task");
    await drainOutbox(f.db, f.handlers);
    let [run] = await runs();
    expect(run?.status).toBe("waiting_input");
    expect(waitOf(run as never)).toMatchObject({ code: "agents_paused" });
    expect(await jobsFor(run?.id ?? "")).toEqual([]);
    expect(f.provider.calls).toHaveLength(1);

    const view = await taskManager(f.db, f.owner.id, f.org.id);
    expect(view.paused).toMatchObject({ by: { userId: f.owner.id, name: f.owner.name } });
    expect(view.tasks).toMatchObject([{ held: "computer_busy", work: null, wait: { code: "agents_paused" } }]);

    // Nothing wakes it but Resume: not the sweep, not time.
    await recoverStaleRuns(deps(), { now: new Date(Date.now() + 2 * RUN_STALE_MS) });
    await drainAll();
    expect(f.provider.calls).toHaveLength(1);

    expect(await resume()).toEqual({ resumed: 1 });
    await drainAll();
    [run] = await runs();
    expect(run?.status).toBe("done");
    expect(ran.long_task).toBe(1);
    expect(f.provider.calls).toHaveLength(2);
    expect(JSON.stringify(f.provider.calls[1]?.request.messages)).toContain("task ok");
    expect((await taskManager(f.db, f.owner.id, f.org.id)).paused).toBeNull();
  });

  test("with no word of the pause reaching its process, it parks at its next model call, on its last attempt too", async () => {
    const ran = await start("long_task");
    off();
    await post(f, "@dev do the long task");
    await f.db.update(schema.outbox).set({ maxAttempts: 1 }).where(eq(schema.outbox.kind, "agent_run.execute"));
    await drainOutbox(f.db, f.handlers);
    const [run] = await runs();
    expect(waitOf(run as never)).toMatchObject({ code: "agents_paused" });
    await resume();
    await drainAll();
    expect((await runs())[0]?.status).toBe("done");
    expect(ran.long_task).toBe(1);
  });

  test("one still in the queue parks before it begins, and builds its context when it goes on", async () => {
    await start();
    await post(f, "@dev what is new?");
    await pause();
    await drainOutbox(f.db, f.handlers);
    const [run] = await runs();
    expect(waitOf(run as never)).toMatchObject({ code: "agents_paused" });
    expect(f.provider.calls).toHaveLength(0);
    await resume();
    await drainAll();
    expect((await runs())[0]?.status).toBe("done");
    expect(JSON.stringify(f.provider.calls[0]?.request.messages)).toContain("what is new?");
  });

  test("a computer's turn is cut and goes on in its session, told what it had done and that everyone was paused", async () => {
    await start();
    await computerAgent(f);
    const { brain, seen } = scriptedComputerBrain(async function* (n, _turn, io): AsyncIterable<BrainEvent> {
      if (n > 0) return yield { type: "done", text: "Finished." };
      yield { type: "tool_call", id: "c-1", name: "Bash", input: { command: "make" }, executed: { content: "built" } };
      await pause();
      expect(io.signal.reason).toBe("agents_paused");
      yield { type: "error", code: "canceled", message: "The turn was canceled.", retryable: false };
    });
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => brain },
      machines: { status: async (id) => statusOf(id) },
    });
    await post(f, "@dev build it");
    await drainOutbox(f.db, handlers);
    const [run] = await runs();
    expect(waitOf(run as never)).toMatchObject({ code: "agents_paused" });
    expect(run?.transcript).toMatchObject({ interruptedTurn: { cause: "pause" } });
    expect(seen).toHaveLength(1);

    await resume();
    await drainOutbox(f.db, handlers, { now: new Date(Date.now() + 3600_000) });
    expect((await runs())[0]?.status).toBe("done");
    expect(seen).toHaveLength(2);
    expect(seen[1]?.trigger).toContain("an admin paused all the agents");
    expect(seen[1]?.trigger).toContain("do not repeat: Bash");
  });

  test("a turn cut before it did anything is asked again with what it was asked, not with the first request", async () => {
    await start();
    await computerAgent(f);
    const { brain, seen } = scriptedComputerBrain(async function* (n): AsyncIterable<BrainEvent> {
      if (n === 0) {
        await post(f, "@dev also check the logs");
        return yield { type: "done", text: "First part." };
      }
      if (n === 1) {
        await pause();
        return yield { type: "error", code: "canceled", message: "The turn was canceled.", retryable: false };
      }
      yield { type: "done", text: "All of it." };
    });
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => brain },
      machines: { status: async (id) => statusOf(id) },
    });
    await post(f, "@dev build it");
    await drainOutbox(f.db, handlers);
    await resume();
    await drainOutbox(f.db, handlers, { now: new Date(Date.now() + 3600_000) });
    expect(seen).toHaveLength(3);
    expect(seen[1]?.trigger).toContain("also check the logs");
    expect(seen[2]?.trigger).toBe(seen[1]?.trigger as string);
  });

  test("a CLI that never says what it starts is told to check, though nothing of its turn was heard", async () => {
    await start();
    await computerAgent(f, { brain: "codex" });
    const { brain, seen } = scriptedComputerBrain(async function* (n): AsyncIterable<BrainEvent> {
      if (n > 0) return yield { type: "done", text: "Finished." };
      await pause();
      yield { type: "error", code: "canceled", message: "The turn was canceled.", retryable: false };
    });
    const loggedIn = { version: "9.0.0", loggedIn: true };
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { codex: () => ({ ...brain, kind: "codex" as const }) },
      machines: {
        status: async (id) =>
          statusOf(id, { protocol: 100, executors: { codex: loggedIn, detectedAt: new Date().toISOString() } }),
      },
    });
    await post(f, "@dev build it");
    await drainOutbox(f.db, handlers);
    expect((await runs())[0]?.transcript).toMatchObject({ interruptedTurn: { cause: "pause", executed: [] } });
    await resume();
    await drainOutbox(f.db, handlers, { now: new Date(Date.now() + 3600_000) });
    expect(seen[1]?.trigger).toContain("check what it did before running it again");
  });

  test("everyone who reads the wait sees a run in line, never one waiting for an answer or a computer", async () => {
    await start("long_task");
    await post(f, "@dev do the long task");
    await drainOutbox(f.db, f.handlers);
    const { run, handled, line } = await readsOf(f);
    expect(handled).toEqual([{ status: "waiting_input", computer: "queued" }]);
    expect(line).toBeUndefined();
    expect(await holdsMessages(f.db, run, f.owner.id)).toBe(true);
    expect(await holdsMessages(f.db, run)).toBe(false);
    expect(longWaitOf(run)).toBeNull();
    expect(consultationWait({ ...run, code: "agents_paused" })).toBe("queued");
  });

  test("Resume between a run's look and its park: it goes on by itself", async () => {
    await start();
    await post(f, "@dev what is new?");
    await pause();
    // The last look, once the run is parked: Resume had come already and found nothing to wake.
    const restore = justBefore(
      (query) => query.includes("agents_paused_by_user_id") && query.startsWith("select"),
      () => f.db.transaction((tx) => tx.update(schema.organizations).set({ agentsPausedAt: null })),
    );
    await drainOutbox(f.db, f.handlers);
    restore();
    await drainAll();
    expect((await runs())[0]?.status).toBe("done");
  });

  test("a turn its dead worker left running on the computer ends there, and the run parks as one cut", async () => {
    await start();
    const machineId = await computerAgent(f);
    await f.db
      .update(schema.machines)
      .set({ online: true, lastSeenAt: new Date(), protocol: HELD_TURN_PROTOCOL, connectedReplica: "web" })
      .where(eq(schema.machines.id, machineId));
    const { brain, seen } = scriptedComputerBrain(async function* (n): AsyncIterable<BrainEvent> {
      if (n > 0) return yield { type: "done", text: "Finished." };
      yield { type: "tool_call", id: "c-1", name: "Bash", input: { command: "make" } };
      void drainLocalRuns(0, { graceMs: 0 });
      yield { type: "error", code: "turn_left", message: "The turn goes on on the computer.", retryable: true };
    });
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => brain },
      machines: { status: async (id) => statusOf(id) },
    });
    await post(f, "@dev build it");
    await drainOutbox(f.db, handlers, { maxBatches: 1 });
    const [left] = await runs();
    expect(left?.transcript).toHaveProperty("reattach");
    const [rpc] = await f.db
      .insert(schema.machineRpc)
      .values({
        orgId: f.org.id,
        machineId,
        status: "running",
        request: { op: "brain.turn", runId: left?.id },
      })
      .returning();
    const canceled: unknown[] = [];
    const stop = f.pubsub.subscribe(machineRpcTopic("web"), (event) => canceled.push(event));

    await pause();
    await drainOutbox(f.db, handlers);
    stop();
    expect(canceled).toEqual([{ type: "machine.rpc.cancel", rpcId: rpc?.id }]);
    await recoverStaleRuns(deps());
    await drainOutbox(f.db, handlers);
    const [run] = await runs();
    expect(waitOf(run as never)).toMatchObject({ code: "agents_paused" });
    expect(run?.transcript).toHaveProperty("interruptedTurn");
    expect(seen).toHaveLength(1);
  });

  test("a call its computer's turn made here is never cut: its end is on record", async () => {
    const controller = registerRunAbort("run-1");
    await withCallSignal("run-1", async (signal) => {
      expect(pauseLocalRun("run-1")).toBe(true);
      expect(signal.aborted).toBe(false);
    });
    expect(controller.signal.reason).toBe("agents_paused");
    unregisterRunAbort("run-1", controller);
    f = await setup();
  });
});

describe("a person's part", () => {
  test("a message sent during the pause is answered that all agents are paused, and Try again works after Resume", async () => {
    await start();
    await pause();
    const message = await post(f, "@dev are you there?");
    await drainOutbox(f.db, f.handlers);
    const [run] = await runs();
    expect(run?.status).toBe("failed");
    expect(runErrorDetail(run?.error)).toEqual({ errorCode: "run.org_agents_paused" });
    expect(await jobsFor(run?.id ?? "")).toEqual([]);
    const again = () =>
      answerNow({ ...f.jobDeps, db: f.db, pubsub: f.pubsub } as never, f.owner.id, f.org.id, message.id);
    await expect(again()).rejects.toBeInstanceOf(AgentsPausedError);
    await expect(
      continueTasks({ ...f.jobDeps, db: f.db, pubsub: f.pubsub } as never, f.owner.id, f.org.id, [run?.id ?? ""]),
    ).rejects.toBeInstanceOf(AgentsPausedError);

    // Resume restarts only what the pause stopped: this one ended.
    expect(await resume()).toEqual({ resumed: 0 });
    await again();
    await drainOutbox(f.db, f.handlers);
    expect((await runs()).at(-1)?.status).toBe("done");
  });

  test("written where a paused run waits, it gets its own answer and that run keeps its place", async () => {
    await start("long_task");
    const channel = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    const say = (body: string) => postPersonMessage(deps(), f.owner.id, f.org.id, channel.id, { body });
    await say("do the long task");
    await drainOutbox(f.db, f.handlers);
    const [paused] = await runs();
    expect(waitOf(paused as never)).toMatchObject({ code: "agents_paused" });
    await say("hello?");
    await drainOutbox(f.db, f.handlers);
    const [still, asked] = await runs();
    expect(still).toMatchObject({ status: "waiting_input", pendingMessageIds: [] });
    expect(runErrorDetail(asked?.error)?.errorCode).toBe("run.org_agents_paused");
    // What the system or another agent writes there waits in its inbox: one run, however long the pause.
    const at = await notice(paused as never);
    await drainOutbox(f.db, f.handlers);
    expect(await runs()).toHaveLength(2);
    expect((await runs())[0]?.pendingMessageIds).toEqual([at]);
  });

  test("written to a run at work once the pause began, before it parked: answered on its own, not left in its inbox", async () => {
    await start();
    const channel = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    const say = (body: string) => postPersonMessage(deps(), f.owner.id, f.org.id, channel.id, { body });
    await say("what is new?");
    const before = await say("in the shop, I mean");
    await pause();
    await say("hello?");
    expect((await runs())[0]?.pendingMessageIds).toHaveLength(2);
    await drainOutbox(f.db, f.handlers);
    const [waiting, told] = await runs();
    expect(waitOf(waiting as never)).toMatchObject({ code: "agents_paused" });
    expect(waiting?.pendingMessageIds).toEqual([before.id]);
    expect(runErrorDetail(told?.error)?.errorCode).toBe("run.org_agents_paused");
  });

  test("a paused run can be stopped, and Resume leaves it alone", async () => {
    await start("long_task");
    await post(f, "@dev do the long task");
    await drainOutbox(f.db, f.handlers);
    const [run] = await runs();
    await cancelRun(deps(), f.owner.id, f.org.id, run?.id ?? "");
    expect(await resume()).toEqual({ resumed: 0 });
    expect((await runs())[0]?.status).toBe("canceled");
  });

  for (const decision of ["approve", "refuse"] as const)
    test(`an approval decided (${decision}) during the pause is kept, and the run acts on it once after Resume`, async () => {
      const ran = await start("deploy_app");
      await post(f, "@dev deploy");
      await drainOutbox(f.db, f.handlers);
      await pause();
      const [approval] = await f.db.select().from(schema.approvals);
      await decideApproval(deps(), f.owner.id, f.org.id, approval?.id ?? "", { decision });
      await drainOutbox(f.db, f.handlers);
      expect(waitOf((await runs())[0] as never)).toMatchObject({ code: "agents_paused" });
      expect(ran.deploy_app).toBe(0);
      await resume();
      await drainAll();
      expect((await runs())[0]?.status).toBe("done");
      expect(ran.deploy_app).toBe(decision === "approve" ? 1 : 0);
    });
});

describe("routines", () => {
  test("a slot passes during the pause with nothing queued behind it; one paused on its own stays paused", async () => {
    await start();
    const [on, own] = [await channelRoutine(f), await channelRoutine(f, { name: "Backups" })];
    await f.db.update(schema.routines).set({ active: false }).where(eq(schema.routines.id, own.id));
    await pause();
    const passed = await fire(f, on.id, new Date(), "schedule");
    expect(passed).toMatchObject({ status: "skipped", code: "org_paused" });
    expect(await runs()).toEqual([]);
    expect(await resume()).toEqual({ resumed: 0 });
    expect((await routineRow(f, own.id)).active).toBe(false);
    expect((await routineRow(f, on.id)).active).toBe(true);
    expect((await fire(f, on.id, new Date(Date.now() + 60_000), "schedule")).status).toBe("started");
  });

  test("a run whose slot is over 12 hours old at Resume is missed, not run late", async () => {
    await start();
    const routine = await channelRoutine(f);
    const queued = await queueRoutineRun({ db: f.db }, await routineRow(f, routine.id), new Date(), "schedule");
    await executeRoutineRun(routineDeps(f), queued?.id ?? "");
    await pause();
    await drainOutbox(f.db, f.handlers);
    expect(waitOf((await runs())[0] as never)).toMatchObject({ code: "agents_paused" });
    expect(await resume(new Date(Date.now() + 13 * 3600_000))).toEqual({ resumed: 0 });
    expect(await routineRunRow(f, queued?.id ?? "")).toMatchObject({ status: "missed", code: "org_paused" });
    expect((await runs())[0]?.status).toBe("canceled");
  });

  test("its run under way waits in line, and the next slot gives way to it", async () => {
    await start();
    const routine = await channelRoutine(f);
    const first = await fire(f, routine.id, new Date(), "schedule");
    await pause();
    await drainOutbox(f.db, f.handlers);
    expect(waitOf((await runs())[0] as never)).toMatchObject({ code: "agents_paused" });
    const [view] = await listRoutines(f.db, f.owner.id, f.org.id);
    expect(view?.recentRuns.map((r) => r.status)).toEqual(["queued"]);
    await resume();
    const next = await fire(f, routine.id, new Date(Date.now() + 60_000), "schedule");
    expect(next).toMatchObject({ status: "skipped", code: "previous_waiting" });
    await drainAll();
    expect((await routineRunRow(f, first.id)).finishedAt).not.toBeNull();
  });
});

describe("Resume", () => {
  /** `n` queued runs of different threads, the first the oldest, all parked. */
  async function parked(n: number) {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const message = await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: `note ${i}` });
      const [run] = await f.db
        .insert(schema.agentRuns)
        .values({
          orgId: f.org.id,
          agentId: f.agent.id,
          channelId: f.general.id,
          threadRootId: message.id,
          triggerMessageId: message.id,
          trigger: "mention",
          hop: 1,
          createdAt: new Date(Date.now() - (n - i) * 60_000),
        })
        .returning();
      ids.push(run?.id as string);
      await enqueue(f.db, {
        orgId: f.org.id,
        kind: "agent_run.execute",
        payload: { runId: run?.id },
        dedupeKey: `agent_run.execute:${run?.id}`,
      });
    }
    await pause();
    await drainOutbox(f.db, f.handlers);
    for (const run of await runs()) expect(waitOf(run)).toMatchObject({ code: "agents_paused" });
    return ids;
  }

  test("starts them the oldest first, spaced", async () => {
    await start();
    const ids = await parked(3);
    const now = new Date();
    expect(await resume(now)).toEqual({ resumed: 3 });
    const at = await Promise.all(ids.map(async (id) => (await jobsFor(id))[0]?.nextAttemptAt.getTime()));
    expect(at).toEqual([0, 1, 2].map((i) => now.getTime() + i * PAUSE_RESUME_GAP_MS));
    // A second pause and Resume before they start adds no second job.
    await pause();
    await resume(now);
    for (const id of ids) expect(await jobsFor(id)).toHaveLength(1);
  });

  test("never runs what waited past the maximum, which the sweep ends without a Resume too", async () => {
    await start();
    const [old, recent] = await parked(2);
    const age = (id: string | undefined, ms: number) =>
      f.db
        .update(schema.agentRuns)
        .set({
          transcript: sql`jsonb_set(${schema.agentRuns.transcript}, '{waitingForBrain,since}', to_jsonb(${Date.now() - ms}::bigint))`,
        })
        .where(eq(schema.agentRuns.id, id ?? ""));
    await age(old, PAUSED_RUN_MAX_MS + 60_000);
    expect(await endLatePausedRuns(deps())).toBe(1);
    const row = (await runs()).find((r) => r.id === old);
    expect(row?.status).toBe("canceled");
    expect(stopOf(row?.error)).toMatchObject({ by: "system", reason: "workspace_paused" });
    await age(recent, PAUSED_RUN_MAX_MS + 60_000);
    expect(await resume()).toEqual({ resumed: 0 });
  });

  test("woken while the pause holds, a run parks again on the same clock", async () => {
    await start();
    const [id = ""] = await parked(1);
    const [first] = await runs();
    await enqueue(f.db, {
      orgId: f.org.id,
      kind: "agent_run.execute",
      payload: { runId: id, wait: waitOf(first as never)?.waitId },
      dedupeKey: "switched",
    });
    await Bun.sleep(5);
    await drainOutbox(f.db, f.handlers);
    const [again] = await runs();
    expect(waitOf(again as never)?.waitId).not.toBe(waitOf(first as never)?.waitId);
    expect(waitOf(again as never)?.since).toBe(waitOf(first as never)?.since as number);
  });

  test("a run left parked with no job once the pause is over is woken by the sweep", async () => {
    await start();
    const [id] = await parked(1);
    await resume();
    await f.db.delete(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
    const later = new Date(Date.now() + 2 * RUN_STALE_MS);
    expect((await recoverStaleRuns(deps(), { now: later })).requeued).toEqual([id as string]);
    await drainAll();
    expect((await runs())[0]?.status).toBe("done");
  });
});

describe("who, and the operator's hold", () => {
  test("only administrators pause and resume, and the first to pause stays named", async () => {
    await start();
    const member = await addMember(f.db, f.org.id, "member");
    const admin = await addMember(f.db, f.org.id, "admin");
    await expect(pauseAgents(deps(), member.id, f.org.id)).rejects.toMatchObject({ code: "forbidden" });
    const first = await pauseAgents(deps(), admin.id, f.org.id);
    expect(first?.by?.userId).toBe(admin.id);
    expect(await pause()).toEqual(first);
    await expect(resumeAgents(deps(), member.id, f.org.id)).rejects.toMatchObject({ code: "forbidden" });
    await resume();
    const actions = (await f.db.select().from(schema.auditLog)).map((a) => [a.action, a.actorId]);
    expect(actions).toContainEqual(["organization.agents_paused", admin.id]);
    expect(actions).toContainEqual(["organization.agents_resumed", f.owner.id]);
    expect(actions.filter(([a]) => a === "organization.agents_paused")).toHaveLength(1);
  });

  test("an operator's hold keeps its own words and is never lifted by an admin's Resume", async () => {
    await start("long_task");
    await post(f, "@dev do the long task");
    await drainOutbox(f.db, f.handlers);
    const hold = { state: "hold", reason: "review", notice: "shown" } as const;
    await setOrgStanding(deps(), f.org.id, hold);
    const refusal = await standingRefusal(f.db, f.org.id, f.agent.id);
    expect(refusal).toMatchObject({ code: "org.paused", message: "This workspace is on hold: review" });
    await expect(resume()).rejects.toMatchObject({ code: "org.paused" });
    expect((await taskManager(f.db, f.owner.id, f.org.id)).paused).not.toBeNull();
    expect((await runs())[0]?.status).toBe("waiting_input");

    await setOrgStanding(deps(), f.org.id, { state: "active", reason: null, notice: "shown" });
    expect(await standingRefusal(f.db, f.org.id, f.agent.id)).toMatchObject({ code: "org.agents_paused" });
    // What names no agent is the people's, and goes on.
    expect(await standingRefusal(f.db, f.org.id)).toBeNull();
    expect(await resume()).toEqual({ resumed: 1 });
  });
});
