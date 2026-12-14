import { afterEach, describe, expect, test } from "bun:test";
import { asc, eq, schema } from "@agenteschat/db";
import {
  type AgentRun,
  buildRunContext,
  createAgent,
  handOffThreadsBlock,
  insertMessage,
  onConsultedRunFinished,
  openHandOffThreads,
  type ToolContext,
} from "../src";
import { type Fixture, setup } from "./fixtures";

/**
 * Hand-off threads (ADR 0095 addendum of 2026-12-09): an agent opens a thread per task with another agent, writes in
 * any of them, and closes them; each is a conversation of its own.
 */
let f: Fixture;
afterEach(async () => {
  await f?.close();
});

const consultations = () =>
  f.db
    .select()
    .from(schema.agentConsultations)
    .orderBy(asc(schema.agentConsultations.createdAt), asc(schema.agentConsultations.id));
const runsOf = async (agentId: string) =>
  (await f.db.select().from(schema.agentRuns).orderBy(asc(schema.agentRuns.createdAt))).filter(
    (r) => r.agentId === agentId,
  );

async function addAgent(name: string) {
  return createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name, handle: name.toLowerCase(), role: "Specs", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
}

/** A run of `agentId` in #general on Ana's message: the orchestrator handing tasks on. */
async function runIn(agentId: string, body: string) {
  const trigger = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body,
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId,
      channelId: f.general.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
      stretchId: trigger.id,
    })
    .returning();
  if (!run) throw new Error("no run");
  return run;
}

const ctxOf = (run: AgentRun): ToolContext => ({
  db: f.db,
  orgId: run.orgId,
  agentId: run.agentId,
  runId: run.id,
  channelId: run.channelId,
  threadRootId: run.threadRootId,
  triggerMessageId: run.triggerMessageId,
});

const call = (run: AgentRun, name: string, input: Record<string, unknown>) => {
  if (!f.tools) throw new Error("no tools");
  return f.tools.invoke(ctxOf(run), { toolUseId: `tu_${crypto.randomUUID()}`, name, input });
};
const outputOf = async (run: AgentRun, name: string, input: Record<string, unknown>) => {
  const out = await call(run, name, input);
  if (out.type !== "result") throw new Error(`${name} did not run: ${out.type}`);
  return out.output;
};
const tell = (run: AgentRun, agent: string, message: string, more: Record<string, unknown> = {}) =>
  outputOf(run, "tell_agent", { agent, message, ...more });
const threadOf = (out: { data?: unknown }) => (out.data as { thread: { id: string } }).thread.id;

const runById = async (id: string | null | undefined) => {
  const [run] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.id, id ?? ""));
  if (!run) throw new Error("no run");
  return run;
};

/** What a run reads: its whole context, as text. */
const contextOf = async (run: AgentRun, agentId: string) => {
  const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, agentId));
  if (!agent) throw new Error("no agent");
  return JSON.stringify(await buildRunContext(f.db, run, agent, { maxMessages: 30 }));
};

describe("hand-off threads (ADR 0095 addendum of 2026-12-09)", () => {
  test("two new threads with the same agent are two conversations, each with its own run", async () => {
    f = await setup({ askAgent: true });
    const spec = await addAgent("Spec");
    const lead = await runIn(f.agent.id, "@dev faz as issues 10 e 11");
    const first = await tell(lead, "@spec", "Issue #10: login by SSO.", { thread: "new", title: "#10 login by SSO" });
    const second = await tell(lead, "@spec", "Issue #11: export CSV.", { thread: "new", title: "#11 export CSV" });
    expect(first.isError).toBeFalsy();
    const t1 = threadOf(first);
    const t2 = threadOf(second);
    expect(t1).not.toBe(t2);
    expect(first.content).toContain(t1);

    const runs = await runsOf(spec.id);
    expect(runs).toHaveLength(2);
    expect(runs.map((r) => [r.threadRootId, r.replyInThread])).toEqual([
      [t1, true],
      [t2, true],
    ]);
    // Each root opens its thread, with its title kept on the thread's row.
    const roots = await f.db.select().from(schema.messages).where(eq(schema.messages.authorAgentId, f.agent.id));
    expect(roots.find((m) => m.id === t1)?.meta.handOffThread).toEqual({ by: f.agent.id, title: "#10 login by SSO" });
    const [row] = await f.db.select().from(schema.threads).where(eq(schema.threads.rootMessageId, t1));
    expect(row).toMatchObject({ title: "#10 login by SSO", state: "open" });
    // Each note's row waits on its own thread's run.
    const rows = await consultations();
    expect(rows.map((c) => c.targetRunId)).toEqual(runs.map((r) => r.id));
  });

  test("a note with a thread's id joins that thread's run, not the other's", async () => {
    f = await setup({ askAgent: true });
    const spec = await addAgent("Spec");
    const lead = await runIn(f.agent.id, "@dev faz as issues 10 e 11");
    const t1 = threadOf(await tell(lead, "@spec", "Issue #10: login by SSO.", { thread: "new" }));
    threadOf(await tell(lead, "@spec", "Issue #11: export CSV.", { thread: "new" }));
    const more = await tell(lead, "@spec", "For #10, also cover the logout.", { thread: t1 });
    expect(more.isError).toBeFalsy();
    expect(threadOf(more)).toBe(t1);

    const runs = await runsOf(spec.id);
    expect(runs).toHaveLength(2);
    const inT1 = runs.find((r) => r.threadRootId === t1);
    const note = (await consultations()).at(-1);
    expect(note?.targetRunId).toBe(inT1?.id);
    const [message] = await f.db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.id, note?.messageId ?? ""));
    expect(message?.threadId).toBe(t1);
  });

  test("a thread's run reads that thread only; the DM's other runs read none of them", async () => {
    f = await setup({ askAgent: true });
    const spec = await addAgent("Spec");
    const lead = await runIn(f.agent.id, "@dev faz as issues");
    await tell(lead, "@spec", "Main timeline: the staging deploy finished.");
    const t1 = threadOf(await tell(lead, "@spec", "Issue #10: login by SSO.", { thread: "new" }));
    const t2 = threadOf(await tell(lead, "@spec", "Issue #11: export CSV.", { thread: "new" }));
    // T1's first run ended: the next note there starts a run of its own, which reads the thread so far.
    const first = (await runsOf(spec.id)).find((r) => r.threadRootId === t1);
    await f.db
      .update(schema.agentRuns)
      .set({ status: "done" })
      .where(eq(schema.agentRuns.id, first?.id ?? ""));
    await tell(lead, "@spec", "For #10, also cover the logout.", { thread: t1 });

    const runs = await runsOf(spec.id);
    const inT1 = runs.find((r) => r.threadRootId === t1 && r.id !== first?.id);
    const inT2 = runs.find((r) => r.threadRootId === t2);
    const main = runs.find((r) => r.threadRootId !== t1 && r.threadRootId !== t2);
    if (!inT1 || !inT2 || !main) throw new Error("a run is missing");
    expect(inT1.threadRootId).toBe(t1);

    const one = await contextOf(inT1, spec.id);
    expect(one).toContain("Issue #10");
    expect(one).toContain("also cover the logout");
    expect(one).not.toContain("Issue #11");
    expect(one).not.toContain("staging deploy");

    const two = await contextOf(inT2, spec.id);
    expect(two).toContain("Issue #11");
    expect(two).not.toContain("Issue #10");
    expect(two).not.toContain("logout");
    expect(two).not.toContain("staging deploy");

    // A later run of the main timeline reads the main timeline's notes, and none of the threads.
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, main.id));
    await tell(lead, "@spec", "Main timeline again: the queue is empty.");
    const later = (await runsOf(spec.id)).find(
      (r) => r.id !== main.id && r.threadRootId !== t1 && r.threadRootId !== t2,
    );
    if (!later) throw new Error("no later run");
    const mainView = await contextOf(later, spec.id);
    expect(mainView).toContain("staging deploy");
    expect(mainView).not.toContain("Issue #10");
    expect(mainView).not.toContain("Issue #11");
    expect(mainView).not.toContain("logout");
  });

  test("closing a thread stops the other agent's run there, and nothing more goes to it", async () => {
    f = await setup({ askAgent: true });
    const spec = await addAgent("Spec");
    const lead = await runIn(f.agent.id, "@dev faz a issue 11");
    const t2 = threadOf(await tell(lead, "@spec", "Issue #11: export CSV.", { thread: "new" }));
    const [running] = await runsOf(spec.id);

    const closed = await outputOf(lead, "close_thread", { thread: t2, reason: "Dropped from the sprint." });
    expect(closed.isError).toBeFalsy();
    expect((await runById(running?.id)).status).toBe("canceled");
    expect((await runById(running?.id)).error).toBe("hand_off_thread_closed");
    const [row] = await f.db.select().from(schema.threads).where(eq(schema.threads.rootMessageId, t2));
    expect(row?.state).toBe("closed");
    expect(row?.closedAt).toBeInstanceOf(Date);
    // Its note closed with nothing more for the sender to hear, and the thread is still there to read.
    const [note] = await consultations();
    expect(note).toMatchObject({ status: "failed", closeReason: "stopped" });
    expect(note?.reportedAt).toBeInstanceOf(Date);
    const [root] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, t2));
    expect(root?.deletedAt).toBeNull();
    // Spec is told who stopped it and why, in the thread.
    const told = await f.db.select().from(schema.messages).where(eq(schema.messages.threadId, t2));
    const stopped = told.find((m) => (m.meta.notice as { kind?: string } | undefined)?.kind === "run_stopped");
    expect(stopped?.body ?? JSON.stringify(stopped?.meta)).toContain("Dropped from the sprint.");

    const refused = await tell(lead, "@spec", "One more thing for #11.", { thread: t2 });
    expect(refused.isError).toBe(true);
    expect(refused.content).toContain("closed");
    expect(await runsOf(spec.id)).toHaveLength(1);
    expect((await outputOf(lead, "close_thread", { thread: t2 })).content).toContain("already closed");
  });

  test("only the agent that opened a thread writes to it or closes it", async () => {
    f = await setup({ askAgent: true });
    await addAgent("Spec");
    const other = await addAgent("Other");
    const lead = await runIn(f.agent.id, "@dev faz a issue 10");
    const t1 = threadOf(await tell(lead, "@spec", "Issue #10: login by SSO.", { thread: "new" }));
    const stranger = await runIn(other.id, "@other ajuda");
    const into = await tell(stranger, "@spec", "Me too.", { thread: t1 });
    expect(into.isError).toBe(true);
    expect(into.content).toContain("no thread");
    expect((await outputOf(stranger, "close_thread", { thread: t1 })).isError).toBe(true);
    // A thread's id must be one: anything else is refused before anything is sent.
    expect((await tell(lead, "@spec", "Hm.", { thread: "T1" })).isError).toBe(true);
    expect((await tell(lead, "@spec", "Hm.", { title: "no thread" })).isError).toBe(true);
  });

  test("without `thread` nothing changes: notes go to the DM's main timeline and share its run", async () => {
    f = await setup({ askAgent: true });
    const spec = await addAgent("Spec");
    const lead = await runIn(f.agent.id, "@dev avisa o spec");
    const first = await tell(lead, "@spec", "The deploy finished: check the error rate.");
    await tell(lead, "@spec", "And check the job queue.");
    expect((first.data as { thread?: unknown }).thread).toBeUndefined();
    const runs = await runsOf(spec.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.replyInThread).toBe(false);
    const notes = await f.db.select().from(schema.messages).where(eq(schema.messages.authorAgentId, f.agent.id));
    expect(notes.every((m) => m.threadId === null && !m.meta.handOffThread)).toBe(true);
    expect(await f.db.select().from(schema.threads)).toHaveLength(0);
  });

  test("what the thread's run answers goes back to the sender, and its threads are listed to it", async () => {
    f = await setup({ askAgent: true });
    const spec = await addAgent("Spec");
    const lead = await runIn(f.agent.id, "@dev faz a issue 10");
    const t1 = threadOf(await tell(lead, "@spec", "Issue #10: login by SSO.", { thread: "new", title: "#10 SSO" }));
    // Handing work on moved the lead's turn under the person's message (ADR 0095 addendum of 2026-12-11): its next
    // context reads the run as it is now, and lists the thread from there.
    const [moved] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, lead.id));
    if (!moved) throw new Error("no lead run");
    expect(moved.replyInThread).toBe(true);
    const listed = await openHandOffThreads(f.db, moved, false);
    expect(listed).toEqual([expect.objectContaining({ id: t1, title: "#10 SSO", handle: "spec", status: "queued" })]);
    expect(handOffThreadsBlock(listed)).toContain(t1);

    const [run] = await runsOf(spec.id);
    if (!run) throw new Error("no run");
    const said = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: run.channelId,
      threadId: t1,
      author: { type: "agent", agentId: spec.id, runId: run.id, hop: run.hop },
      body: "Spec for #10 written: three tasks.",
    });
    await f.db
      .update(schema.agentRuns)
      .set({ status: "done", replyMessageId: said.id })
      .where(eq(schema.agentRuns.id, run.id));
    await onConsultedRunFinished({ db: f.db, pubsub: f.pubsub, judge: f.context.judge }, run, "done");
    const [note] = await consultations();
    expect(note).toMatchObject({ status: "answered", answer: "Spec for #10 written: three tasks." });
    // Answered, the thread stays open for more until its sender closes it.
    expect((await openHandOffThreads(f.db, moved, false))[0]).toMatchObject({ id: t1, status: "done" });
  });

  test("ask_agent opens a thread too, and its run answers there", async () => {
    f = await setup({ askAgent: true });
    const spec = await addAgent("Spec");
    const lead = await runIn(f.agent.id, "@dev pergunta ao spec");
    const asked = await outputOf(lead, "ask_agent", {
      agent: "@spec",
      question: "Is #12 in scope?",
      thread: "new",
      title: "#12 scope",
    });
    const t = threadOf(asked);
    const [run] = await runsOf(spec.id);
    expect(run).toMatchObject({ threadRootId: t, triggerMessageId: t, replyInThread: true });
  });
});
