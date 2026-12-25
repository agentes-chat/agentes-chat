import { afterEach, expect, test } from "bun:test";
import { and, eq, schema, sql } from "@agenteschat/db";
import {
  closeRoutineRun,
  createCredential,
  drainOutbox,
  executeRoutineRun,
  getRoutineView,
  queueRoutineRun,
  reapRoutineRuns,
  runRoutineNow,
  setRoutineActive,
  updateRoutine,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import {
  agentRunRow,
  channelRoutine,
  fire,
  minutesFromNow,
  notificationsOf,
  routineDeps,
  routineRow,
  routineRunRow,
} from "./routine-fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const DAY = 24 * 60;
const noAi = () => f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
const aiBack = () => f.db.update(schema.providerCredentials).set({ revokedAt: null });
const nextSlotIn = (routineId: string, days: number) =>
  f.db
    .update(schema.routines)
    .set({ nextRunAt: minutesFromNow(days * DAY) })
    .where(eq(schema.routines.id, routineId));
const runsOf = (routineId: string) =>
  f.db
    .select()
    .from(schema.routineRuns)
    .where(eq(schema.routineRuns.routineId, routineId))
    .orderBy(schema.routineRuns.createdAt);
const queuedOf = async (routineId: string) => (await runsOf(routineId)).filter((r) => r.status === "queued");
const waitingOf = async (routineId: string) => {
  const [run] = await queuedOf(routineId);
  if (!run) throw new Error("nothing waits");
  return run;
};
const jobsOf = (runId: string) =>
  f.db
    .select()
    .from(schema.outbox)
    .where(and(eq(schema.outbox.status, "pending"), sql`${schema.outbox.payload}->>'routineRunId' = ${runId}`));

/** One slot, run to its end. */
async function slot(routineId: string, at = new Date(), trigger: "schedule" | "manual" = "schedule") {
  const run = await queueRoutineRun({ db: f.db }, await routineRow(f, routineId), at, trigger);
  await drainOutbox(f.db, f.handlers);
  return routineRunRow(f, run?.id ?? "");
}

/** The waiting run's next look comes now. */
async function look(runId: string) {
  const jobs = await jobsOf(runId);
  expect(jobs).toHaveLength(1);
  await f.db
    .update(schema.outbox)
    .set({ nextAttemptAt: new Date() })
    .where(eq(schema.outbox.id, jobs[0]?.id ?? ""));
  await drainOutbox(f.db, f.handlers);
}

/** A routine whose slot just found no AI, the next one `days` away. */
async function failedSlot(days: number) {
  f = await setup();
  const routine = await channelRoutine(f);
  await nextSlotIn(routine.id, days);
  await noAi();
  expect(await slot(routine.id)).toMatchObject({ status: "failed", code: "no_ai" });
  return routine;
}

test("a weekly slot that found no AI fails as before, and one run waits and runs once when the AI is back", async () => {
  const routine = await failedSlot(7);
  expect(await notificationsOf(f, "routine_failed")).toHaveLength(1);
  const waiting = await waitingOf(routine.id);
  const [job] = await jobsOf(waiting.id);
  expect((job?.nextAttemptAt.getTime() ?? 0) - Date.now()).toBeGreaterThan(55 * 60_000);

  // In line, not at work: the routine shows its failure, with nothing to stop.
  const view = await getRoutineView(f.db, f.owner.id, f.org.id, routine.id);
  expect(view.state).toBe("failing");
  expect(view.recentRuns[0]).toMatchObject({ id: waiting.id, status: "queued", code: "waiting_ai_back" });

  // Still none: it stays, with no run started and no failure counted, and the reaper doesn't take it for lost.
  const agentRuns = (await f.db.select().from(schema.agentRuns)).length;
  await look(waiting.id);
  await look(waiting.id);
  expect(await reapRoutineRuns({ db: f.db, pubsub: f.pubsub }, minutesFromNow(30))).toBe(0);
  expect(await routineRunRow(f, waiting.id)).toMatchObject({ status: "queued", at: waiting.at, event: waiting.event });
  expect(await f.db.select().from(schema.agentRuns)).toHaveLength(agentRuns);
  expect(await routineRow(f, routine.id)).toMatchObject({ failuresInRow: 1, active: true });

  await aiBack();
  await look(waiting.id);
  const ran = await routineRunRow(f, waiting.id);
  expect(["silent", "reported"]).toContain(ran.status);
  // Its context never shows the wait as what fired it, and it isn't told it is late.
  expect(ran.event).toBeNull();
  expect(ran.at.getTime()).toBeGreaterThan(waiting.at.getTime());
  expect(await runsOf(routine.id)).toHaveLength(2);
  expect((await notificationsOf(f, "routine_failed"))[0]?.doneAt).not.toBeNull();
});

test("a daily or weekday slot, a run by hand and any other failure leave nothing waiting", async () => {
  // Friday to Monday is the longest gap of a weekday schedule.
  for (const days of [1, 3, 5.9]) {
    const routine = await failedSlot(days);
    expect([days, await queuedOf(routine.id)]).toEqual([days, []]);
    await f.close();
  }
  f = await setup();
  const routine = await channelRoutine(f);
  await nextSlotIn(routine.id, 30);
  const refused = await fire(f, routine.id, minutesFromNow(-5), "schedule");
  const run = await agentRunRow(f, refused.agentRunId);
  await f.db.update(schema.agentRuns).set({ status: "failed" }).where(eq(schema.agentRuns.id, run.id));
  await closeRoutineRun({ db: f.db, pubsub: f.pubsub }, run, { status: "failed", code: "budget_exceeded" });
  expect(await queuedOf(routine.id)).toEqual([]);
  await noAi();
  expect(await slot(routine.id, new Date(), "manual")).toMatchObject({ status: "failed", code: "no_ai" });
  expect(await queuedOf(routine.id)).toEqual([]);
});

test("it waits until the next slot, at most 14 days, then ends as missed without a second notice", async () => {
  const weekly = await failedSlot(7);
  const next = (await routineRow(f, weekly.id)).nextRunAt;
  expect((await waitingOf(weekly.id)).event).toEqual({ waitingAi: next?.toISOString() });
  await f.close();

  const monthly = await failedSlot(30);
  const waiting = await waitingOf(monthly.id);
  const days = (new Date(String(waiting.event?.waitingAi)).getTime() - Date.now()) / (DAY * 60_000);
  expect(days).toBeGreaterThan(13.9);
  expect(days).toBeLessThanOrEqual(14);

  // The AI is back only after its wait ended.
  await f.db
    .update(schema.routineRuns)
    .set({ event: { waitingAi: minutesFromNow(-1).toISOString() } })
    .where(eq(schema.routineRuns.id, waiting.id));
  await aiBack();
  await look(waiting.id);
  expect(await routineRunRow(f, waiting.id)).toMatchObject({ status: "missed", code: "ai_late", agentRunId: null });
  expect(await jobsOf(waiting.id)).toEqual([]);
  expect(await notificationsOf(f, "routine_failed")).toHaveLength(1);
  expect(await routineRow(f, monthly.id)).toMatchObject({ failuresInRow: 1 });
});

test("never two: the next slot or Run now takes the waiting run's place", async () => {
  const routine = await failedSlot(7);
  const first = await waitingOf(routine.id);
  // The next slot finds none either: it fails, and only its own run waits.
  await nextSlotIn(routine.id, 14);
  await slot(routine.id, minutesFromNow(1));
  expect(await routineRunRow(f, first.id)).toMatchObject({ status: "superseded", code: "superseded" });
  const second = await waitingOf(routine.id);
  expect(await queuedOf(routine.id)).toHaveLength(1);

  await aiBack();
  await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
  await drainOutbox(f.db, f.handlers);
  expect(await routineRunRow(f, second.id)).toMatchObject({ status: "superseded", agentRunId: null });
  // Its look, already queued, finds nothing to run.
  const before = (await runsOf(routine.id)).length;
  await look(second.id);
  expect(await routineRunRow(f, second.id)).toMatchObject({ status: "superseded", agentRunId: null });
  expect(await runsOf(routine.id)).toHaveLength(before);
});

test("a run that waited and loses its AI again doesn't wait a second time for the same slot", async () => {
  const routine = await failedSlot(7);
  const waiting = await waitingOf(routine.id);
  await aiBack();
  // Its look finds an AI, gone by the time its agent run starts.
  await executeRoutineRun({ ...routineDeps(f), ai: { gateway: f.gateway } }, waiting.id);
  expect((await routineRunRow(f, waiting.id)).status).toBe("started");
  await noAi();
  await drainOutbox(f.db, f.handlers);
  expect(await routineRunRow(f, waiting.id)).toMatchObject({ status: "failed", code: "no_ai" });
  expect(await queuedOf(routine.id)).toEqual([]);
});

test("the look asks for the AI the run would think with: the model picked for the routine", async () => {
  const routine = await failedSlot(7);
  const waiting = await waitingOf(routine.id);
  // Another maker's key: the agent's own model still has none, a routine on Automático has.
  await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
    provider: "openai",
    label: "fake",
    apiKey: "sk-proj-fake-key-for-tests",
  });
  await f.db.update(schema.agents).set({ credentialId: null }).where(eq(schema.agents.id, f.agent.id));
  await look(waiting.id);
  expect((await routineRunRow(f, waiting.id)).status).toBe("queued");
  await f.db
    .update(schema.routines)
    .set({ model: { brain: "model", model: "auto" } })
    .where(eq(schema.routines.id, routine.id));
  await look(waiting.id);
  expect((await routineRunRow(f, waiting.id)).agentRunId).not.toBeNull();
});

test("pausing the routine, or taking it off its schedule, ends the wait", async () => {
  const paused = await failedSlot(7);
  const first = await waitingOf(paused.id);
  await setRoutineActive(routineDeps(f), f.owner.id, f.org.id, paused.id, false);
  expect(await routineRunRow(f, first.id)).toMatchObject({ status: "canceled", code: "paused" });
  await f.close();

  const moved = await failedSlot(7);
  const second = await waitingOf(moved.id);
  await updateRoutine(routineDeps(f), f.owner.id, f.org.id, moved.id, {
    trigger: { type: "event", event: "issue.created" },
  });
  expect(await routineRunRow(f, second.id)).toMatchObject({ status: "superseded" });
});
