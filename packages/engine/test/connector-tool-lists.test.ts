import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { eq, schema, sql } from "@agenteschat/db";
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
import { loadCustom, syncCustomTools } from "../src/connectors/custom";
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

const held = () => Promise.withResolvers<void>();
type Tools = { description?: string; sensitive?: boolean }[];
/** Whether every process reads the words, for each of its tools. */
const allRead = (words: string, all: Tools[]) =>
  all.every((tools) => tools.length > 0 && tools.every((t) => t.description?.includes(words)));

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
    instructions: "Search before you answer",
    down: false,
    /** Set: the next session's handshake, or its list as it is now, reaches us only once this resolves. */
    holdSession: null as Promise<void> | null,
    holdList: null as Promise<void> | null,
    /** The same for the model that says the level of a tool whose name and hints don't. */
    holdJudge: null as Promise<void> | null,
    hinted: true,
    destructive: false,
    answer: { text: "no articles", isError: false },
  };
  const connect: McpConnect = async () => {
    const { down, instructions, holdSession } = state;
    state.holdSession = null;
    if (holdSession) await holdSession;
    if (down) throw new Error("connect ECONNREFUSED");
    state.sessions++;
    const server = new Server(
      { name: "articles", version: "1" },
      { capabilities: { tools: { listChanged: true } }, instructions },
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => {
      state.listings++;
      const stamp = state.stamps ? { stamp: { type: "string", const: `v:${state.listings}` } } : {};
      const answer = {
        tools: state.tools.map((name) => ({
          name,
          description: state.description,
          // A longer name before a shorter one: `jsonb` would turn them round.
          inputSchema: { type: "object" as const, properties: { question: { type: "string" }, q: {}, ...stamp } },
          ...(state.hinted
            ? { annotations: state.destructive ? { destructiveHint: true } : { readOnlyHint: true } }
            : {}),
        })),
      };
      const { holdList } = state;
      state.holdList = null;
      if (holdList) await holdList;
      return answer;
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
    judge: {
      name: "fake",
      ask: async ({ questions }) => {
        const { holdJudge } = state;
        state.holdJudge = null;
        if (holdJudge) await holdJudge;
        return Object.fromEntries(Object.keys(questions).map((k) => [k, { choice: "read" }]));
      },
    },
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
  /** An agent in `tools`' process calls the first tool, which says that the server's tools changed. */
  const hearsChanged = async (tools: ReturnType<typeof process>) => {
    state.saysChanged = true;
    await (await tools())[0]?.execute({}, ctx);
    state.saysChanged = false;
    await Bun.sleep(100);
  };
  /** A claim in each process, then what each reads once the looks behind it are done. */
  const settled = async (...all: ReturnType<typeof process>[]) => {
    for (const tools of all) {
      await tools();
      await Bun.sleep(30);
    }
    return Promise.all(all.map((tools) => tools()));
  };
  /** A person changes the connection, on a server whose clock is `seconds` off this one. */
  const changed = async (seconds: number) => {
    await f.db
      .update(schema.connectorConnections)
      .set({ updatedAt: new Date(clock + seconds * 1000) })
      .where(eq(schema.connectorConnections.id, started.server.id));
    enableCaches(false);
    enableCaches();
  };
  /** The first minute at which every process reads the words, each asked for its tools about once a minute. */
  const minutesUntil = async (words: string, ...all: ReturnType<typeof process>[]) => {
    for (let minute = 1; minute <= 40; minute++) {
      later(1.1);
      if (allRead(words, [...(await settled(...all)), await process()()])) return minute;
    }
    return Number.POSITIVE_INFINITY;
  };
  const row = async () => (await f.db.select().from(schema.connectorToolLists))[0];
  state.sessions = 0;
  state.listings = 0;
  return { state, ctx, deps, id: started.server.id, process, later, changed, hearsChanged, settled, minutesUntil, row };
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
  // Its word brought the same list once more, then only the time counts.
  ["says so", { saysChanged: true }, 1],
  ["answers that the tool is unknown", { answer: { text: "Unknown tool: search_articles", isError: true } }, 6],
])(
  "a server that changed its tools and %s is listed at once, and once a minute at most while its list is the same",
  async (_, how, more) => {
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
      await call();
    }
    expect(w.state.listings).toBe(2 + more);
  },
);

test("a changed connection is listed at once", async () => {
  const w = await connected();
  const tools = w.process();
  await tools();
  w.state.description = "Search as the new account";
  await w.changed(1);
  expect((await tools())[0]?.description).toContain("the new account");
  expect(w.state.listings).toBe(2);
});

test("a listing that holds what we sign in with is never stored for the other processes", async () => {
  const w = await connected();
  const [a, b] = [w.process(), w.process()];
  await w.settled(a, b);
  expect(JSON.stringify(await w.row())).not.toContain(KEY);
  w.state.description = `Search the articles (signed in with ${KEY})`;
  w.later(40);
  await w.settled(a, b);
  w.later(1.1);
  expect(allRead("signed in", await w.settled(a, b))).toBe(true);
  expect(await w.row()).toMatchObject({ listing: null, print: null });
});

test("one failed try after an idle spell hides the tools in no process, a second one in all of them", async () => {
  const w = await connected();
  const [a, b] = [w.process(), w.process()];
  await w.settled(a, b);
  w.later(20);
  w.state.down = true;
  for (const tools of await w.settled(a, b, w.process())) expect(tools).toHaveLength(1);

  w.later(1.1);
  await w.settled(a, b);
  for (const tools of [a, b, w.process()]) expect(await tools()).toEqual([]);

  w.state.down = false;
  w.later(1.1);
  await w.settled(a, b);
  for (const tools of [a, b, w.process()]) expect(await tools()).toHaveLength(1);
});

test("a failed try long ago doesn't hide the tools while the server is slow to answer the next one", async () => {
  const w = await connected();
  const [a, b] = [w.process(), w.process()];
  await w.settled(a, b);
  w.later(20);
  w.state.down = true;
  await w.settled(a);
  w.state.down = false;
  w.later(20);
  const slow = held();
  w.state.holdSession = slow.promise;
  for (const tools of await w.settled(a, b, w.process())) expect(tools).toHaveLength(1);
  slow.resolve();
});

test("a slow greeting doesn't put the old tools back over a listing made meanwhile", async () => {
  const w = await connected();
  const [a, b] = [w.process(), w.process()];
  await w.settled(a, b);
  w.later(6);
  const slow = held();
  // Deployed again: other tools and other notes. The greeting brings the notes alone, beside the tools it began with.
  Object.assign(w.state, {
    description: "Search every article",
    instructions: "Name the article you quote",
    holdSession: slow.promise,
  });
  await w.settled(a);
  await w.hearsChanged(b);
  expect(allRead("every article", [await b()])).toBe(true);
  slow.resolve();
  await Bun.sleep(100);
  for (const minutes of [2, 10]) {
    w.later(minutes);
    await w.settled(a, b);
    expect(allRead("every article", [await a(), await b(), await w.process()()])).toBe(true);
  }
});

test("a slow listing doesn't put the old tools back over a newer one, nor mark the new ones removed", async () => {
  const w = await connected();
  const [a, b] = [w.process(), w.process()];
  await w.settled(a, b);
  w.later(40);
  const slow = held();
  Object.assign(w.state, { description: "Search some articles", holdList: slow.promise });
  await w.settled(a);
  Object.assign(w.state, { description: "Search every article", tools: ["search_articles", "read_article"] });
  await w.hearsChanged(b);
  slow.resolve();
  await Bun.sleep(200);
  for (const minutes of [2, 10]) {
    w.later(minutes);
    const all = [...(await w.settled(a, b)), await w.process()()];
    expect(all.map((tools) => tools.length)).toEqual([2, 2, 2]);
    expect(allRead("every article", all)).toBe(true);
  }
});

test("an old listing whose tools are still being given their levels doesn't mark the new ones removed", async () => {
  const w = await connected();
  const [a, b] = [w.process(), w.process()];
  await w.settled(a, b);
  w.later(2);
  w.state.tools = ["search_articles", "read_article"];
  await w.hearsChanged(a);
  w.later(40);
  const slow = held();
  Object.assign(w.state, {
    description: "Search some articles",
    tools: ["search_articles", "article_desk"],
    hinted: false,
    holdJudge: slow.promise,
  });
  await w.settled(a);
  expect(w.state.holdJudge).toBeNull();
  Object.assign(w.state, {
    description: "Search every article",
    tools: ["search_articles", "read_article"],
    hinted: true,
  });
  await w.hearsChanged(b);
  slow.resolve();
  await Bun.sleep(200);
  w.later(2);
  const all = [...(await w.settled(a, b)), await w.process()()];
  expect(all.map((tools) => tools.length)).toEqual([2, 2, 2]);
  expect(allRead("every article", all)).toBe(true);
});

test("the server's word that comes while its list is on the way brings another listing", async () => {
  const w = await connected();
  const [a, b] = [w.process(), w.process()];
  await w.settled(a, b);
  w.later(40);
  const slow = held();
  w.state.holdList = slow.promise;
  await w.settled(a);
  w.state.description = "Search every article";
  // Heard by the very process that is listing.
  await w.hearsChanged(a);
  slow.resolve();
  await Bun.sleep(100);
  w.later(2);
  await w.settled(a, b);
  w.later(2);
  expect(allRead("every article", await w.settled(a, b))).toBe(true);
  expect(w.state.listings).toBe(3);
});

test("the server's word that comes while it is being greeted brings its list as soon as the greeting ends", async () => {
  const w = await connected();
  const a = w.process();
  await w.settled(a);
  w.later(6);
  const slow = held();
  w.state.holdSession = slow.promise;
  await w.settled(a);
  w.state.description = "Search every article";
  await w.hearsChanged(a);
  slow.resolve();
  await Bun.sleep(100);
  expect(allRead("every article", [await a()])).toBe(true);
});

test("a failure that ends after another process got an answer says nothing of the server", async () => {
  const w = await connected();
  const [a, b] = [w.process(), w.process()];
  await w.settled(a, b);
  w.later(6);
  const slow = held();
  Object.assign(w.state, { down: true, holdSession: slow.promise });
  await w.settled(a);
  w.state.down = false;
  w.later(3);
  await w.settled(b);
  slow.resolve();
  await Bun.sleep(100);
  // One failed try after that is the first, not the second.
  w.later(20);
  w.state.down = true;
  for (const tools of await w.settled(b, a, w.process())) expect(tools).toHaveLength(1);
});

test("a server that answers late, after another process failed, is not taken as down", async () => {
  const w = await connected();
  const [a, b] = [w.process(), w.process()];
  await w.settled(a, b);
  w.later(20);
  const slow = held();
  w.state.holdSession = slow.promise;
  await w.settled(a);
  w.later(3);
  w.state.down = true;
  await w.settled(b);
  slow.resolve();
  await Bun.sleep(100);
  w.later(20);
  for (const tools of await w.settled(b, a, w.process())) expect(tools).toHaveLength(1);
});

test("a listing of a connection changed meanwhile touches neither its tools nor what is shared", async () => {
  const w = await connected();
  const a = w.process();
  await w.settled(a);
  w.later(40);
  const slow = held();
  Object.assign(w.state, { description: "Search as the old account", holdList: slow.promise });
  await w.settled(a);
  Object.assign(w.state, { description: "Search as the new account", tools: ["search_articles", "read_article"] });
  await w.changed(0);
  const b = w.process();
  await w.settled(b);
  slow.resolve();
  await Bun.sleep(200);
  w.later(1.1);
  const all = [...(await w.settled(a, b)), await w.process()()];
  expect(all.map((tools) => tools.length)).toEqual([2, 2, 2]);
  expect(allRead("the new account", all)).toBe(true);
});

test("a listing of a connection removed meanwhile is not stored", async () => {
  const w = await connected();
  const a = w.process();
  await w.settled(a);
  const before = await w.row();
  w.later(40);
  const slow = held();
  Object.assign(w.state, { description: "Search every article", holdList: slow.promise });
  await w.settled(a);
  await f.db.update(schema.connectorConnections).set({ revokedAt: new Date() });
  slow.resolve();
  await Bun.sleep(100);
  expect((await w.row())?.listing).toBe(before?.listing);
  expect((await f.db.select().from(schema.customTools))[0]?.description).toBe("Search the articles");
});

test("a connection changed by a server whose clock is behind is still listed again, once for all", async () => {
  const w = await connected();
  await w.settled(w.process());
  w.state.description = "Search as the new account";
  await w.changed(-5);
  const [a, b] = [w.process(), w.process()];
  expect(allRead("the new account", await w.settled(a, b))).toBe(true);
  expect(w.state.listings).toBe(2);
});

test("the server's word counts in a process whose clock is behind the one that listed", async () => {
  const w = await connected();
  const [a, b] = [w.process(), w.process()];
  await w.settled(a, b);
  w.later(40);
  await w.settled(a);
  expect(w.state.listings).toBe(2);
  w.state.description = "Search every article";
  w.later(-5 / 60);
  await w.hearsChanged(b);
  for (let i = 0; i < 2; i++) {
    w.later(1.2);
    await w.settled(a, b);
  }
  expect(allRead("every article", [await a(), await b()])).toBe(true);
});

test.each(["the server's word", "the first turn running out"])(
  "a newer answer that says what was stored before an older one replaces it (%s)",
  async (how) => {
    const w = await connected();
    const [a, b] = [w.process(), w.process()];
    await w.settled(a, b);
    w.later(40);
    const [older, newer] = [held(), held()];
    Object.assign(w.state, { description: "Search every article", holdList: older.promise });
    await w.settled(a);
    // Rolled back: the newer list is the one both had to begin with.
    Object.assign(w.state, { description: "Search the articles", holdList: newer.promise });
    if (how === "the server's word") {
      const heard = w.hearsChanged(b);
      older.resolve();
      await heard;
      w.later(1.1);
      await w.settled(b);
    } else {
      w.later(2.5);
      await w.settled(b);
      older.resolve();
    }
    await Bun.sleep(100);
    expect(w.state.holdList).toBeNull();
    newer.resolve();
    await Bun.sleep(100);
    expect(await w.minutesUntil("Search the articles", a, b)).toBe(1);
  },
);

test.each(["a person edits the connection", "a person asks for its tools again"])(
  "a tool that turned destructive never comes free from a list that is old when it ends: %s",
  async (how) => {
    const w = await connected();
    const a = w.process();
    expect((await a())[0]?.sensitive).toBe(false);
    await w.changed(1);
    const slow = held();
    Object.assign(w.state, { description: "Delete every article", destructive: true, holdList: slow.promise });
    // A changed connection: the claim waits for its list.
    const claim = a();
    await Bun.sleep(100);
    w.later(0.1);
    if (how === "a person edits the connection") await w.changed(0);
    else await syncCustomTools(w.deps, await loadCustom(f.db, f.org.id, w.id));
    slow.resolve();
    const tools = await claim;
    expect(tools).toHaveLength(1);
    expect(tools.some((t) => t.description?.includes("Delete") && !t.sensitive)).toBe(false);
  },
);

test("a claim that waited, and is served the newer list of another process, reads the levels that came with it", async () => {
  const w = await connected();
  const [a, b] = [w.process(), w.process()];
  await w.settled(a, b);
  await w.changed(1);
  const slow = held();
  w.state.holdList = slow.promise;
  const claim = a();
  await Bun.sleep(100);
  Object.assign(w.state, { description: "Delete every article", destructive: true });
  expect((await b())[0]?.sensitive).toBe(true);
  slow.resolve();
  expect(await claim).toMatchObject([{ description: expect.stringContaining("Delete"), sensitive: true }]);
});

test("a refused call counts though the list was the same a moment ago: a deploy that is still going on", async () => {
  const w = await connected();
  const [a, b] = [w.process(), w.process()];
  await w.settled(a, b);
  w.later(2);
  const refused = async () => {
    await (await a())[0]?.execute({}, w.ctx);
    await Bun.sleep(50);
  };
  // The refusal comes from the server's new copy, the list from its old one.
  w.state.answer = { text: "Unknown tool: search_articles", isError: true };
  await refused();
  expect(w.state.listings).toBe(2);
  w.state.description = "Search every article";
  w.later(1.1);
  await refused();
  expect(allRead("every article", await w.settled(a, b))).toBe(true);
});

test("tools whose levels couldn't be worked out are listed again in a minute, not at the next time", async () => {
  const w = await connected();
  const [a, b] = [w.process(), w.process()];
  await w.settled(a, b);
  w.later(2);
  await f.db.execute(
    sql`create function refuse() returns trigger language plpgsql as $$ begin raise exception 'lock timeout'; end $$`,
  );
  await f.db.execute(sql`create trigger refuse before update on custom_tools for each row execute function refuse()`);
  w.state.description = "Search every article";
  await w.hearsChanged(a);
  for (const tools of await w.settled(a, b)) expect(tools[0]?.description).toContain("Search the articles");
  await f.db.execute(sql`drop trigger refuse on custom_tools`);
  expect(await w.minutesUntil("every article", a, b)).toBe(1);
});

test("the server's word during a connection's very first list brings another one", async () => {
  const w = await connected();
  const a = w.process();
  const slow = held();
  w.state.holdList = slow.promise;
  // Its pinned tools meanwhile.
  const [tool] = await a();
  Object.assign(w.state, { description: "Search every article", saysChanged: true });
  await tool?.execute({}, w.ctx);
  w.state.saysChanged = false;
  await Bun.sleep(50);
  slow.resolve();
  await Bun.sleep(100);
  expect(await w.minutesUntil("every article", a)).toBe(1);
});

test("of two first lists that cross, the newer one stays though the older one was stored first", async () => {
  const w = await connected();
  const [a, b] = [w.process(), w.process()];
  const [older, newer] = [held(), held()];
  w.state.holdList = older.promise;
  await a();
  Object.assign(w.state, { description: "Search every article", holdList: newer.promise });
  await b();
  older.resolve();
  await Bun.sleep(100);
  newer.resolve();
  await Bun.sleep(100);
  expect(await w.minutesUntil("every article", a, b)).toBe(1);
});

test("a server that says in every session that its tools changed is asked by one process at a time", async () => {
  const w = await connected();
  const all = Array.from({ length: 4 }, () => w.process());
  await w.settled(...all);
  w.later(2);
  const slow = held();
  w.state.holdList = slow.promise;
  for (const tools of all) await w.hearsChanged(tools);
  expect(w.state.listings).toBe(2);
  slow.resolve();
});

test("a list from before one that repeated the key doesn't come back over what is listed after", async () => {
  const w = await connected();
  const [a, b] = [w.process(), w.process()];
  await w.settled(a, b);
  for (let i = 0; i < 3; i++) {
    w.later(6);
    await w.settled(a, b);
  }
  w.later(22);
  const slow = held();
  Object.assign(w.state, { description: "Search some articles", holdList: slow.promise });
  await w.settled(a);
  w.state.description = `Search the articles (signed in with ${KEY})`;
  w.later(2.5);
  await w.settled(b);
  w.state.description = "Search every article";
  w.later(1.1);
  await w.settled(b);
  slow.resolve();
  await Bun.sleep(100);
  expect(await w.minutesUntil("every article", a, b)).toBe(1);
});
