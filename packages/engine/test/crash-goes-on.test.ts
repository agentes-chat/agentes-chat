import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { type BrainEvent, type BrainTurn, createJobHandlers, drainOutbox } from "../src";
import { computerAgent, post, scriptedComputerBrain, statusOf, timeline } from "./engine-brains-fixtures";
import { type Fixture, setup } from "./fixtures";

/**
 * A conversation's computer turn that stops halfway goes on by itself in its session, once; a second stop, or one with
 * a call nobody knows the end of, shows what it did with Continuar.
 */

let f: Fixture;
afterEach(() => f?.close());

const ran = (id: string, command: string): BrainEvent[] => [
  { type: "tool_started", id, name: "Bash", input: { command } },
  { type: "tool_call", id, name: "Bash", input: { command }, executed: { content: "ok" } },
];
const crash: BrainEvent = {
  type: "error",
  code: "claude_failed",
  message: "Claude Code exited",
  cause: "unknown",
  retryable: false,
};

async function scene(script: (n: number) => BrainEvent[], kind: "claude_code" | "cursor" = "claude_code") {
  f = await setup({ reply: () => ({ chunks: ["From the API."] }) });
  await computerAgent(f, { brain: kind });
  const { brain, seen } = scriptedComputerBrain((n) => script(n));
  const statuses: string[] = [];
  f.pubsub.subscribe(`channel:${f.general.id}`, (e) => {
    if (e.type === "agent.run") statuses.push(String(e.status));
  });
  const status = (id: string) =>
    statusOf(id, {
      protocol: 999,
      executors: {
        claude: { version: "2.1.300", loggedIn: true },
        cursor: { version: "2026.11.01" },
        detectedAt: new Date().toISOString(),
      },
    });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { [kind]: () => ({ ...brain, kind }) },
    machines: { status: async (id) => status(id) },
  });
  await post(f, "@dev list the overdue invoices");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  const steps = await f.db
    .select()
    .from(schema.agentRunSteps)
    .where(eq(schema.agentRunSteps.runId, run?.id ?? ""));
  return { handlers, run, seen, statuses, steps, lines: await timeline(f) };
}

test("a turn that stops halfway goes on once in its session, told what it did, and nobody sees it stop", async () => {
  const { run, seen, statuses, steps, lines } = await scene((n) =>
    n === 0 ? [...ran("b-1", "send-reminder 12"), crash] : [{ type: "done", text: "Three are overdue." }],
  );

  expect(seen).toHaveLength(2);
  expect(seen[1]?.session).toMatchObject({ id: seen[0]?.session?.id, resume: true });
  expect(seen[1]?.trigger).toContain("cut off because your program stopped before finishing");
  expect(seen[1]?.trigger).toContain("do not repeat: Bash (send-reminder 12)");
  expect(seen[1]?.trigger).toContain("list the overdue invoices");
  expect(run?.status).toBe("done");
  expect(lines.map((m) => m.body)).toEqual(["@dev list the overdue invoices", "Three are overdue."]);
  expect(statuses).toContain("done");
  expect(statuses).not.toContain("waiting_input");
  expect(steps.find((s) => s.data.reason === "brain_interrupted")?.data).toMatchObject({ resumed: true });
});

test("stopped again, it posts what both turns did with Continuar and tries no more", async () => {
  const { run, seen, lines } = await scene((n) => [
    ...(n === 0
      ? ran("b-1", "send-reminder 12")
      : ([{ type: "tool_call", id: "b-2", name: "Read", input: {}, executed: { content: "ok" } }] as BrainEvent[])),
    { type: "text_delta", text: `Part ${n}.` },
    crash,
  ]);

  expect(seen).toHaveLength(2);
  expect(run?.status).toBe("done");
  expect(lines).toHaveLength(2);
  expect(lines.at(-1)?.meta.brainInterrupted).toMatchObject({
    text: "Part 1.",
    tools: ["Bash", "Read"],
    continuable: true,
  });
});

// A CLI's failure with no cause is its program's, whether its runner calls it worth a retry or not.
test.each([false, true])(
  "stopped again before it did anything (retryable: %p), it posts the first turn's work",
  async (retryable) => {
    const { run, seen, lines } = await scene((n) =>
      n === 0
        ? [...ran("b-1", "send-reminder 12"), { type: "text_delta", text: "One reminder is out." }, crash]
        : [{ ...crash, retryable } as BrainEvent],
    );

    expect(seen).toHaveLength(2);
    expect(run?.status).toBe("done");
    expect(lines.at(-1)?.meta.brainInterrupted).toMatchObject({
      text: "One reminder is out.",
      tools: ["Bash"],
      continuable: true,
    });
  },
);

test("its provider down when it goes on: it waits for it as any run does, and still finishes", async () => {
  const { run, seen, lines, handlers } = await scene((n) => {
    if (n === 0) return [...ran("b-1", "send-reminder 12"), crash];
    if (n === 1) return [{ ...crash, cause: "provider_transient", retryable: true } as BrainEvent];
    return [{ type: "done", text: "Three are overdue." }];
  });

  expect(lines.some((m) => m.meta.brainInterrupted)).toBe(false);
  expect(seen).toHaveLength(2);
  expect(run?.status).not.toBe("done");

  await f.db
    .update(schema.outbox)
    .set({ nextAttemptAt: new Date(0) })
    .where(eq(schema.outbox.status, "pending"));
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(3);
  expect(seen[2]?.trigger).toContain("do not repeat: Bash (send-reminder 12)");
  expect((await timeline(f)).at(-1)?.body).toBe("Three are overdue.");
});

test.each<[string, BrainEvent]>([
  ["a call in flight", { type: "tool_started", id: "b-2", name: "Bash", input: { command: "send-reminder 13" } }],
  ["a subagent still at work", { type: "tool_progress", id: "b-1" } as BrainEvent],
])("%s when it stopped: a person decides, it doesn't go on by itself", async (_, open) => {
  const { seen, lines } = await scene(() => [...ran("b-1", "send-reminder 12"), open, crash]);

  expect(seen).toHaveLength(1);
  expect(lines.at(-1)?.meta.brainInterrupted).toMatchObject({ tools: ["Bash"], continuable: true });
});

test.each<[string, Partial<Extract<BrainEvent, { type: "error" }>>]>([
  ["signed out", { code: "not_logged_in", message: "Please log in." }],
  ["a model it can't use", { cause: "model_unavailable", message: "No such model." }],
])("%s halfway isn't a crash: it says so at once", async (_, error) => {
  const { seen, lines } = await scene(() => [...ran("b-1", "send-reminder 12"), { ...crash, ...error } as BrainEvent]);

  expect(seen).toHaveLength(1);
  expect(lines.at(-1)?.meta.brainInterrupted).toMatchObject({ continuable: true });
});

test("a CLI that doesn't say when its calls start: nobody knows what was in flight, so a person decides", async () => {
  const { seen, lines } = await scene(() => [...ran("b-1", "send-reminder 12").slice(1), crash], "cursor");

  expect(seen).toHaveLength(1);
  expect(lines.at(-1)?.meta.brainInterrupted).toMatchObject({ brain: "cursor", continuable: true });
});

test("its session full when it goes on: the fresh one is still told what ran before the crash", async () => {
  const { seen, lines } = await scene((n) => {
    if (n === 0) return [...ran("b-1", "send-reminder 12"), crash];
    if (n === 1) return [{ ...crash, message: "Prompt is too long" } as BrainEvent];
    return [{ type: "done", text: "Three are overdue." }];
  });

  expect(seen).toHaveLength(3);
  expect((seen[2] as BrainTurn & { thisTurn?: string }).thisTurn).toContain("send-reminder 12");
  expect(lines.at(-1)?.body).toBe("Three are overdue.");
});
