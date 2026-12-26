import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { connect, createServer, type Server, type Socket } from "node:net";
import { gzipSync } from "node:zlib";
import { type MachineRequest, parseStreamControl } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  type AppRoad,
  type ClaimedStream,
  createAppRoad,
  headersToApp,
  locationFromApp,
  messagesFit,
  newAppName,
  type ShownApp,
  setShownApps,
} from "../src";
import { claimed, createBudget, end, newLeg } from "../src/legs";
import { type Fixture, setup } from "./fixtures";
import { connectedComputer } from "./machine-fixtures";
import { until } from "./stream-fixtures";

/**
 * The way to an agent's app (ADR 0344) with real sockets and real programs. The test plays the computer alone: it
 * connects to the app on this machine and joins it to the data socket it was asked for.
 */

let f: Fixture;
let road: AppRoad;
let machineId: string;
const servers: { stop(force?: boolean): unknown }[] = [];
const dials: MachineRequest[] = [];

beforeEach(async () => {
  f = await setup({ machines: true });
  ({
    paired: { machineId },
  } = await connectedComputer(f, { hello: { mode: "system", executors: {} } }));
  setShownApps({ host: "files.example.com", orgs: [f.org.id] });
  road = createAppRoad({ db: f.db, hub: { call: dial as never } });
});
afterEach(async () => {
  road.stop();
  setShownApps(null);
  for (const s of servers.splice(0)) s.stop(true);
  dials.length = 0;
  await f.machineHub?.stop();
  await f.close();
});

async function dial(on: string, request: Extract<MachineRequest, { op: "app.dial" }>) {
  dials.push(request);
  const app = connect(request.port, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    app.once("connect", () => resolve());
    app.once("error", reject);
  });
  let side: ClaimedStream | null = null;
  side = road.claim({ type: "stream.hello", token: "agm_unused", streamId: request.streamId }, on, {
    send: (data) => {
      if (typeof data !== "string") app.write(data);
      else if (parseStreamControl(data)?.type === "pause") app.pause();
      else app.resume();
    },
    close: () => app.end(),
    buffered: () => app.writableLength,
  });
  if (!side) {
    app.destroy();
    throw new Error("nobody waits for this stream");
  }
  app.on("data", (bytes: Buffer) => side.data(new Uint8Array(bytes)));
  app.on("error", () => app.destroy());
  app.on("close", () => side.closed());
  return { connected: true };
}

const serve = (fetch: Parameters<typeof Bun.serve>[0]["fetch"], more: object = {}) => {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch, ...more } as never);
  servers.push(server);
  return server.port as number;
};

async function shown(port: number, values: Partial<typeof schema.shownApps.$inferInsert> = {}): Promise<ShownApp> {
  const [app] = await f.db
    .insert(schema.shownApps)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      machineId,
      channelId: f.general.id,
      name: newAppName(),
      title: "Sales board",
      port,
      start: "bun server.ts",
      ...values,
    })
    .returning();
  return app as ShownApp;
}

/** The first message's size, or that the connection was cut before one came whole. */
const first = async (app: ShownApp) => {
  const ws = await road.socket(app, "/", new Headers());
  ws.binaryType = "arraybuffer";
  return new Promise<number | "cut">((resolve) => {
    ws.onmessage = (e) => {
      resolve((e.data as ArrayBuffer).byteLength);
      ws.close();
    };
    ws.onclose = () => resolve("cut");
  });
};

test("a request as the app gets it: its own localhost address, nobody's IP, our cookie left out; its answer whole", async () => {
  const port = serve(async (req) =>
    Response.json({
      url: req.url,
      method: req.method,
      body: await req.text(),
      headers: Object.fromEntries(req.headers),
    }),
  );
  const app = await shown(port);
  const answer = await road.fetch(app, "/save?month=3", {
    method: "POST",
    body: "x".repeat(300_000),
    headers: new Headers({
      host: `${app.name}.files.example.com`,
      origin: `https://${app.name}.files.example.com`,
      referer: `https://${app.name}.files.example.com/form`,
      cookie: "sid=1; __Host-agentes-app=ours; theme=dark",
      forwarded: "for=203.0.113.9",
      "x-forwarded-for": "203.0.113.9",
      "x-forwarded-host": "chat.example.com",
      "x-real-ip": "203.0.113.9",
      "cf-connecting-ip": "203.0.113.9",
      "true-client-ip": "203.0.113.9",
      "content-type": "text/plain",
      "accept-encoding": "br",
    }),
  });
  const got = (await answer.json()) as { url: string; method: string; body: string; headers: Record<string, string> };
  expect(got).toMatchObject({ url: `http://localhost:${port}/save?month=3`, method: "POST" });
  expect(got.body).toHaveLength(300_000);
  const { connection, accept, "user-agent": agent, "content-length": length, ...headers } = got.headers;
  expect(headers).toEqual({
    host: `localhost:${port}`,
    origin: `http://localhost:${port}`,
    referer: `https://${app.name}.files.example.com/form`,
    cookie: "sid=1; theme=dark",
    "x-forwarded-for": "192.0.2.1",
    "content-type": "text/plain",
    "accept-encoding": "br",
  });
  expect(dials).toMatchObject([{ op: "app.dial", app: app.id, port, agent: { id: f.agent.id } }]);
});

test("a request with no cookie but ours reaches the app with none, and one with no origin gets none", () => {
  const to = headersToApp(new Headers({ cookie: "__Host-agentes-app=ours" }), 3000);
  expect(Object.fromEntries(to)).toEqual({ host: "localhost:3000", "x-forwarded-for": "192.0.2.1" });
});

test("the visitor's address never reaches the app, whatever the proxy in front calls it", () => {
  const says = [
    ..."forwarded x-forwarded-for x-original-forwarded-for x-vercel-forwarded-for x-real-ip x-client-ip".split(" "),
    ..."true-client-ip fly-client-ip fastly-client-ip x-cluster-client-ip do-connecting-ip cf-connecting-ip".split(" "),
    ..."x-azure-clientip x-azure-socketip x-appengine-user-ip x-envoy-external-address x-remote-addr".split(" "),
    "cloudfront-viewer-address",
  ];
  const kept = { "x-tooltip": "a", "x-zip": "b", "x-address": "c", "x-client": "d" };
  const from = new Headers({ ...kept, ...Object.fromEntries(says.map((name) => [name, "203.0.113.9"])) });
  expect(Object.fromEntries(headersToApp(from, 3000))).toEqual({
    ...kept,
    host: "localhost:3000",
    "x-forwarded-for": "192.0.2.1",
  });
});

test("an app that redirects to an address only this server reaches: never followed, the visitor gets the redirect", async () => {
  let inner = 0;
  const secret = serve(() => {
    inner++;
    return new Response("inside");
  });
  const port = serve(() => new Response(null, { status: 302, headers: { location: `http://127.0.0.1:${secret}/x` } }));
  const answer = await road.fetch(await shown(port), "/", { headers: new Headers() });
  expect(answer.status).toBe(302);
  expect(answer.headers.get("location")).toBe(`http://127.0.0.1:${secret}/x`);
  expect(await answer.text()).toBe("");
  expect(inner).toBe(0);
});

test("an app that answers a small compressed body that unpacks to a huge one: passed as it came", async () => {
  const bomb = gzipSync(Buffer.alloc(20_000_000));
  const port = serve(() => new Response(bomb, { headers: { "content-encoding": "gzip" } }));
  const answer = await road.fetch(await shown(port), "/", { headers: new Headers({ "accept-encoding": "gzip" }) });
  expect(answer.headers.get("content-encoding")).toBe("gzip");
  expect(Buffer.from(await answer.arrayBuffer()).equals(bomb)).toBe(true);
});

test("the app's own address in a redirect is written back as the one people reach it at; any other stays", async () => {
  const port = serve((req) => Response.redirect(`http://${req.headers.get("host")}/done?x=1`, 303));
  const app = await shown(port);
  const answer = await road.fetch(app, "/", { headers: new Headers() });
  expect(answer.headers.get("location")).toBe(`https://${app.name}.files.example.com/done?x=1`);
  const back = (location: string) => locationFromApp(location, 3000, "https://a.files.example.com");
  expect(back("http://127.0.0.1:3000")).toBe("https://a.files.example.com");
  expect(back("http://[::1]:3000/x")).toBe("https://a.files.example.com/x");
  for (const other of ["/done", "http://localhost:30001/", "http://localhost/", "http://localhost:3000.example.com/"])
    expect(back(other)).toBe(other);
});

test("a WebSocket: the app's own origin, the protocol both ways, and nothing compressed", async () => {
  const port = serve(
    (req, server) =>
      server.upgrade(req, { data: Object.fromEntries(req.headers) } as never)
        ? undefined
        : new Response("no", { status: 400 }),
    {
      websocket: {
        perMessageDeflate: true,
        open: (ws: { send(s: string): void; data: unknown }) => void ws.send(JSON.stringify(ws.data)),
        message: (ws: { send(s: unknown): void }, m: unknown) => void ws.send(m),
      },
    },
  );
  const app = await shown(port);
  const headers = new Headers({ origin: `https://${app.name}.files.example.com`, "x-real-ip": "203.0.113.9" });
  const ws = await road.socket(app, "/hmr:1?token=a", headers, ["vite-hmr"]);
  const heard: string[] = [];
  ws.onmessage = (e) => void heard.push(String(e.data));
  await until(() => heard.length === 1, "the first frame");
  const got = JSON.parse(heard[0] as string);
  expect(got).toMatchObject({ host: `localhost:${port}`, origin: `http://localhost:${port}` });
  expect(got["sec-websocket-extensions"]).toBeUndefined();
  expect(got["x-real-ip"]).toBeUndefined();
  expect(ws.protocol).toBe("vite-hmr");
  ws.send("ping");
  await until(() => heard[1] === "ping", "the echo");
  ws.close();
});

test("a WebSocket message past 16 MB cuts the connection before it fills this process's memory; a big one passes", async () => {
  let size = 0;
  const port = serve(
    (req, server) =>
      server.upgrade(req, { data: undefined } as never) ? undefined : new Response("no", { status: 400 }),
    {
      websocket: { open: (ws: { send(s: Uint8Array): void }) => void ws.send(new Uint8Array(size)), message() {} },
    },
  );
  const app = await shown(port);
  const got = (bytes: number) => {
    size = bytes;
    return first(app);
  };
  expect(await got(9_000_000)).toBe(9_000_000);
  expect(await got(17 * 1024 * 1024)).toBe("cut");
});

/** An app that answers a WebSocket's request by hand: `answer` gets the key's proof, and what follows it is `frames`. */
async function byHand(answer: (accept: string) => string, frames: Buffer): Promise<ShownApp> {
  const server: Server = createServer((c: Socket) => {
    c.on("error", () => undefined);
    c.once("data", (asked) => {
      const key = /sec-websocket-key: (.*)\r\n/i.exec(asked.toString())?.[1];
      const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
      c.write(answer(`Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}`));
      c.write(frames);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push({ stop: () => server.close() });
  return shown((server.address() as { port: number }).port);
}
const PLAIN = (accept: string) => `HTTP/1.1 101 Switching Protocols\r\n${accept}\r\n\r\n`;

test("messages an app never finishes hold so much for one app, and so much for all; whole ones and closed ones don't count", async () => {
  road.stop();
  road = createAppRoad({
    db: f.db,
    hub: { call: dial as never },
    halfSent: { app: 2_500_000, all: 4_500_000 },
  });
  const announced = Buffer.from([0x82, 127, 0, 0, 0, 0, 0, 0, 0, 0]);
  announced.writeUInt32BE(1_000_001, 6);
  const whole = Buffer.concat([announced, Buffer.alloc(1_000_001)]);
  const half = Buffer.concat([whole, whole, whole, announced, Buffer.alloc(1_000_000)]);
  const [a, b, c] = [await byHand(PLAIN, half), await byHand(PLAIN, half), await byHand(PLAIN, half)];
  /** Its three whole messages came; then, whether it still is open. */
  const open = async (app: ShownApp) => {
    const ws = await road.socket(app, "/", new Headers());
    let heard = 0;
    ws.onmessage = () => void heard++;
    await until(() => heard === 3 || ws.readyState === WebSocket.CLOSED, "its messages or its end");
    await Bun.sleep(100);
    return ws;
  };
  const done = await byHand(PLAIN, Buffer.concat([whole, whole, whole]));
  for (let i = 0; i < 6; i++) expect((await open(done)).readyState).toBe(WebSocket.OPEN);
  const first = await open(a);
  expect([first.readyState, (await open(a)).readyState]).toEqual([WebSocket.OPEN, WebSocket.OPEN]);
  expect((await open(a)).readyState).toBe(WebSocket.CLOSED);
  expect([(await open(b)).readyState, (await open(b)).readyState]).toEqual([WebSocket.OPEN, WebSocket.OPEN]);
  expect((await open(c)).readyState).toBe(WebSocket.CLOSED);
  first.terminate();
  await Bun.sleep(100);
  expect((await open(c)).readyState).toBe(WebSocket.OPEN);
});

test("no other spelling of a WebSocket's answer gets a message past the limit", async () => {
  const small = Buffer.concat([Buffer.from([0x82, 4]), Buffer.alloc(4)]);
  expect(await first(await byHand(PLAIN, small))).toBe(4);
  const head = Buffer.from([0x82, 127, 0, 0, 0, 0, 0, 0, 0, 0]);
  head.writeUInt32BE(17 * 1024 * 1024, 6);
  // Its message reads as the end of an answer and small frames after it, to whoever missed where the answer ended.
  const small60k = Buffer.concat([Buffer.from([0x82, 126, 0xea, 0x60]), Buffer.alloc(60_000)]);
  const big = Buffer.concat([head, Buffer.from("\r\n\r\n"), Buffer.alloc(17 * 1024 * 1024 - 4, small60k)]);
  const others: Record<string, (accept: string) => string> = {
    "another version": (a) => PLAIN(a).replace("HTTP/1.1", "HTTP/1.0"),
    "two spaces": (a) => PLAIN(a).replace(" 101", "  101"),
    "an answer before it": (a) => `HTTP/1.1 100 Continue\r\n\r\n${PLAIN(a)}`,
    "hints before it": (a) => `HTTP/1.1 103 Early Hints\r\n\r\n${PLAIN(a)}`,
    "short line ends": (a) => PLAIN(a).replaceAll("\r\n", "\n"),
    "a short last line": (a) => PLAIN(a).replace(/\r\n$/, "\n"),
  };
  for (const [what, answer] of Object.entries(others))
    expect({ what, got: await first(await byHand(answer, big)) }).toEqual({ what, got: "cut" });
}, 20_000);

test("a WebSocket whose app floods this process with frames is cut; a busy one isn't", async () => {
  const flood = (count: number) => Buffer.alloc(count * 2, Buffer.from([0x82, 0]));
  const last = Buffer.from([0x82, 1, 0]);
  /** How many messages came before the last one, or before the cut. */
  const heard = async (count: number) => {
    const ws = await road.socket(await byHand(PLAIN, Buffer.concat([flood(count), last])), "/", new Headers());
    ws.binaryType = "arraybuffer";
    return new Promise<string>((resolve) => {
      ws.onmessage = (e) => (e.data as ArrayBuffer).byteLength > 0 && resolve("all");
      ws.onclose = () => resolve("cut");
    });
  };
  expect(await heard(15_000)).toBe("all");
  expect(await heard(60_000)).toBe("cut");
});

test("a path can't climb out of the app's own socket, to another app's or any other file's", async () => {
  const asked: string[] = [];
  const app = (name: string) =>
    serve(
      (req, server) => {
        asked.push(`${name} ${new URL(req.url).pathname}`);
        return server.upgrade(req, { data: undefined } as never) ? undefined : new Response("no", { status: 400 });
      },
      { websocket: { open: (ws: { send(s: string): void }) => void ws.send(name), message() {} } },
    );
  const [a, b] = [await shown(app("a")), await shown(app("b"))];
  const says = async (to: ShownApp, path: string) => {
    const ws = await road.socket(to, path, new Headers());
    return new Promise<string>((resolve) => {
      ws.onmessage = (e) => {
        resolve(String(e.data));
        ws.close();
      };
      ws.onclose = () => resolve("cut");
    });
  };
  // The first socket made here is `1.sock`.
  expect(await says(a, "/")).toBe("a");
  for (const climb of ["/../1.sock:/", "/%2e%2e/1.sock:/", "/x/../../1.sock:/", "/..\\1.sock:/"])
    expect(await says(b, climb)).toBe("b");
  expect(asked.slice(1).every((x) => x.startsWith("b /1.sock:/"))).toBe(true);
  await expect(road.socket(b, "../1.sock:/", new Headers())).rejects.toThrow("starts with /");
});

test("so many bytes a second for one app, both ways, and so many for all: past them they wait, nothing is cut", async () => {
  road.stop();
  const MB = 1024 * 1024;
  const bytesPerSecond = { app: 8 * MB, all: 12 * MB };
  road = createAppRoad({ db: f.db, hub: { call: dial as never }, bytesPerSecond });
  const app = () =>
    serve(async (req) => {
      const { byteLength } = await req.arrayBuffer();
      return byteLength > 0 ? new Response(String(byteLength)) : new Response(new Uint8Array(8 * MB));
    });
  const took = async (work: () => Promise<unknown>) => {
    const since = performance.now();
    await work();
    return performance.now() - since;
  };
  const down = async (to: ShownApp) => (await (await road.fetch(to, "/", { headers: new Headers() })).bytes()).length;
  const [one, two] = [await shown(app()), await shown(app())];
  let got = 0;
  // 8 MB, less the quarter of a second's that may come at once.
  expect(await took(async () => (got = await down(one)))).toBeGreaterThan(600);
  expect(got).toBe(8 * MB);
  await Bun.sleep(300);
  const up = { method: "POST", headers: new Headers(), body: new Uint8Array(8 * MB) };
  expect(
    await took(async () => expect(await (await road.fetch(one, "/", up)).text()).toBe(String(8 * MB))),
  ).toBeGreaterThan(600);
  await Bun.sleep(300);
  // Two together: 16 MB at 12 a second, where each alone would be through sooner.
  const both = await took(async () => expect(await Promise.all([down(one), down(two)])).toEqual([8 * MB, 8 * MB]));
  expect(both).toBeGreaterThan(950);
}, 15_000);

test("a pair with a pace of its own is held by it: sooner than any other for a slow reader, and past its bytes a second", () => {
  let now = 0;
  const budget = createBudget(1000, () => now);
  let waits = 0;
  const said: string[] = [];
  const reader = newLeg({ send: () => {}, close: () => {}, buffered: () => waits }, null);
  const pace = { holdAt: 100, releaseAt: 50, ...budget };
  const app = newLeg(
    { send: (data) => void said.push(String(data)), close: () => {}, buffered: () => 0 },
    reader,
    pace,
  );
  reader.peer = app;
  const send = (bytes: number) => claimed(app).data(new Uint8Array(bytes));
  const kinds = () => said.splice(0).map((data) => parseStreamControl(data)?.type);
  waits = 101;
  send(1);
  expect(kinds()).toEqual(["pause"]);
  // Between the two it stays as it is.
  waits = 60;
  send(1);
  expect(kinds()).toEqual([]);
  waits = 50;
  send(1);
  expect(kinds()).toEqual(["resume"]);
  now = 1000;
  waits = 0;
  send(250);
  expect(kinds()).toEqual([]);
  send(1);
  expect(kinds()).toEqual(["pause"]);
  now += 120;
  send(0);
  expect(kinds()).toEqual([]);
  now += 10;
  send(0);
  expect(kinds()).toEqual(["resume"]);
  end(app);
});

test("an answer may stay quiet for as long as the app likes", async () => {
  const app = await shown(serve(() => new Response("ok")));
  const asked = spyOn(globalThis, "fetch");
  await road.fetch(app, "/", { headers: new Headers() });
  expect(asked.mock.calls[0]?.[1] as object).toMatchObject({ timeout: false });
  asked.mockRestore();
});

test("a message counts whole however it is cut up, and only a WebSocket's plain answer comes before one", () => {
  const upgrade = Buffer.from("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n");
  const frame = (first: number, length: number) => {
    const head = length < 126 ? Buffer.from([first, length]) : Buffer.from([first, 126, length >> 8, length & 255]);
    return Buffer.concat([head, Buffer.alloc(length)]);
  };
  /** Fed `step` bytes at a time. */
  const fits = (bytes: Buffer, step: number) => {
    const guard = messagesFit(300);
    for (let i = 0; i < bytes.length; i += step) if (!guard(bytes.subarray(i, i + step))) return false;
    return true;
  };
  for (const step of [1, 7, 100_000]) {
    const say = (...frames: Buffer[]) => fits(Buffer.concat([upgrade, ...frames]), step);
    expect(say(frame(0x82, 300), frame(0x82, 300), frame(0x81, 5))).toBe(true);
    expect(say(frame(0x82, 301))).toBe(false);
    // In parts, with a ping between them.
    expect(say(frame(0x02, 200), frame(0x89, 4), frame(0x80, 100), frame(0x82, 300))).toBe(true);
    expect(say(frame(0x02, 200), frame(0x89, 4), frame(0x80, 101))).toBe(false);
    expect(fits(Buffer.from("HTTP/1.1 200 OK\r\n\r\n"), step)).toBe(false);
    expect(fits(Buffer.from(`HTTP/1.1 101 x\r\n${"a: b\r\n".repeat(5_000)}`), step)).toBe(false);
  }
});

test("two apps at once: no request reaches the other's program", async () => {
  const [a, b] = [serve(() => new Response("a")), serve(() => new Response("b"))];
  const apps = [await shown(a), await shown(b)] as const;
  const answers = await Promise.all(
    Array.from({ length: 60 }, (_, i) =>
      road.fetch(apps[i % 2] as ShownApp, "/", { headers: new Headers() }).then((r) => r.text()),
    ),
  );
  expect(answers).toEqual(Array.from({ length: 60 }, (_, i) => (i % 2 ? "b" : "a")));
});

test("a long answer that ends with the connection arrives whole", async () => {
  const body = Buffer.alloc(6_000_000, "z");
  const server = createServer((c: Socket) => {
    c.once("data", () => {
      c.write("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n");
      c.end(body);
    });
    c.on("error", () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push({ stop: () => server.close() });
  const app = await shown((server.address() as { port: number }).port);
  const answer = await road.fetch(app, "/", { headers: new Headers() });
  expect((await answer.arrayBuffer()).byteLength).toBe(body.byteLength);
});

test("an app that isn't live is never dialed, and what is open to one that ended is cut", async () => {
  road = createAppRoad({ db: f.db, hub: { call: dial as never }, lookMs: 500 });
  const port = serve(
    () =>
      new Response(
        new ReadableStream({
          start: (c) => c.enqueue(new TextEncoder().encode("first")),
        }),
      ),
  );
  const app = await shown(port);
  const answer = await road.fetch(app, "/", { headers: new Headers() });
  const reader = answer.body?.getReader();
  expect(new TextDecoder().decode((await reader?.read())?.value)).toBe("first");
  await f.db
    .update(schema.shownApps)
    .set({ endedAt: new Date(), endReason: "stopped_by_person" })
    .where(eq(schema.shownApps.id, app.id));
  const over = await Promise.race([
    reader?.read().then(
      (r) => r.done,
      () => true,
    ),
    Bun.sleep(3_000).then(() => "still open"),
  ]);
  expect(over).toBe(true);

  dials.length = 0;
  await expect(road.fetch(app, "/", { headers: new Headers() })).rejects.toThrow();
  expect(await road.reaches(app)).toBe(false);
  expect(dials).toEqual([]);
});

test("a data socket is taken only from the computer that was asked for it", async () => {
  const port = serve(() => new Response("ok"));
  const app = await shown(port);
  const taken: unknown[] = [];
  const other = createAppRoad({
    db: f.db,
    hub: {
      call: (async (_on: string, request: Extract<MachineRequest, { op: "app.dial" }>) => {
        const hello = { type: "stream.hello" as const, token: "agm_unused", streamId: request.streamId };
        const socket = { send() {}, close() {}, buffered: () => 0 };
        taken.push(other.claim(hello, crypto.randomUUID(), socket));
        taken.push(other.claim({ ...hello, streamId: "b".repeat(43) }, machineId, socket));
        return { connected: true };
      }) as never,
    },
  });
  await expect(other.fetch(app, "/", { headers: new Headers() })).rejects.toThrow();
  expect(taken).toEqual([null, null]);
  other.stop();
});

test("an app that answers a connection is reached; one whose program is gone isn't", async () => {
  const app = await shown(serve(() => new Response("ok")));
  expect(await road.reaches(app)).toBe(true);
  for (const s of servers.splice(0)) await s.stop(true);
  expect(await road.reaches(app)).toBe(false);
});
