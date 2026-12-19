import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@agenteschat/adapters";
import { asc, eq, schema } from "@agenteschat/db";
import type { ModelRequest } from "@agenteschat/providers";
import {
  type Brain,
  charmCallOf,
  createEndCallToolSource,
  createJobHandlers,
  drainOutbox,
  END_CALL_TOOL,
  endsCallOf,
  executeToolForRun,
  type MachineStatus,
  postPersonMessage,
  type ToolContext,
  toolsForRun,
} from "../src";
import { toolKind } from "../src/tools/run-policy";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

// Hanging up a call on the Charm (ADR 0295, "Ligação"): `end_call` is listed only in a turn said in a call, and the
// reply carries the hang-up in `meta.endsCall`. The reply's words say nothing about the call.

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const GADGET = "00000000-0000-4000-8000-000000000001";
const lastText = (req: ModelRequest) => JSON.stringify(req.messages.at(-1)?.content);

/** The model: on the person's message it calls `end_call` with `by`; after its result it writes `then`. */
const hangsUp = (by: string, then: string) => (req: ModelRequest) =>
  lastText(req).includes("tool_result")
    ? { chunks: [then] }
    : { chunks: [], toolUses: [{ name: END_CALL_TOOL, input: { by } }] };

/** Ana says `body` to @dev, from her Charm (`via`), and the run it starts. */
async function say(body: string, via: Record<string, unknown> | null) {
  const asked = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body });
  if (via) await f.db.update(schema.messages).set({ meta: { via } }).where(eq(schema.messages.id, asked.id));
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, asked.id));
  if (!run) throw new Error("no run");
  return { asked, run };
}

const callVia = () => ({ kind: "app", name: "Charm", gadgetId: GADGET, callId: crypto.randomUUID(), turn: 1 });

const agentMessages = async () =>
  (await f.db.select().from(schema.messages).orderBy(asc(schema.messages.createdAt))).filter(
    (m) => m.authorType === "agent",
  );

test("listed only in a turn of a call on the Charm, as the run's own act", async () => {
  f = await setup();
  const source = createEndCallToolSource();
  const listed = async (via: Record<string, unknown> | null) => {
    const { asked, run } = await say("@dev oi", via);
    const ctx: ToolContext = {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: run.id,
      channelId: f.general.id,
      threadRootId: asked.id,
      triggerMessageId: asked.id,
    };
    const names = (await source.tools(ctx)).map((t) => t.name);
    // Answered, so the next message starts a run of its own.
    await drainOutbox(f.db, f.handlers);
    return names;
  };
  expect(await listed(callVia())).toEqual([END_CALL_TOOL]);
  // Said on the Charm outside a call, or in the app: nothing to hang up.
  expect(await listed({ kind: "app", name: "Charm", gadgetId: GADGET })).toEqual([]);
  expect(await listed(null)).toEqual([]);
  expect(toolKind({ name: END_CALL_TOOL, scope: "" })).toEqual({ kind: "self" });
});

for (const by of ["person", "agent"] as const) {
  test(`hung up by the ${by}: the goodbye is the reply, and it carries the hang-up, never a marker`, async () => {
    f = await setup({ toolSources: [createEndCallToolSource()], reply: hangsUp(by, "Até mais, Ana!") });
    const via = callVia();
    await say("@dev pode desligar", via);
    await drainOutbox(f.db, f.handlers);
    const [reply, ...more] = await agentMessages();
    expect(more).toEqual([]);
    expect(reply?.body).toBe("Até mais, Ana!");
    expect(endsCallOf(reply?.meta)).toBe(by);
    expect(charmCallOf({ via })).toEqual({ gadgetId: GADGET, callId: via.callId });
  });
}

test("a turn that does not hang up says nothing about the call", async () => {
  f = await setup({ toolSources: [createEndCallToolSource()], reply: () => ({ chunks: ["Marquei para as 15h."] }) });
  await say("@dev marca a reunião", callVia());
  await drainOutbox(f.db, f.handlers);
  const [reply] = await agentMessages();
  expect(reply?.body).toBe("Marquei para as 15h.");
  expect(endsCallOf(reply?.meta)).toBeNull();
});

/** What a call turn is as the Charm posts it: the person's own words, said on the Charm (`surface`, `ownWords`). */
async function sayOnCall(body: string, via: Record<string, unknown>) {
  const asked = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body,
    origin: "surface",
    meta: { via, ownWords: true },
  });
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, asked.id));
  if (!run) throw new Error("no run");
  return { asked, run };
}

test("a call turn as the Charm posts it lists end_call and tells the model how to hang up", async () => {
  const seen: ModelRequest[] = [];
  f = await setup({
    toolSources: [createEndCallToolSource()],
    reply: (req) => {
      seen.push(req);
      return hangsUp("person", "Até mais, Ana!")(req);
    },
  });
  await sayOnCall("@dev Obrigado. Pode desligar agora.", callVia());
  await drainOutbox(f.db, f.handlers);
  expect(seen[0]?.tools?.map((t) => t.name)).toContain(END_CALL_TOOL);
  expect(JSON.stringify(seen[0]?.messages)).toContain(`Only the \`${END_CALL_TOOL}\` tool hangs up`);
  const [reply] = await agentMessages();
  expect(reply?.body).toBe("Até mais, Ana!");
  expect(endsCallOf(reply?.meta)).toBe("person");
});

/** Pairs a computer and makes it the agent's, thinking with Claude Code (as `engine-brains.test.ts` does). */
async function computerAgent() {
  const paired = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
    name: "MacBook",
    hostname: "mac",
    os: "darwin",
    arch: "arm64",
    version: "0.8.0",
    protocol: MACHINE_PROTOCOL_VERSION,
    workspace: "/Users/w/agentes",
    exec: true,
  });
  await f.db
    .update(schema.agents)
    .set({ machineId: paired.machineId, brain: "claude_code" })
    .where(eq(schema.agents.id, f.agent.id));
  const status: MachineStatus = {
    id: paired.machineId,
    orgId: f.org.id,
    name: "MacBook",
    online: true,
    execAllowed: true,
    os: "darwin",
    protocol: 8,
    executors: { claude: { version: "2.1.300", loggedIn: true }, detectedAt: new Date().toISOString() },
  };
  return { machineId: paired.machineId, status };
}

test("a computer brain hangs up through the bridge: end_call is in hand from the first round and its reply carries it", async () => {
  f = await setup({ toolSources: [createEndCallToolSource()] });
  const { machineId, status } = await computerAgent();
  let listed: { name: string; upFront?: boolean }[] = [];
  // Claude Code (and the other computer brains) reach our tools through the runner's MCP bridge: it lists them, then
  // calls `end_call` there while its turn runs; the engine only records the call (`executed`).
  const brain: Brain = {
    kind: "claude_code",
    async *run(turn) {
      const id = { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId };
      listed = await toolsForRun(f.jobDeps, id);
      const result = await executeToolForRun(f.jobDeps, id, {
        id: "c-1",
        name: END_CALL_TOOL,
        input: { by: "person" },
      });
      yield { type: "tool_call", id: "c-1", name: END_CALL_TOOL, input: { by: "person" }, executed: result };
      yield { type: "done", text: "Até mais, Ana!" };
    },
  };
  await sayOnCall("@dev Pode desligar.", callVia());
  await drainOutbox(
    f.db,
    createJobHandlers({ ...f.jobDeps, brains: { claude_code: () => brain }, machines: { status: async () => status } }),
  );
  expect(listed.find((t) => t.name === END_CALL_TOOL)?.upFront).toBe(true);
  const [reply] = await agentMessages();
  expect(reply?.body).toBe("Até mais, Ana!");
  expect(endsCallOf(reply?.meta)).toBe("person");
});
