import { afterEach, expect, test } from "bun:test";
import { schema } from "@agenteschat/db";
import { agentSearchChannels, drainOutbox, insertMessage, postPersonMessage, searchVisible } from "../src";
import { startRoutineRun } from "../src/routine-room";
import { type Fixture, setup } from "./fixtures";
import { channelRoutine } from "./routine-fixtures";

let f: Fixture;
afterEach(() => f?.close());

test("workspace search finds conversation messages instead of repeated routine instructions", async () => {
  f = await setup();
  const query = "falló la herramienta";
  const prompt = `Busca «${query}» y agrupa cada caso en el informe. Si ${query}, indica cuándo.`;
  const real = await postPersonMessage(
    { db: f.db, pubsub: f.pubsub },
    f.owner.id,
    f.org.id,
    f.general.id,
    { body: "Ayer falló la herramienta al adjuntar el archivo." },
  );
  const routine = await channelRoutine(f, { prompt });
  const slots = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2026, 0, i + 1)));
  const runs = await f.db
    .insert(schema.routineRuns)
    .values(slots.map((at) => ({ orgId: f.org.id, routineId: routine.id, at, trigger: "schedule", status: "starting" })))
    .returning();
  let roomId = "";
  for (const run of runs) {
    const started = await startRoutineRun(f, {
      orgId: f.org.id,
      agentId: f.agent.id,
      body: prompt,
      brain: "model",
      brief: {
        routineId: routine.id,
        routineRunId: run.id,
        name: "Revisión diaria",
        creatorUserId: f.owner.id,
        deliverTo: { channelId: f.general.id, threadId: null },
        access: "act",
        report: "when_new",
        trigger: run.trigger,
        dueAt: run.at.toISOString(),
      },
    });
    if (!started) throw new Error("routine did not start");
    roomId = started.roomId;
  }

  // Older releases wrote the trigger into the conversation's timeline.
  for (const run of runs) {
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: prompt,
      meta: { routineId: routine.id, routineRunId: run.id, routine: { id: routine.id, runId: run.id } },
    });
  }

  await drainOutbox(f.db, f.handlers, { skipKinds: Object.keys(f.handlers).filter((kind) => kind !== "search.index") });
  const visibleChannelIds = await agentSearchChannels(f.db, f.org.id, f.agent.id, roomId);
  expect(visibleChannelIds).toEqual(expect.arrayContaining([roomId, f.general.id]));
  const messages = await searchVisible(f, { orgId: f.org.id, text: query, visibleChannelIds, kinds: ["message"], limit: 8 });
  expect(messages.map((m) => m.snippet)).toEqual([real.body]);
  expect(messages.map((m) => m.sourceId)).toEqual([real.id]);
});
