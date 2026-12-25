import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import type { ModelRequest } from "@agenteschat/providers";
import {
  actionsFor,
  addChannelMember,
  answerChoices,
  drainOutbox,
  getArtifact,
  postPersonMessage,
  type RoutineInput,
  setRoutineActive,
  undoAgentAction,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import {
  agentRunRow,
  channelRoutine,
  fire,
  messagesIn,
  notificationsOf,
  routineDeps,
  routineRow,
} from "./routine-fixtures";

/** A routine's message that carries choices (ADR 0124), or that ends its routine (ADR 0053 §4). */

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const isRoutine = (req: ModelRequest) => (req.tools ?? []).some((t) => t.name === "hand_off");
const last = (req: ModelRequest) => JSON.stringify(req.messages.at(-1)?.content);

/** An agent whose routine hands off `inputs`, one a run; `results` keeps what each call answered. */
async function handingOff(inputs: Record<string, unknown>[]) {
  const results: string[] = [];
  let n = 0;
  f = await setup({
    handOff: true,
    blockTools: true,
    reply: (req) => {
      if (!isRoutine(req)) return { chunks: ["On it."] };
      if (last(req).includes("tool_result")) {
        results.push(last(req));
        return { chunks: ["Checked."] };
      }
      return { chunks: [], toolUses: [{ name: "hand_off", input: inputs[n++] ?? { message: "?" } }] };
    },
  });
  return results;
}

const run = async (routineId: string) => {
  const rr = await fire(f, routineId, new Date(), "schedule");
  await drainOutbox(f.db, f.handlers);
  return rr;
};

const CHOICES = {
  title: "Late invoices",
  questions: [{ question: "What should I do with them?", options: [{ label: "Send a reminder" }, { label: "Wait" }] }],
};

describe("choices", () => {
  const LATE = "2 invoices are more than 30 days late.";

  test("the report carries the card where it reports, and a pick wakes the agent as the person's own message", async () => {
    await handingOff([{ message: "None late." }, { message: LATE, choices: CHOICES }, { message: "3 invoices now." }]);
    const routine = await channelRoutine(f, { name: "Invoices" });
    await run(routine.id);
    const rr = await run(routine.id);

    const [card] = await f.db.select().from(schema.artifacts);
    expect(card).toMatchObject({ kind: "choices", inDrive: false, channelId: f.general.id, threadId: null });
    const posted = await messagesIn(f, f.general.id);
    expect(posted.map((m) => m.body)).toEqual(["None late.", LATE]);
    expect(posted[1]?.meta).toMatchObject({
      artifacts: [{ id: card?.id, version: 1, title: "Late invoices" }],
      asksOnCard: true,
    });
    const shown = await getArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, card?.id ?? "");
    expect(shown.content).toEqual({ kind: "choices", questions: CHOICES.questions });
    // Nothing waited: its run is over.
    expect((await agentRunRow(f, rr.agentRunId)).status).toBe("done");

    // What it says later that day never slips in between the words and the card.
    await run(routine.id);
    expect((await messagesIn(f, f.general.id)).map((m) => m.body)).toEqual(["None late.", LATE, "3 invoices now."]);

    const { message } = await answerChoices(
      { ...f.artifactDeps, pubsub: f.pubsub },
      f.owner.id,
      f.org.id,
      card?.id ?? "",
      { picks: [0] },
    );
    expect(message.body).toBe("@dev What should I do with them? Send a reminder");
    await drainOutbox(f.db, f.handlers);
    const woken = (await f.db.select().from(schema.agentRuns)).filter((r) => r.triggerMessageId === message.id);
    expect(woken.map((r) => [r.background, r.status])).toEqual([[false, "done"]]);
  });

  test("a card the apps can't draw posts nothing, and the agent is told why", async () => {
    const twice = { ...CHOICES.questions[0], options: [{ label: "Wait" }, { label: "Wait" }] };
    const results = await handingOff([{ message: LATE, choices: { title: "Late", questions: [twice] } }]);
    await run((await channelRoutine(f)).id);
    expect(results[0]).toContain("options must differ");
    expect(await messagesIn(f, f.general.id)).toEqual([]);
  });

  test("a confidential conversation takes no card", async () => {
    const results = await handingOff([{ message: LATE, choices: CHOICES }]);
    const root = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "Payroll",
    });
    const target: RoutineInput["target"] = {
      type: "conversation",
      channelId: f.general.id,
      threadId: root.id,
      reminder: false,
    };
    const routine = await channelRoutine(f, { target });
    await f.db
      .insert(schema.confidentialThreads)
      .values({ orgId: f.org.id, channelId: f.general.id, rootMessageId: root.id });
    await run(routine.id);
    expect(results[0]).toContain("takes no card");
    expect(await f.db.select().from(schema.artifacts)).toEqual([]);
  });
});

test("a note to itself carries no choices and ends no routine", async () => {
  const results = await handingOff([
    { message: "Look.", wake_me: true, choices: CHOICES },
    { message: "Look.", wake_me: true, end_routine: true },
  ]);
  const routine = await channelRoutine(f);
  await run(routine.id);
  await run(routine.id);
  expect(results.every((r) => r.includes("only with a message posted as-is"))).toBe(true);
  expect(results).toHaveLength(2);
  expect(await messagesIn(f, f.general.id)).toEqual([]);
  expect((await routineRow(f, routine.id)).active).toBe(true);
});

describe("end_routine", () => {
  const DONE = "The transfer of shop.example.com finished.";

  test("the routine ends with its message, whose receipt its creator undoes days later", async () => {
    await handingOff([{ message: "Still waiting." }, { message: DONE, end_routine: true }]);
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
    const routine = await channelRoutine(f, { name: "Domain transfer" });
    // Hers, though she no longer sets up the agent's routines.
    await f.db.update(schema.routines).set({ createdByUserId: bia.id }).where(eq(schema.routines.id, routine.id));
    await run(routine.id);
    // Approved ahead for a run that won't come.
    await f.db.insert(schema.approvals).values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: crypto.randomUUID(),
      toolUseId: "ahead-1",
      tool: "github_merge",
      scope: "github:pr.merge",
      params: { pr: 42 },
      actionHash: "hash",
      title: "Merge PR #42",
      status: "approved",
      routineId: routine.id,
      runAt: new Date(Date.now() + 24 * 3600_000),
      expiresAt: new Date(Date.now() + 25 * 3600_000),
    });
    const rr = await run(routine.id);

    expect(await routineRow(f, routine.id)).toMatchObject({ active: false, nextRunAt: null, pausedReason: "done" });
    // The run that ended it goes on to its own end.
    expect((await agentRunRow(f, rr.agentRunId)).status).toBe("done");
    expect((await f.db.select().from(schema.approvals)).map((a) => a.status)).toEqual(["canceled"]);
    // The last report says it: nobody gets a pause notice on top.
    expect(await notificationsOf(f, "routine_paused")).toEqual([]);
    const posted = await messagesIn(f, f.general.id);
    expect(posted.map((m) => m.body)).toEqual(["Still waiting.", DONE]);
    const messageId = posted[1]?.id ?? "";
    const [receipt, ...more] = (await actionsFor(f.db, f.org.id, [messageId])).get(messageId) ?? [];
    expect(more).toEqual([]);
    expect(receipt).toMatchObject({
      kind: "routine.updated",
      requestedByUserId: bia.id,
      target: { type: "routine", id: routine.id, title: "Domain transfer" },
      params: { name: "Domain transfer", fields: ["active"], active: false, ended: true },
    });

    const later = new Date(Date.now() + 6 * 24 * 3600_000);
    await undoAgentAction(
      { db: f.db, pubsub: f.pubsub, services: { routines: routineDeps(f) }, now: () => later },
      bia.id,
      f.org.id,
      receipt?.id ?? "",
    );
    const back = await routineRow(f, routine.id);
    expect(back).toMatchObject({ active: true, pausedReason: null });
    expect(back.nextRunAt).not.toBeNull();
    const [said] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, messageId));
    expect(said?.meta.actionNotes).toEqual(['bia undid: ended the routine "Domain transfer", its goal met']);
  });

  test("a paused routine run by hand and a one-off have nothing to end: only the message goes", async () => {
    const paused = { message: "Finished.", end_routine: true };
    await handingOff([paused, { message: DONE, end_routine: true }]);
    const off = await channelRoutine(f, { name: "Off" });
    await setRoutineActive(routineDeps(f), f.owner.id, f.org.id, off.id, false);
    await fire(f, off.id, new Date(), "manual");
    await drainOutbox(f.db, f.handlers);
    const at = new Date(Date.now() + 3600_000).toISOString();
    const once = await channelRoutine(f, { trigger: { type: "once", at } });
    await fire(f, once.id, new Date(), "schedule");
    // On again while it works: still a one-off.
    await f.db.update(schema.routines).set({ active: true }).where(eq(schema.routines.id, once.id));
    await drainOutbox(f.db, f.handlers);
    expect((await messagesIn(f, f.general.id)).map((m) => m.body)).toEqual(["Finished.", DONE]);
    expect(await f.db.select().from(schema.agentActions)).toEqual([]);
    expect((await routineRow(f, once.id)).pausedReason).toBeNull();
  });
});
