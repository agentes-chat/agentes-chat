import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  addRunStep,
  type BrainEvent,
  type BrainTurn,
  continueRun,
  createJobHandlers,
  drainOutbox,
  issueRunToolToken,
  verifyRunToolToken,
} from "../src";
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

async function scene(
  script: Parameters<typeof scriptedComputerBrain>[0],
  over: { kind?: "claude_code" | "cursor"; protocol?: number; before?: (machineId: string) => Promise<void> } = {},
) {
  const { kind = "claude_code", protocol = 999, before } = over;
  f = await setup({ reply: () => ({ chunks: ["From the API."] }) });
  const machineId = await computerAgent(f, { brain: kind });
  const { brain, seen } = scriptedComputerBrain(script);
  const statuses: string[] = [];
  f.pubsub.subscribe(`channel:${f.general.id}`, (e) => {
    if (e.type === "agent.run") statuses.push(String(e.status));
  });
  const status = (id: string) =>
    statusOf(id, {
      protocol,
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
  await before?.(machineId);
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
  const { seen, lines } = await scene(() => [...ran("b-1", "send-reminder 12").slice(1), crash], {
    kind: "cursor",
  });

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

// Runners of protocol 76 may say no subagent at work, and older ones no call at all.
test("a runner too old to say every call in flight: a person decides", async () => {
  const { seen, lines } = await scene(() => [...ran("b-1", "send-reminder 12"), crash], { protocol: 76 });

  expect(seen).toHaveLength(1);
  expect(lines.at(-1)?.meta.brainInterrupted).toMatchObject({ tools: ["Bash"], continuable: true });
});

test.each([true, false])(
  "a turn taken over from another server (a call finished: %p): one it was told of may still run, so a person decides",
  async (finished) => {
    const { seen, lines } = await scene(() => [crash], {
      before: async (machineId) => {
        const [run] = await f.db.select().from(schema.agentRuns);
        if (!run) throw new Error("no run");
        const beat = new Date(Date.now() - 600_000);
        await f.db
          .update(schema.agentRuns)
          .set({
            status: "running",
            brain: "claude_code",
            brainSessionId: Bun.randomUUIDv7(),
            startedAt: beat,
            heartbeatAt: beat,
            transcript: {
              system: [],
              messages: [],
              postedUpTo: 0,
              postedCount: 0,
              deltaSeq: 0,
              turnPrompt: "list the overdue invoices",
              reattach: { machineId, beat: beat.toISOString(), handedBack: true },
            },
          })
          .where(eq(schema.agentRuns.id, run.id));
        if (!finished) return;
        await addRunStep(f.db, run, "tool_call", { toolUseId: "c-1", name: "run_code", input: {} });
        await addRunStep(f.db, run, "tool_result", {
          toolUseId: "c-1",
          name: "run_code",
          isError: false,
          content: "ok",
        });
      },
    });

    expect(seen.map((t) => Boolean(t.reattach))).toEqual([true]);
    expect(lines.at(-1)?.meta.brainInterrupted).toMatchObject({
      tools: finished ? ["run_code"] : [],
      continuable: true,
    });
  },
);

test("the first call in flight, nothing finished: never asked again from the start; Continuar warns of that call", async () => {
  const { handlers, run, seen, lines } = await scene((n) =>
    n === 0
      ? [{ type: "tool_started", id: "b-1", name: "Bash", input: { command: "send-reminder 12" } }, crash]
      : [{ type: "done", text: "It had gone out." }],
  );

  expect(seen).toHaveLength(1);
  expect(lines.at(-1)?.body).toContain("No result recorded: Bash.");
  expect(lines.at(-1)?.meta.brainInterrupted).toMatchObject({ tools: [], open: ["Bash"], continuable: true });

  await continueRun(f.jobDeps, f.owner.id, f.org.id, run?.id ?? "");
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(2);
  expect(seen[1]?.trigger).toContain("no result recorded: Bash. Each may or may not have taken effect");
});

test("a read in flight leaves nothing behind: it goes on by itself", async () => {
  const { seen, lines } = await scene((n) =>
    n === 0
      ? [
          ...ran("b-1", "send-reminder 12"),
          { type: "tool_started", id: "b-2", name: "Read", input: { file_path: "notes.md" } },
          crash,
        ]
      : [{ type: "done", text: "Three are overdue." }],
  );

  expect(seen).toHaveLength(2);
  expect(lines.at(-1)?.body).toBe("Three are overdue.");
});

test("an answer already posted: the turn sent on is told of it, and a second stop repeats no older words", async () => {
  const { seen, lines } = await scene((n) => {
    if (n === 0)
      return [
        ...ran("b-1", "send-reminder 12"),
        { type: "text_delta", text: "Three are overdue." },
        { type: "answer", text: "Three are overdue." },
        ...ran("b-2", "send-reminder 13"),
        { type: "text_delta", text: "Two reminders are out." },
        crash,
      ];
    return [
      { type: "text_delta", text: "Two of them are from May." },
      { type: "answer", text: "Two of them are from May." },
      crash,
    ];
  });

  expect(seen).toHaveLength(2);
  expect(seen[1]?.trigger).toContain("already in the conversation");
  expect(seen[1]?.trigger).toContain("- Three are overdue.");
  expect(lines.slice(1, 3).map((m) => m.body)).toEqual(["Three are overdue.", "Two of them are from May."]);
  expect(lines.at(-1)?.meta.brainInterrupted).toMatchObject({ text: "", tools: ["Bash"], continuable: true });
});

test("the stopped turn's tool token is dead while the turn sent on runs", async () => {
  let machineId = "";
  let token = "";
  let stillGood: boolean | undefined;
  await scene(
    async function* (n, turn) {
      if (n === 0) {
        token = await issueRunToolToken(f.db, {
          orgId: turn.orgId,
          agentId: turn.agentId,
          machineId,
          runId: turn.runId,
        });
        yield* ran("b-1", "send-reminder 12");
        yield crash;
        return;
      }
      stillGood = (await verifyRunToolToken(f.db, machineId, token)).ok;
      yield { type: "done", text: "Three are overdue." };
    },
    {
      before: async (id) => {
        machineId = id;
      },
    },
  );

  expect(stillGood).toBe(false);
});

test("its provider never comes back after it went on: the end still says what the first turn did", async () => {
  const outage = { ...crash, cause: "provider_transient", retryable: true } as BrainEvent;
  const { handlers, seen } = await scene((n) =>
    n === 0
      ? [...ran("b-1", "send-reminder 12"), { type: "text_delta", text: "One reminder is out." }, outage]
      : [outage],
  );
  const again = async () => {
    await f.db
      .update(schema.outbox)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(schema.outbox.status, "pending"));
    await drainOutbox(f.db, handlers);
    return (await f.db.select().from(schema.agentRuns))[0];
  };
  let run = await again();
  for (let i = 0; i < 6 && run?.status !== "waiting_input"; i++) run = await again();
  const waiting = run?.transcript as { outage?: object } | null;
  await f.db
    .update(schema.agentRuns)
    .set({ transcript: { ...waiting, outage: { ...waiting?.outage, since: Date.now() - 25 * 3_600_000 } } })
    .where(eq(schema.agentRuns.id, run?.id ?? ""));
  run = await again();

  expect(seen.length).toBeGreaterThan(2);
  expect(run?.status).toBe("done");
  expect((await timeline(f)).at(-1)?.meta.brainInterrupted).toMatchObject({
    text: "One reminder is out.",
    tools: ["Bash"],
    continuable: true,
  });
});
