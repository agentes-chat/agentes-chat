import { randomBytes } from "node:crypto";
import type { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseStreamControl, STREAM_CLOSE, type StreamHello } from "@agenteschat/adapters";
import { type Database, inArray, schema } from "@agenteschat/db";
import { claimed, createBudget, end, type Leg, newLeg, type Pace } from "./legs";
import { agentOf } from "./machine-holds";
import type { MachineCaller } from "./machine-hub";
import { appOrigin, liveApp, liveApps, type ShownApp } from "./shown-apps";
import type { ClaimedStream, StreamSocket } from "./streams";

/** The computer has this long to reach the app and open its data socket. */
const DIAL_MS = 20_000;
/** How often open apps are looked at: one that ended is cut, and one nobody is connected to gives its socket back. */
const LOOK_MS = 30_000;

/** The most one WebSocket message of an app may hold: `WebSocket` keeps one whole in memory until its last byte came. */
const MESSAGE_MAX = 16 * 1024 * 1024;
/** What messages still on their way may hold there together: those of one app, and of all. */
const HALF_SENT = { app: 64 * 1024 * 1024, all: 256 * 1024 * 1024 };
/**
 * The most frames each side of an app's WebSocket may send in `FRAMES_MS`. Each is an event on the thread that serves
 * every computer's socket, and an empty one costs its sender a few bytes.
 */
const FRAMES_MAX = 20_000;
const FRAMES_MS = 10_000;
/**
 * What passes in a second, both ways, for one app and for all: every byte goes through the thread that also serves chat,
 * and four times this fills it. Past it their computers and visitors wait, and nothing is cut.
 */
const BYTES_PER_SECOND = { app: 12_500_000, all: 25_000_000 };
/** What waits in memory for one slow visitor before the app's computer is told to stop reading (`Pace`). */
const HOLD = { holdAt: 512 * 1024, releaseAt: 256 * 1024 };
/** How a WebSocket's answer begins, and the most it may hold before its first frame. */
const PLAIN_101 = "HTTP/1.1 101 ";
const HEAD_MAX = 16_384;

/** Our own cookie for one app: never told to the app. */
export const APP_COOKIE = "__Host-agentes-app";
/**
 * What an app reads as its visitor's address: one reserved for documentation, so a development server that opens its
 * console to visitors from the computer itself sees an outsider, and nobody's own address reaches an agent's program.
 */
const VISITOR = "192.0.2.1";
/**
 * What the proxies in front say of the visitor, and what holds for one connection alone. Each proxy has its own name
 * for the visitor's address, so they are known by their shape.
 */
const NOT_PASSED =
  /^(host|connection|keep-alive|upgrade|te|trailer|transfer-encoding|proxy-.*|cf-.*|cdn-loop|sec-websocket-(key|version|extensions|protocol)|.*forwarded.*|(.*-)?(client|socket|remote|real)?ip|(.*-)?(client|remote|external|viewer)-?addr(ess)?)$/;

/**
 * The headers of a visitor's request as the app gets them: it is asked as `localhost` on its own port, what
 * development servers accept. The caller has checked that `Origin` is this app's.
 */
export function headersToApp(from: Headers, port: number): Headers {
  const to = new Headers();
  for (const [name, value] of from) if (!NOT_PASSED.test(name)) to.append(name, value);
  to.set("host", `localhost:${port}`);
  to.set("x-forwarded-for", VISITOR);
  if (from.has("origin")) to.set("origin", `http://localhost:${port}`);
  const cookies = (from.get("cookie") ?? "").split(/;\s*/).filter((c) => c && c.split("=")[0]?.trim() !== APP_COOKIE);
  if (cookies.length > 0) to.set("cookie", cookies.join("; "));
  else to.delete("cookie");
  return to;
}

/** An app's `Location`, with its own `localhost` address written back as the one people reach it at. */
export function locationFromApp(location: string, port: number, origin: string): string {
  const own = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d+))?(?=[/?#]|$)/i.exec(location);
  return own && Number(own[1] ?? 80) === port ? origin + location.slice(own[0].length) : location;
}

/** One WebSocket's count, to call at each frame of one side: false past `frames` in `FRAMES_MS`. */
export function framesFit(frames = FRAMES_MAX): () => boolean {
  let seen = 0;
  let since = Date.now();
  return () => {
    if (Date.now() - since >= FRAMES_MS) {
      since = Date.now();
      seen = 0;
    }
    return ++seen <= frames;
  };
}

/**
 * Follows what an app sends on a WebSocket's connection: false once one message passes `max`, more than `frames` frames
 * came in `FRAMES_MS`, or `holds`, told how much came of a message that isn't whole yet, says no. Also false for any
 * answer but a plain `101`: `WebSocket` accepts other spellings of one (another version, an answer before it, lines that
 * end otherwise), whose frames would then not be found here.
 */
export function messagesFit(
  max = MESSAGE_MAX,
  frames = FRAMES_MAX,
  holds: (bytes: number) => boolean = () => true,
): (bytes: Uint8Array) => boolean {
  let answered = false;
  /** What came of the answer's head, or of a frame's, and doesn't say enough yet. */
  let head = Buffer.alloc(0);
  /** Bytes of the frame under way still to come, and of its message so far. */
  let left = 0;
  let message = 0;
  /** The frame under way is a message's last. */
  let last = false;
  const fits = framesFit(frames);
  return (bytes) => {
    let at = 0;
    if (!answered) {
      const before = head.length;
      head = Buffer.concat([head, bytes]);
      const end = head.indexOf("\r\n\r\n");
      if (!PLAIN_101.startsWith(head.toString("latin1", 0, PLAIN_101.length))) return false;
      if (end < 0) return head.length <= HEAD_MAX;
      if (/(?<!\r)\n/.test(head.toString("latin1", 0, end))) return false;
      answered = true;
      at = end + 4 - before;
      head = Buffer.alloc(0);
    }
    while (at < bytes.length) {
      if (left > 0) {
        const n = Math.min(left, bytes.length - at);
        left -= n;
        at += n;
        if (left === 0 && last) message = 0;
        continue;
      }
      head = Buffer.concat([head, bytes.subarray(at, ++at)]);
      const [first = 0, second = 0] = head;
      const short = second & 127;
      const size = 2 + (short === 126 ? 2 : short === 127 ? 8 : 0);
      if (head.length < 2 || head.length < size + (second & 128 ? 4 : 0)) continue;
      left = size === 2 ? short : size === 4 ? head.readUInt16BE(2) : Number(head.readBigUInt64BE(2));
      head = Buffer.alloc(0);
      const opcode = first & 15;
      // A ping or a close may come between two parts of a message, and holds 125 bytes at most.
      if (opcode < 8) message = opcode === 0 ? message + left : left;
      if (left > max || message > max || !fits()) return false;
      last = opcode < 8 && first > 127;
      if (left === 0 && last) message = 0;
    }
    return holds(Math.max(0, message - left));
  };
}

interface Door {
  key: string;
  app: ShownApp;
  /** For its WebSockets alone, whose frames are looked at; any other answer is passed on as it is read. */
  frames: boolean;
  path: string;
  server: Server;
  listening: Promise<void>;
  legs: Set<Leg>;
  /** What its half-sent messages hold (`HALF_SENT`). */
  half: number;
  pace: Pace;
  usedAt: number;
}

/**
 * The way to an agent's app from this process (ADR 0343): each open app has a Unix socket of its own here, and another
 * for its WebSockets, in a folder only this process's user reads. Each connection to one is one `app.dial` on the app's
 * computer, joined to the data socket the computer opens for it. `fetch` and `WebSocket` use it as if the app listened
 * there.
 *
 * Who may ask is the caller's to check, on every request. Here an app is only looked up as live: at each connection, and
 * every `LOOK_MS` while it is open.
 */
export function createAppRoad(deps: {
  db: Database;
  hub: Pick<MachineCaller, "call">;
  /** Tests. */
  lookMs?: number;
  halfSent?: typeof HALF_SENT;
  bytesPerSecond?: typeof BYTES_PER_SECOND;
}) {
  const most = deps.halfSent ?? HALF_SENT;
  const rate = deps.bytesPerSecond ?? BYTES_PER_SECOND;
  const everyones = createBudget(rate.all);
  /** Each open app's, which its WebSockets and its other requests share. */
  const paces = new Map<string, Pace>();
  const paceOf = (app: ShownApp): Pace => {
    const known = paces.get(app.id);
    if (known) return known;
    const own = createBudget(rate.app);
    const pace: Pace = {
      ...HOLD,
      passed(bytes) {
        own.passed(bytes);
        everyones.passed(bytes);
      },
      tooFast: (held) => own.tooFast(held) || everyones.tooFast(held),
    };
    paces.set(app.id, pace);
    return pace;
  };
  const doors = new Map<string, Door>();
  /** Connections whose computer is asked for its data socket, by the stream's id. */
  const pending = new Map<string, { machineId: string; leg: Leg }>();
  let dir: string | null = null;
  let made = 0;
  let half = 0;
  let look: ReturnType<typeof setInterval> | null = null;

  /** Its `..` resolved: in `ws+unix://<socket>:<path>` they would climb out of the path, to another socket's file. */
  const addressOf = (path: string) => {
    if (!path.startsWith("/")) throw new Error("An app's path starts with /");
    const { pathname, search } = new URL(`http://localhost${path}`);
    return pathname + search;
  };

  async function dial(door: Door, leg: Leg) {
    const app = await liveApp(deps.db, door.app.id);
    if (!app) return shut(door);
    if (leg.closed) return;
    const streamId = randomBytes(32).toString("base64url");
    pending.set(streamId, { machineId: app.machineId, leg });
    try {
      const agent = await agentOf(deps.db, app);
      const request = { op: "app.dial" as const, agent, app: app.id, port: app.port, streamId };
      await deps.hub.call(app.machineId, request, { timeoutMs: DIAL_MS });
      // Answered once its data socket was ready: no pair by now means it reached another process of this server.
      if (!leg.peer) end(leg, STREAM_CLOSE.unreachable);
    } catch {
      end(leg, STREAM_CLOSE.unreachable);
    } finally {
      pending.delete(streamId);
    }
  }

  function accept(door: Door, client: Socket) {
    client.pause();
    let mine = 0;
    const holds = (bytes: number) => {
      door.half += bytes - mine;
      half += bytes - mine;
      mine = bytes;
      return bytes === 0 || (door.half <= most.app && half <= most.all);
    };
    const fits = door.frames ? messagesFit(MESSAGE_MAX, FRAMES_MAX, holds) : () => true;
    const socket: StreamSocket = {
      send(data) {
        if (typeof data !== "string") return void (fits(data) ? client.write(data) : client.destroy());
        const control = parseStreamControl(data);
        if (control?.type === "pause") client.pause();
        else if (control?.type === "resume") client.resume();
      },
      // Once connected, `end` and not `destroy`: an answer may still wait for a slow visitor to read it.
      close: () => void (leg.peer ? client.end() : client.destroy()),
      buffered: () => client.writableLength,
    };
    const leg = newLeg(socket, null, door.pace);
    const side = claimed(leg);
    door.legs.add(leg);
    door.usedAt = Date.now();
    client.on("error", () => client.destroy());
    client.on("data", (bytes: Buffer) => side.data(new Uint8Array(bytes)));
    client.on("close", () => {
      door.legs.delete(leg);
      door.usedAt = Date.now();
      holds(0);
      side.closed();
    });
    void dial(door, leg).catch(() => end(leg, STREAM_CLOSE.internal));
  }

  function shut(door: Door) {
    if (doors.get(door.key) === door) doors.delete(door.key);
    if (![...doors.values()].some((other) => other.pace === door.pace)) paces.delete(door.app.id);
    door.server.close();
    for (const leg of door.legs) end(leg);
  }

  async function lookAtDoors() {
    const open = [...doors.values()];
    if (open.length === 0) {
      clearInterval(look ?? undefined);
      look = null;
      return;
    }
    const ids = open.map((d) => d.app.id);
    const live = new Set((await liveApps(deps.db, inArray(schema.shownApps.id, ids))).map((a) => a.id));
    for (const door of open) {
      const idle = door.legs.size === 0 && Date.now() - door.usedAt > (deps.lookMs ?? LOOK_MS);
      if (idle || !live.has(door.app.id)) shut(door);
    }
  }

  /** The app's socket here. The port and the computer are read at each connection: it may be shown again meanwhile. */
  async function doorOf(app: ShownApp, frames = false): Promise<Door> {
    const key = `${app.id}${frames ? ":ws" : ""}`;
    const known = doors.get(key);
    if (known) {
      known.usedAt = Date.now();
      await known.listening;
      return known;
    }
    dir ??= mkdtempSync(join(tmpdir(), "agentes-apps-"));
    // A path is never used twice: `fetch` keeps connections by it, and one app's must not serve another.
    const path = join(dir, `${++made}.sock`);
    const server = createServer();
    const listening = new Promise<void>((resolve, reject) => {
      (server as unknown as EventEmitter).once("error", reject);
      server.listen(path, resolve);
    });
    const legs = new Set<Leg>();
    const usedAt = Date.now();
    const door: Door = { key, app, frames, path, server, listening, legs, half: 0, pace: paceOf(app), usedAt };
    (server as unknown as EventEmitter).on("connection", (client: Socket) => accept(door, client));
    // An open app never keeps the process up on its own.
    server.unref();
    doors.set(key, door);
    look ??= setInterval(() => void lookAtDoors().catch(() => undefined), deps.lookMs ?? LOOK_MS);
    look.unref?.();
    await listening.catch((error: unknown) => {
      shut(door);
      throw error;
    });
    return door;
  }

  return {
    /** `StreamBrokerDeps.claim`: the data socket a computer opened for one of these connections. Null: not one. */
    claim(hello: StreamHello, machineId: string, socket: StreamSocket): ClaimedStream | null {
      const wait = pending.get(hello.streamId);
      if (!wait || wait.machineId !== machineId || wait.leg.closed) return null;
      pending.delete(hello.streamId);
      const leg = newLeg(socket, wait.leg, wait.leg.pace);
      wait.leg.peer = leg;
      // Its first bytes are the visitor's request, held until now.
      queueMicrotask(() => wait.leg.socket.send(JSON.stringify({ type: "resume" })));
      return claimed(leg);
    },
    /**
     * One request to the app, whose answer comes as the app gave it: a redirect is never followed, since it could name
     * an address only this server reaches, and a compressed body is never unpacked here. Rejects while the app can't be
     * reached.
     */
    async fetch(
      app: ShownApp,
      path: string,
      init: { method?: string; headers: Headers; body?: RequestInit["body"]; signal?: AbortSignal },
    ): Promise<Response> {
      const door = await doorOf(app);
      const answer = await fetch(`http://localhost:${app.port}${addressOf(path)}`, {
        ...init,
        headers: headersToApp(init.headers, app.port),
        unix: door.path,
        redirect: "manual",
        decompress: false,
        // An answer may stay quiet for as long as the app likes: `signal` ends it when the visitor leaves.
        timeout: false,
      } as RequestInit);
      const location = answer.headers.get("location");
      if (location) answer.headers.set("location", locationFromApp(location, app.port, appOrigin(app)));
      return answer;
    },
    /** A WebSocket to the app, for the caller to join to the visitor's. Its frames are never compressed. */
    async socket(app: ShownApp, path: string, headers: Headers, protocols: string[] = []): Promise<WebSocket> {
      const door = await doorOf(app, true);
      return new WebSocket(`ws+unix://${door.path}:${addressOf(path)}`, {
        headers: Object.fromEntries(headersToApp(headers, app.port)),
        protocols,
        // Unpacked, a small frame could fill this process's memory.
        perMessageDeflate: false,
      } as never);
    },
    /** Whether the app answers a connection now. Starts nothing. */
    async reaches(app: ShownApp): Promise<boolean> {
      const door = await doorOf(app);
      const { promise, resolve } = Promise.withResolvers<boolean>();
      const leg = newLeg({ send: () => resolve(true), close: () => resolve(false), buffered: () => 0 });
      door.legs.add(leg);
      dial(door, leg).catch(() => resolve(false));
      const reached = await promise;
      door.legs.delete(leg);
      end(leg);
      return reached;
    },
    stop() {
      clearInterval(look ?? undefined);
      look = null;
      for (const door of doors.values()) shut(door);
      if (dir) rmSync(dir, { recursive: true, force: true });
      dir = null;
    },
  };
}

export type AppRoad = ReturnType<typeof createAppRoad>;
