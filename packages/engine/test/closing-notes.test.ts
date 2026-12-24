import { afterEach, describe, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  type Brain,
  createFakeJudge,
  createJobHandlers,
  drainOutbox,
  listMessages,
  type MachineStatus,
  postPersonMessage,
} from "../src";
import { closingNotes } from "../src/closing-notes";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/**
 * A turn that acts before it thinks checks its work in the open, and its last message may begin with those notes: the
 * person reads the reply alone, and the notes stay with the run's steps.
 */

let f: Fixture | undefined;
afterEach(async () => {
  const current = f;
  f = undefined;
  await current?.close();
});

const NOTE = "All five days are set and the page shows Saved. Nothing left to do here.";
const REPLY = "O horário de segunda a sexta agora é das 9h às 18h.";

describe("a closing message", () => {
  const ids = { orgId: "o", agentId: "a", runId: "r", request: "muda o horário da loja" };
  /** Reads a paragraph as a note when it is one of `notes`, this sure. */
  const judge = (notes: string[], p = 0.95) =>
    createFakeJudge((_, __, ___, question) => {
      const { paragraph } = question.instructions as { paragraph: string };
      return { probabilities: notes.includes(paragraph) ? { note: p, said: 1 - p } : { note: 0.1, said: 0.9 } };
    });
  const split = (reading: Parameters<typeof closingNotes>[0], ...paragraphs: string[]) =>
    closingNotes(reading, { ...ids, text: paragraphs.join("\n\n") });

  test("loses the notes ahead of its reply, and nothing said to the person", async () => {
    expect(await split(judge([NOTE, "Done."]), NOTE, "Done.", REPLY)).toEqual({
      reply: REPLY,
      notes: `${NOTE}\n\nDone.`,
    });
    const table = "| Dia | Horário |\n|---|---|\n| Segunda | 9h às 18h |";
    const report = [REPLY, table, "Sábado continua fechado."];
    expect((await split(judge([NOTE]), ...report)).reply).toBe(report.join("\n\n"));
    // Only what comes first is a note: after words for the person, all of it is the reply.
    expect((await split(judge([NOTE]), REPLY, NOTE, "Sábado continua fechado.")).notes).toBe("");
  });

  test("goes out whole when the judge isn't sure or can't answer, and a single paragraph is never asked about", async () => {
    const whole = { reply: `${NOTE}\n\n${REPLY}`, notes: "" };
    expect(await split(judge([NOTE], 0.7), NOTE, REPLY)).toEqual(whole);
    expect(await split(undefined, NOTE, REPLY)).toEqual(whole);
    const down = { name: "down", ask: () => Promise.reject(new Error("no answer")) };
    expect(await split(down, NOTE, REPLY)).toEqual(whole);
    const asked = judge([NOTE]);
    expect((await split(asked, NOTE)).reply).toBe(NOTE);
    expect(asked.calls).toEqual([]);
  });
});

/** An agent on the person's computer, on Automático, whose turn ends with `text`, asked from beside a shared page. */
async function closesWith(text: string, page: "act" | "answer") {
  const judged = (kind: string, id: string, _: unknown, question: { instructions: unknown }) => {
    if (kind === "auto_model") return { tier: "medium", effort: "high", page }[id];
    if (kind === "follow_through") return "done";
    if (kind !== "closing_notes") return undefined;
    return (question.instructions as { paragraph: string }).paragraph === NOTE ? "note" : "said";
  };
  f = await setup({ judge: judged });
  const deps = { db: f.db, pubsub: f.pubsub, publicUrl: "https://agentes.chat" };
  const { machineId } = await pairMachine(deps, f.owner.id, f.org.id, {
    name: "MacBook",
    hostname: "mac",
    os: "darwin",
    arch: "arm64",
    version: "0.9.0",
    protocol: MACHINE_PROTOCOL_VERSION,
    workspace: "/Users/w/agentes",
    exec: true,
  });
  await f.db
    .update(schema.agents)
    .set({ machineId, brain: "claude_code", brainModel: "auto", brainEffort: "auto" })
    .where(eq(schema.agents.id, f.agent.id));
  const brain: Brain = {
    kind: "claude_code",
    async *run() {
      yield { type: "done", text };
    },
  };
  const status: MachineStatus = {
    id: machineId,
    orgId: f.org.id,
    name: "MacBook",
    online: true,
    execAllowed: true,
    os: "darwin",
    protocol: MACHINE_PROTOCOL_VERSION,
    executors: { claude: { version: "2.1.353", loggedIn: true }, detectedAt: new Date().toISOString() },
  };
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev muda o horário da loja pra 9h às 18h",
    meta: { pages: [{ url: "https://loja.example.com/horario", title: "Horário", tab: "abc123" }] },
  });
  await drainOutbox(
    f.db,
    createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => brain },
      machines: { status: async () => status },
    }),
  );
  const said = await listMessages(f.db, f.owner.id, f.org.id, f.general.id);
  const steps = await f.db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.kind, "model_call"));
  return { reply: said.at(-1)?.body, narration: steps.map(({ data }) => data.narration) };
}

test("the person gets the reply alone, and the notes are with the run's steps", async () => {
  expect(await closesWith(`${NOTE}\n\n${REPLY}`, "act")).toEqual({ reply: REPLY, narration: [NOTE] });
});

test("a turn that thinks before it writes has no notes: its message is all reply", async () => {
  const { reply } = await closesWith(`${NOTE}\n\n${REPLY}`, "answer");
  expect(reply).toBe(`${NOTE}\n\n${REPLY}`);
});
