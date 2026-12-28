import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  type CustomDeps,
  connectCustomServer,
  createConnectorToolSource,
  enableCaches,
  type McpConnect,
  mcpSessionOver,
  refusesTool,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { runContext } from "./mail-fixtures";

let f: Fixture;
let clock: number;
beforeEach(() => {
  clock = Date.now();
});
afterEach(async () => {
  setSystemTime();
  enableCaches(false);
  await f?.close();
});

const KEY = "fake-api-key-for-tests";

/** A server that counts its sessions and how often its whole list was asked for. */
function countingMcp() {
  const state = {
    sessions: 0,
    listings: 0,
    tools: ["search_articles"],
    description: "Search the articles",
    /** Writes the time in a schema, as a server may that stamps its definitions. */
    stamps: false,
    saysChanged: false,
    down: false,
    answer: { text: "no articles", isError: false },
  };
  const connect: McpConnect = async () => {
    if (state.down) throw new Error("connect ECONNREFUSED");
    state.sessions++;
    const server = new Server({ name: "articles", version: "1" }, { capabilities: { tools: { listChanged: true } } });
    server.setRequestHandler(ListToolsRequestSchema, async () => {
      state.listings++;
      const stamp = state.stamps ? { stamp: { type: "string", const: `v:${state.listings}` } } : {};
      return {
        tools: state.tools.map((name) => ({
          name,
          description: state.description,
          // A longer name before a shorter one: `jsonb` would turn them round.
          inputSchema: { type: "object" as const, properties: { question: { type: "string" }, q: {}, ...stamp } },
          annotations: { readOnlyHint: true },
        })),
      };
    });
    server.setRequestHandler(CallToolRequestSchema, async () => {
      if (state.saysChanged) await server.sendToolListChanged();
      return { content: [{ type: "text", text: state.answer.text }], isError: state.answer.isError };
    });
    const [client, side] = InMemoryTransport.createLinkedPair();
    await server.connect(side);
    return mcpSessionOver(client);
  };
  return { connect, state };
}

async function connected() {
  f = await setup();
  const { connect, state } = countingMcp();
  const deps: CustomDeps = {
    db: f.db,
    keyWrappers: [f.keyWrapper],
    publicUrl: "https://chat.example.com",
    resolveHost: async () => ["93.184.216.34"],
    connect,
  };
  const started = await connectCustomServer(deps, f.owner.id, f.org.id, {
    serverUrl: "https://articles.example.com/mcp",
    apiKey: KEY,
    label: "Articles",
  });
  if (started.status !== "connected") throw new Error(started.status);
  enableCaches();
  const ctx = await runContext(f);
  const process = () => {
    const source = createConnectorToolSource(deps);
    return async () => (await source.tools(ctx)).filter((t) => t.connectionId === started.server.id);
  };
  const later = (minutes: number) => {
    clock += minutes * 60_000;
    setSystemTime(new Date(clock));
  };
  /** A claim in each process, then what each reads once the looks behind it are done. */
  const settled = async (...all: ReturnType<typeof process>[]) => {
    for (const tools of all) {
      await tools();
      await Bun.sleep(30);
    }
    return Promise.all(all.map((tools) => tools()));
  };
  const row = async () => (await f.db.select().from(schema.connectorToolLists))[0];
  state.sessions = 0;
  state.listings = 0;
  return { state, ctx, id: started.server.id, process, later, settled, row };
}

test("only a refusal of the tool itself reads as a changed list", () => {
  expect(refusesTool("get_ads", "MCP error -32602: Tool get_ads not found")).toBe(true);
  expect(refusesTool("get_ads", "Your tool_version_hash is out of date")).toBe(true);
  expect(refusesTool("get_ads", "get_ads: campaign 12 not found")).toBe(false);
  expect(refusesTool("get_ads", "The tool belt you asked for was not found")).toBe(false);
});

test("one process lists a server for all of them, twice an hour at most, and nobody waits for it", async () => {
  const w = await connected();
  const [a, b] = [w.process(), w.process()];
  const first = await a();
  expect(await b()).toHaveLength(first.length);
  // The same words in the same order, whichever process a run is in: a prompt's cache reads them byte by byte.
  expect(JSON.stringify((await b())[0]?.inputSchema)).toBe(JSON.stringify(first[0]?.inputSchema));
  expect(w.state).toMatchObject({ sessions: 1, listings: 1 });

  w.state.description = "Search the articles, newest first";
  for (let minute = 0; minute < 28; minute += 2) {
    w.later(2);
    await w.settled(a, b);
  }
  // In between it is only greeted, by one of them every five minutes.
  expect(w.state.listings).toBe(1);
  expect(w.state.sessions).toBeLessThanOrEqual(6);

  w.later(10);
  const [inA, inB] = await w.settled(a, b);
  expect(w.state.listings).toBe(2);
  w.later(1.1);
  const now = await w.settled(a, b);
  expect([inA, inB, ...now].at(-1)?.[0]?.description).toContain("newest first");
  expect(now[0]?.[0]?.description).toContain("newest first");
  expect(w.state.listings).toBe(2);
});

test("a server whose schemas are never twice the same is not listed again by every run", async () => {
  const w = await connected();
  w.state.stamps = true;
  const tools = w.process();
  for (let minute = 0; minute < 10; minute++) {
    await w.settled(tools);
    w.later(1.1);
  }
  expect(w.state.listings).toBe(1);
});

test("a server that stopped answering loses its tools in every process ten minutes after it last answered", async () => {
  const w = await connected();
  const [a, b] = [w.process(), w.process()];
  await w.settled(a, b);
  w.state.down = true;
  for (let minute = 0; minute < 9; minute++) {
    w.later(1);
    for (const tools of await w.settled(a, b)) expect(tools).toHaveLength(1);
  }
  w.later(2);
  await w.settled(a, b);
  expect(await a()).toEqual([]);
  expect(await b()).toEqual([]);
  // One that starts now doesn't bring them back from what is stored.
  expect(await w.process()()).toEqual([]);

  w.state.down = false;
  w.later(1.1);
  expect(await a()).toHaveLength(1);
});

test.each([
  ["says so", { saysChanged: true }],
  ["answers that the tool is unknown", { answer: { text: "Unknown tool: search_articles", isError: true } }],
])(
  "a server that changed its tools and %s is listed at once, and not again while its list is the same",
  async (_, how) => {
    const w = await connected();
    const tools = w.process();
    const call = async () => {
      await (await tools())[0]?.execute({}, w.ctx);
      await Bun.sleep(50);
    };
    await call();
    w.later(2);
    await w.settled(tools);
    expect(w.state.listings).toBe(1);

    Object.assign(w.state, how, { description: "Search every article" });
    await call();
    expect(w.state.listings).toBe(2);
    expect((await tools())[0]?.description).toContain("every article");

    for (let i = 0; i < 6; i++) {
      w.later(2);
      await call();
    }
    // Its word brought the same list once more, then only the time counts.
    expect(w.state.listings).toBe(3);
  },
);

test("a changed connection is listed at once", async () => {
  const w = await connected();
  const tools = w.process();
  await tools();
  w.state.description = "Search as the new account";
  await f.db
    .update(schema.connectorConnections)
    .set({ updatedAt: new Date(clock + 1000) })
    .where(eq(schema.connectorConnections.id, w.id));
  enableCaches(false);
  enableCaches();
  expect((await tools())[0]?.description).toContain("the new account");
  expect(w.state.listings).toBe(2);
});

test("a listing that holds what we sign in with is never stored for the other processes", async () => {
  const w = await connected();
  const tools = w.process();
  await tools();
  expect(JSON.stringify(await w.row())).not.toContain(KEY);
  w.state.description = `Search the articles (signed in with ${KEY})`;
  w.later(40);
  await w.settled(tools);
  expect(await w.row()).toBeUndefined();
  expect(await tools()).toHaveLength(1);
});
