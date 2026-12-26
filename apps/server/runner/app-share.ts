import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import type { EventEmitter } from "node:events";
import {
  chmodSync,
  chownSync,
  closeSync,
  constants,
  mkdirSync,
  openSync,
  readdirSync,
  statSync,
  truncateSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import path from "node:path";
import {
  type AgentScope,
  APP_SHARE,
  inRange,
  isStreamId,
  isUuid,
  type MachineReplies,
  type MachineRequest,
  STREAM_CLOSE,
  TASK_LIMITS,
} from "@agenteschat/adapters/machine-protocol";
import { redactCommon } from "@agenteschat/adapters/redact";
import { type AgentUser, adbServerPort, agentGid, readAgentUsers } from "./agent-users";
import { browserPortsForUid } from "./browser-ports";
import { commandApproval, ownBranches } from "./command-gate";
import { closeBrowser, listenForGroup } from "./desktop-browser";
import { dialAny } from "./egress";
import { pipeSocket } from "./egress-share";
import { RunnerError } from "./errors";
import { shellCommand } from "./exec";
import type { HandlerContext, RequestScope } from "./handlers";
import { defaultSystem, type HoldsSystem } from "./holds";
import { folderForAgent } from "./paths";
import { ENTER_MS, spawnGated } from "./scope-gate";
import { appScope, categoryCgroup, cgroupIn } from "./service";
import type { DataSocket, DataSockets } from "./streams";
import type { Supervisor } from "./supervisor";
import { readTail } from "./tasks";

/**
 * A web app an agent runs, opened by people through the server (ADR 0342), in system mode under systemd.
 *
 * - Root (`AppShare`) keeps the app's scope, `agentes-app-<id>.scope` in `agents-<uid>-app.slice`, and the data socket,
 *   which needs the computer's token. It never connects to the port: the loopback guard lets root in everywhere, and
 *   where an agent has a network of its own, root's 127.0.0.1 is another one.
 * - The agent's worker (`AgentApps`) starts the program and connects to it, as the agent and in its network, and hands
 *   root the connection over a Unix socket only that agent's group may use.
 * - A connection reaches the app's own scope or nothing: ports are used again, so what an app is known by is its id.
 *   This is against accidents. An agent that lies to its own worker shows only what it could show anyway.
 */

type StartRequest = Extract<MachineRequest, { op: "app.start" }>;
type DialRequest = Extract<MachineRequest, { op: "app.dial" }>;
type StopRequest = Extract<MachineRequest, { op: "app.stop" }>;

/**
 * Root's `app.start` to the worker, which can't see the scope itself: `ended` asks only why it did. `turn` is this
 * request's alone, said back with the program held for it (`app.enter`).
 */
export type WorkerAppStart = StartRequest & { scope: "gone" | "alive" | "ended"; turn: string };
/** Root's `app.dial` to the worker: `streamId` is a ticket of root's own, said first on the Unix socket `socket`. */
export type WorkerAppDial = DialRequest & { socket: string };

/** A request to the agent's worker (`Supervisor.run`), which is told when `signal` ends it. */
type Ask = (req: MachineRequest, signal: AbortSignal) => Promise<unknown>;

/** Root's folder for each agent's socket, `<uid>/app.sock`. */
const APP_RUN_DIR = "/run/agentes-app";
/** A connection to that socket that hasn't said its ticket by then is dropped, and so is a dial it never came for. */
const HAND_MS = 5_000;
/** The worker's answer to one request, its start and two looks included. */
const WORKER_MS = 30_000;
/** Asked again within this, an app is still being waited for: only that time counts toward `APP_SHARE.startMs`. */
const WAITED_MS = 60_000;
/** `stream.open`'s shape for a ticket, so both ends know its length: 32 random bytes in base64url. */
const TICKET_CHARS = 43;

const appCgroup = (uid: number, app: string) => `${categoryCgroup(uid, "app")}/${appScope(app)}`;

/** An app's id and port, or why not: a port below 1024 or one the agent's own tools hold is never an app's. */
function checkApp({ app, port }: { app: unknown; port: unknown }, uid: number) {
  if (!isUuid(app)) throw new RunnerError("bad_request", "An app's id is a UUID");
  if (!inRange(port, [1024, 65535])) throw new RunnerError("bad_request", "An app's port is from 1024 to 65535");
  const { cdp, stream } = browserPortsForUid(uid);
  if ([cdp, stream, adbServerPort(uid)].includes(port)) {
    throw new RunnerError(
      "bad_request",
      `Port ${port} is kept for your browser and tools on this computer: use another`,
    );
  }
}

/** An agent's app, whether or not its user was made yet. */
const turnOf = (agent: AgentScope, app: string) => `${agent.id}/${app}`;

/** What `run` answers, unless `over` ends first. */
async function unlessOver<T>(over: AbortSignal, run: () => Promise<T>): Promise<T> {
  const why = () => (over.reason instanceof RunnerError ? over.reason : new RunnerError("internal", "Canceled"));
  if (over.aborted) throw why();
  return new Promise((resolve, reject) => {
    over.addEventListener("abort", () => reject(why()), { once: true });
    run().then(resolve, reject);
  });
}

interface Handed {
  conn: Socket;
  /** What the app said before root listened. */
  early: Buffer;
}

interface Door {
  server: Server;
  socket: string;
  waiting: Map<string, (handed: Handed) => void>;
}

async function openDoor(dir: string, gid: number, handMs: number): Promise<Door> {
  mkdirSync(dir, { recursive: true, mode: 0o750 });
  chmodSync(path.dirname(dir), 0o711);
  chownSync(dir, process.getuid?.() ?? 0, gid);
  chmodSync(dir, 0o750);
  const waiting: Door["waiting"] = new Map();
  const server = createServer((conn) => {
    let heard = Buffer.alloc(0);
    const late = setTimeout(() => conn.destroy(), handMs);
    conn.on("error", () => undefined);
    conn.on("close", () => clearTimeout(late));
    const listen = (chunk: Buffer) => {
      heard = Buffer.concat([heard, chunk]);
      if (heard.length < TICKET_CHARS) return;
      clearTimeout(late);
      conn.off("data", listen);
      conn.pause();
      const ticket = heard.toString("latin1", 0, TICKET_CHARS);
      const take = waiting.get(ticket);
      waiting.delete(ticket);
      if (typeof take === "function") take({ conn, early: heard.subarray(TICKET_CHARS) });
      else conn.destroy();
    };
    conn.on("data", listen);
  });
  // The agent's own code may connect too: it takes places from its own apps alone.
  server.maxConnections = 2 * APP_SHARE.perAgent;
  const socket = path.join(dir, "app.sock");
  await listenForGroup(server, socket);
  return { server, socket, waiting };
}

/** Root's side: the scopes, the limits and the data sockets. */
export class AppShare {
  /** Connections open, by uid. */
  private readonly open = new Map<number, number>();
  /** By an app's cgroup: since when it is waited for and hasn't listened, and when that was last asked. */
  private readonly starting = new Map<string, { since: number; asked: number }>();
  /** By agent and app: its last start or stop, and what ends the starts that run or wait their turn. */
  private readonly turns = new Map<string, { last: Promise<unknown>; stopped: AbortController }>();
  private readonly doors = new Map<number, Promise<Door>>();
  private readonly system: Pick<HoldsSystem, "populated" | "run" | "now">;
  private readonly limits: { perAgent: number; perComputer: number; workerMs: number; handMs: number };

  constructor(
    private readonly o: {
      /** The runner's home (`agents.json`). */
      home: string;
      system?: Pick<HoldsSystem, "populated" | "run" | "now">;
      /** Tests: `APP_RUN_DIR`, and the agent's own group. */
      runDir?: string;
      gid?: (user: string) => number;
      limits?: Partial<AppShare["limits"]>;
    },
  ) {
    this.system = o.system ?? defaultSystem();
    this.limits = { ...APP_SHARE, workerMs: WORKER_MS, handMs: HAND_MS, ...o.limits };
  }

  /** An app of this agent's runs now. */
  running(uid: number): boolean {
    return this.system.populated(categoryCgroup(uid, "app"));
  }

  /**
   * The app started unless it runs, and where it stands. One that ended, or never listened, says its last lines once.
   * `user` may take its time: it is waited for inside the start's turn, where a stop ends it. `moved`: whether root was
   * moving the app's program into its scope, once that is over.
   */
  start(
    user: () => Promise<AgentUser>,
    agent: AgentScope,
    req: StartRequest,
    ask: Ask,
    signal: AbortSignal,
    moved: () => Promise<boolean> = async () => false,
  ) {
    const { app, port, start, cwd } = req;
    if (typeof start !== "string" || !start.trim() || start.length > APP_SHARE.command || start.includes("\0")) {
      throw new RunnerError(
        "bad_request",
        `An app needs the command that runs it, at most ${APP_SHARE.command} characters`,
      );
    }
    return this.serial(turnOf(agent, app), async (stopped): Promise<MachineReplies["app.start"]> => {
      const over = AbortSignal.any([signal, stopped]);
      const { uid } = await unlessOver(over, user);
      checkApp(req, uid);
      const cgroup = appCgroup(uid, app);
      const inScope = (scope: WorkerAppStart["scope"]) => {
        const turn = randomBytes(16).toString("hex");
        const sent: WorkerAppStart = { op: "app.start", agent, app, port, start, ...(cwd ? { cwd } : {}), scope, turn };
        const answer = this.answer(ask, sent, over);
        return answer as Promise<MachineReplies["app.start"]>;
      };
      const alive = this.system.populated(cgroup);
      const now = this.system.now();
      const waited = this.starting.get(cgroup);
      const since = waited && now - waited.asked < WAITED_MS ? waited.since : undefined;
      if (!alive && since !== undefined) {
        this.starting.delete(cgroup);
        return inScope("ended");
      }
      const reply = await inScope(alive ? "alive" : "gone").catch(async (error: unknown) => {
        // Given up during the move, its program never runs, but the scope would look like a running app's to the next
        // start, or refuse that one's program.
        if ((await moved()) && this.system.populated(cgroup)) await this.end(app);
        throw error;
      });
      if (reply.state !== "starting") {
        this.starting.delete(cgroup);
        return reply;
      }
      if (since !== undefined && now - since >= APP_SHARE.startMs) {
        await this.end(app);
        this.starting.delete(cgroup);
        return inScope("ended");
      }
      this.starting.set(cgroup, { since: since ?? now, asked: now });
      return reply;
    });
  }

  /**
   * Everything in the app's scope ends; what it handed to another service of the agent's isn't in it. The starts before
   * it end at once: the worker they wait for is the agent's, which can freeze it.
   */
  async stop(agent: AgentScope, req: StopRequest): Promise<MachineReplies["app.stop"]> {
    if (!isUuid(req.app)) throw new RunnerError("bad_request", "An app's id is a UUID");
    const turn = turnOf(agent, req.app);
    this.turns.get(turn)?.stopped.abort(new RunnerError("internal", "The app was stopped"));
    const stop = async () => {
      const uid = this.user(agent)?.uid;
      if (uid === undefined) return { stopped: true };
      const cgroup = appCgroup(uid, req.app);
      this.starting.delete(cgroup);
      if (this.system.populated(cgroup)) await this.end(req.app);
      return { stopped: !this.system.populated(cgroup) };
    };
    return this.serial(turn, stop, new AbortController());
  }

  /** One connection to the app, carried on the data socket `dialData` opens while the worker connects. */
  async dial(
    agent: AgentScope,
    req: DialRequest,
    ask: Ask,
    dialData: (streamId: string, signal: AbortSignal) => Promise<DataSocket>,
    signal: AbortSignal,
  ): Promise<MachineReplies["app.dial"]> {
    const user = this.user(agent);
    if (!user) throw new RunnerError("not_found", "This agent runs nothing on this computer");
    checkApp(req, user.uid);
    if (!isStreamId(req.streamId)) throw new RunnerError("bad_request", "A connection needs its stream's id");
    const { perAgent, perComputer, handMs } = this.limits;
    const all = [...this.open.values()].reduce((sum, n) => sum + n, 0);
    if ((this.open.get(user.uid) ?? 0) >= perAgent || all >= perComputer) {
      throw new RunnerError("no_slot", "This computer carries enough connections to apps now");
    }
    this.count(user.uid, 1);
    const stop = new AbortController();
    const both = AbortSignal.any([signal, stop.signal]);
    const ticket = randomBytes(32).toString("base64url");
    let door: Door | undefined;
    let handed: Promise<Handed> | undefined;
    let data: Promise<DataSocket> | undefined;
    try {
      door = await this.door(user);
      const { waiting, socket } = door;
      const hand = new Promise<Handed>((resolve) => waiting.set(ticket, resolve));
      handed = hand;
      const sent: WorkerAppDial = { op: "app.dial", agent, app: req.app, port: req.port, streamId: ticket, socket };
      data = dialData(req.streamId, both);
      const [{ conn, early }, stream] = await Promise.all([
        this.answer(ask, sent, both).then(() => Promise.race([hand, notHanded(handMs)])),
        data,
      ]);
      if (conn.destroyed) throw new RunnerError("not_found", "The app closed the connection");
      if (early.length > 0) stream.send(new Uint8Array(early));
      pipeSocket(conn, stream, { ended: () => this.count(user.uid, -1) });
      return { connected: true };
    } catch (error) {
      stop.abort();
      this.count(user.uid, -1);
      void handed?.then(({ conn }) => conn.destroy());
      data?.then(
        (stream) => stream.close(STREAM_CLOSE.normal, ""),
        () => undefined,
      );
      throw error;
    } finally {
      door?.waiting.delete(ticket);
    }
  }

  close() {
    for (const door of this.doors.values()) {
      door.then(
        ({ server, socket }) => closeBrowser(server, socket),
        () => undefined,
      );
    }
    this.doors.clear();
  }

  /** The worker's answer, `signal`'s end or `workerMs`, whichever comes first: a worker its agent froze never answers. */
  private async answer(ask: Ask, req: MachineRequest, signal: AbortSignal): Promise<unknown> {
    const late = new AbortController();
    const silent = new RunnerError("internal", "The agent's worker didn't answer in time");
    const timer = setTimeout(() => late.abort(silent), this.limits.workerMs);
    const over = AbortSignal.any([signal, late.signal]);
    try {
      return await unlessOver(over, () => ask(req, over));
    } finally {
      clearTimeout(timer);
    }
  }

  private user(agent: AgentScope) {
    return readAgentUsers(this.o.home).find((u) => u.id === agent.id);
  }

  private end(app: string) {
    return this.system.run(["/usr/bin/systemctl", "stop", appScope(app)]);
  }

  private count(uid: number, by: 1 | -1) {
    const n = (this.open.get(uid) ?? 0) + by;
    if (n > 0) this.open.set(uid, n);
    else this.open.delete(uid);
  }

  private door(user: AgentUser): Promise<Door> {
    const known = this.doors.get(user.uid);
    if (known) return known;
    const gid = (this.o.gid ?? agentGid)(user.user);
    const door = openDoor(path.join(this.o.runDir ?? APP_RUN_DIR, String(user.uid)), gid, this.limits.handMs);
    this.doors.set(user.uid, door);
    door.catch(() => this.doors.delete(user.uid));
    return door;
  }

  /** One start or stop of an app at a time; `stopped` is shared by the starts up to the next stop. */
  private serial<T>(
    turn: string,
    run: (stopped: AbortSignal) => Promise<T>,
    stopped = this.turns.get(turn)?.stopped ?? new AbortController(),
  ): Promise<T> {
    const next = () => run(stopped.signal);
    const last = (this.turns.get(turn)?.last ?? Promise.resolve()).then(next, next);
    this.turns.set(turn, { last, stopped });
    const done = () => {
      if (this.turns.get(turn)?.last === last) this.turns.delete(turn);
    };
    last.then(done, done);
    return last;
  }
}

/** `app.*` as root answers it, over the agents' workers and this connection's data sockets. */
export function appOps(
  apps: AppShare,
  user: (agent: AgentScope) => AgentUser,
  supervisor: Pick<Supervisor, "agentPrepared" | "appMoved" | "livesHere" | "run">,
  streams: Pick<DataSockets, "dial">,
): Required<NonNullable<HandlerContext["agentApps"]>> {
  const ask = (scope: RequestScope, lived?: boolean) => (req: MachineRequest, signal: AbortSignal) =>
    supervisor.run(req, { ...scope, signal }, lived);
  return {
    start: (agent, req, scope) => {
      // Before its turn and the check it waits for: it can leave meanwhile.
      const lived = supervisor.livesHere(String(agent.id));
      const prepared = async () => {
        await supervisor.agentPrepared(String(agent.id));
        return user(agent);
      };
      return apps.start(prepared, agent, req, ask(scope, lived), scope.signal, () => supervisor.appMoved(req.app));
    },
    dial: (agent, req, scope) =>
      apps.dial(agent, req, ask(scope), (id, signal) => streams.dial(id, "app", signal), scope.signal),
    stop: (agent, req) => apps.stop(agent, req),
  };
}

const notHanded = (handMs: number) =>
  new Promise<never>((_, reject) => {
    const late = () => reject(new RunnerError("internal", "The agent's worker didn't hand the connection over"));
    setTimeout(late, handMs).unref?.();
  });

// ── The agent's worker ─────────────────────────────────────────────────────

/** Tries of one connection: the loopback guard refuses a source port the app closed in the last 60 s (ADR 0096). */
const CONNECT_TRIES = 6;
const CONNECT_MS = 5_000;
const LOOK_MS = 5_000;
/** What an app prints is kept in one file of at most about this much, looked at this often, and emptied past it. */
export const APP_LOG_BYTES = 8 * 1024 * 1024;
const TIDY_MS = 30_000;
/** A file nobody wrote to for this long is emptied too: its app ended, or says nothing. */
const LOG_KEEP_MS = 7 * 24 * 3600_000;
/** What goes back to the agent of an app that failed. */
const LAST_LINES = 20;
const LAST_BYTES = 64 * 1024;

const LOOPBACK = ["127.0.0.1", "::1"] as const;
/** The addresses a listener that answers on each may be bound to, as ss prints them (`*`: both families). */
const ANSWERS: Record<(typeof LOOPBACK)[number], readonly string[]> = {
  "127.0.0.1": ["127.0.0.1", "0.0.0.0", "*", "::ffff:127.0.0.1", "::ffff:0.0.0.0"],
  "::1": ["::1", "::", "*"],
};
/** The same, as `/proc/net/tcp` and `tcp6` print them. An all-zero one of `tcp6` may answer IPv4 too: they don't say. */
const ANSWERS_HEX: typeof ANSWERS = {
  "127.0.0.1": [
    "0100007F",
    "00000000",
    "0000000000000000FFFF00000100007F",
    "0000000000000000FFFF000000000000",
    "0".repeat(32),
  ],
  "::1": ["00000000000000000000000001000000", "0".repeat(32)],
};

export interface TcpListener {
  address: string;
  port: number;
  /** Its socket's inode: a listener made again on the same port gets another. */
  inode: string;
  /** The processes that hold it; none when they are another user's. */
  pids: number[];
}

/** `ss -Htlnpe`'s listeners. A program's name may hold anything, so every `pid=` of the line counts. */
export function parseListeners(ss: string): TcpListener[] {
  return ss.split("\n").flatMap((line) => {
    const cols = line.trim().split(/\s+/);
    const local = /^(.+):(\d+)$/.exec(cols[3] ?? "");
    if (cols[0] !== "LISTEN" || !local) return [];
    return [
      {
        address: (local[1] as string).replace(/^\[|\]$/g, "").replace(/%.*$/, ""),
        port: Number(local[2]),
        inode: /\sino:(\d+)/.exec(line)?.[1] ?? "",
        pids: [...line.matchAll(/pid=(\d+)/g)].map((m) => Number(m[1])),
      },
    ];
  });
}

/** The inodes of the sockets that listen on `port` and may answer on `host`, from `/proc/net/tcp` and `tcp6`. */
export function listeningInodes(tables: string, port: number, host: (typeof LOOPBACK)[number]): string[] {
  return tables.split("\n").flatMap((line) => {
    const [, local = "", , state, , , , , , inode = ""] = line.trim().split(/\s+/);
    const [address = "", number = ""] = local.split(":");
    if (state !== "0A" || Number.parseInt(number, 16) !== port) return [];
    return ANSWERS_HEX[host].includes(address) ? [inode] : [];
  });
}

/** What the worker needs from the computer: `linux` there, fakes in tests. */
export interface AppsSystem {
  /** `ss -Htlnpe`'s output. */
  listeners(): Promise<string>;
  /** `/proc/<pid>/cgroup`, or empty when there is no such process. */
  cgroup(pid: number): Promise<string>;
  /** `/proc/net/tcp` and `tcp6`. */
  tables(): Promise<string>;
}

const readOr = (file: string) => readFile(file, "utf8").catch(() => "");

const linux: AppsSystem = {
  listeners: () =>
    new Promise((resolve, reject) =>
      execFile(
        "ss",
        ["-Htlnpe"],
        // The agent can freeze it, and only SIGKILL ends what is frozen: every later look waits for this one.
        { timeout: LOOK_MS, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024 },
        (err, stdout) =>
          err
            ? reject(new RunnerError("internal", "This computer can't say what listens on it (ss)"))
            : resolve(stdout),
      ),
    ),
  cgroup: (pid) => readOr(`/proc/${pid}/cgroup`),
  tables: async () => (await Promise.all([readOr("/proc/net/tcp"), readOr("/proc/net/tcp6")])).join("\n"),
};

/** `run`, one at a time: those who ask while it runs share the next one, which starts after they asked. */
function shared<T>(run: () => Promise<T>): () => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  let next: Promise<T> | null = null;
  return () => {
    next ??= last.then(() => {
      next = null;
      const now = run();
      last = now.catch(() => undefined);
      return now;
    });
    return next;
  };
}

/** The worker's side: its agent's apps, as the agent and in its network. */
export class AgentApps {
  private readonly listeners: () => Promise<TcpListener[]>;
  private readonly tables: () => Promise<string>;
  private readonly system: AppsSystem;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(
    private readonly o: {
      /** `<worker home>/apps`: what each app prints, `<id>.log`. */
      dir: string;
      uid: number;
      folder: (agent: AgentScope) => Promise<string>;
      grants: () => Promise<string[]>;
      secrets: (agent: AgentScope) => Promise<{ env: Record<string, string>; redact: (text: string) => string } | null>;
      /** Root moves the program held for the start `turn` into its app's scope (`app.enter`): why it didn't, or nothing. */
      enter: (pid: number, turn: string) => Promise<string | undefined>;
      system?: AppsSystem;
      connect?: (host: string, port: number) => Socket;
    },
  ) {
    this.system = o.system ?? linux;
    this.listeners = shared(async () => parseListeners(await this.system.listeners()));
    this.tables = shared(() => this.system.tables());
    this.timer = setInterval(() => this.tidy(), TIDY_MS);
    this.timer.unref?.();
    this.tidy();
  }

  close() {
    clearInterval(this.timer);
  }

  async start(agent: AgentScope, req: WorkerAppStart): Promise<MachineReplies["app.start"]> {
    if (req.scope === "ended") return { state: "failed", lines: await this.lastLines(agent, req.app) };
    const { host, taken } = await this.look(req.app, req.port);
    if (host) return { state: "ready" };
    if (taken) return { state: "port_taken" };
    if (req.scope !== "alive") await this.launch(agent, req);
    return { state: "starting" };
  }

  /** Connects to the app where it is, and hands root the connection with its ticket. */
  async dial(req: WorkerAppDial): Promise<MachineReplies["app.dial"]> {
    const { host, there, elsewhere } = await this.look(req.app, req.port);
    if (!host) throw new RunnerError("not_found", `The app doesn't listen on port ${req.port} of this computer`);
    const connect = this.o.connect ?? ((h: string, port: number) => createConnection({ host: h, port }));
    const app = await dialAny(Array(CONNECT_TRIES).fill(host), req.port, connect, CONNECT_MS).catch(() => {
      throw new RunnerError("not_found", `The app refused the connection on port ${req.port}`);
    });
    app.on("error", () => undefined);
    // The port may have changed hands since the look, even there and back: only a listener that stayed keeps its socket.
    const now = listeningInodes(await this.tables(), req.port, host).filter((inode) => !elsewhere.includes(inode));
    if (now.sort().join(" ") !== there.sort().join(" ")) {
      app.destroy();
      throw new RunnerError("not_found", `Port ${req.port} changed hands on this computer`);
    }
    // Its `close` is said once, and may have been while the tables were read.
    if (app.destroyed) throw new RunnerError("not_found", "The app closed the connection");
    const root = createConnection(req.socket);
    root.on("error", () => undefined);
    root.on("close", () => app.destroy());
    app.on("close", () => root.end());
    root.write(req.streamId, "latin1");
    root.pipe(app);
    app.pipe(root);
    return { connected: true };
  }

  /**
   * Where the app answers: the first loopback address where every listener that would is held by its scope alone, with
   * the sockets `there` and those of the port that answer `elsewhere`. On the other address may be another agent's program, which this one can't see into: where
   * agents share the computer's network it holds the same number freely. `taken`: nothing of the app's, and a program of
   * this agent's own, or no loopback address free.
   */
  private async look(app: string, port: number) {
    const found = (await this.listeners()).filter((l) => l.port === port);
    const scope = appCgroup(this.o.uid, app);
    const mine = new Set<TcpListener>();
    for (const l of found) {
      const inside = await Promise.all(l.pids.map(async (pid) => isIn(scope, await this.system.cgroup(pid))));
      if (inside.length > 0 && inside.every(Boolean)) mine.add(l);
    }
    const at = LOOPBACK.map((host) => found.filter((l) => ANSWERS[host].includes(l.address)));
    const host = LOOPBACK.find((_, i) => at[i]?.length && at[i].every((l) => mine.has(l)));
    const inodes = (of: TcpListener[]) => of.map((l) => l.inode);
    const others = at.map((there) => there.filter((l) => !mine.has(l)));
    return {
      host,
      there: inodes(found.filter((l) => host && ANSWERS[host].includes(l.address))),
      elsewhere: inodes(found.filter((l) => host && !ANSWERS[host].includes(l.address))),
      taken: others.flat().some((l) => l.pids.length > 0) || others.every((there) => there.length > 0),
    };
  }

  /** The program as `start_task` runs a command, held until root has it in its scope; what can't be there never runs. */
  private async launch(agent: AgentScope, req: WorkerAppStart) {
    const cwd = await folderForAgent(await this.o.folder(agent), await this.o.grants(), req.cwd);
    const held = await commandApproval(req.start, { cwd, own: ownBranches(agent), how: NOBODY_TO_ASK, script: true });
    if (held) throw new RunnerError(held.never ? "not_allowed" : "approval_needed", held.message);
    const secrets = await this.o.secrets(agent);
    mkdirSync(this.o.dir, { recursive: true, mode: 0o700 });
    // Appended to, so emptying it (`tidy`) never leaves a hole. A file and no pipe: a server that logs to a pipe dies
    // at its next line once the runner restarted.
    const { O_WRONLY, O_CREAT, O_TRUNC, O_APPEND } = constants;
    const log = openSync(this.logFile(req.app), O_WRONLY | O_CREAT | O_TRUNC | O_APPEND, 0o600);
    const entered = Promise.withResolvers<string | undefined>();
    try {
      const { file, args } = shellCommand(req.start);
      const child = spawnGated(
        "app",
        file,
        args,
        { cwd, env: { ...process.env, ...secrets?.env }, stdio: ["ignore", log, log], detached: true },
        async (pid) => {
          const refused = await this.o.enter(pid, req.turn).catch(String);
          if (refused) child.kill("SIGKILL");
          entered.resolve(refused);
        },
        2 * ENTER_MS,
      );
      const events = child as unknown as EventEmitter;
      events.on("error", (err: Error) => entered.resolve(err.message));
      events.on("exit", () => entered.resolve("it ended while it was held"));
      child.unref();
      const refused = await entered.promise;
      if (refused) throw new RunnerError("internal", `Couldn't start the app: ${refused}`);
    } finally {
      closeSync(log);
    }
  }

  private logFile(app: string) {
    return path.join(this.o.dir, `${app}.log`);
  }

  private async lastLines(agent: AgentScope, app: string): Promise<string[]> {
    const { text } = readTail(this.logFile(app), LAST_BYTES);
    const secrets = await this.o.secrets(agent);
    return redactCommon(secrets?.redact(text) ?? text)
      .split("\n")
      .filter((line) => line.trim())
      .slice(-LAST_LINES)
      .map((line) => line.slice(0, TASK_LIMITS.line));
  }

  /** Empties, never removes: an app that still runs writes on in the same file. */
  private tidy() {
    let names: string[] = [];
    try {
      names = readdirSync(this.o.dir);
    } catch {
      // no app yet
    }
    for (const name of names) {
      const file = path.join(this.o.dir, name);
      try {
        const { size, mtimeMs } = statSync(file);
        if (size > APP_LOG_BYTES || (size > 0 && mtimeMs < Date.now() - LOG_KEEP_MS)) truncateSync(file);
      } catch {
        // gone meanwhile
      }
    }
  }
}

const NOBODY_TO_ASK = "An app starts with nobody there to ask: leave this out of the command that runs it.";

/** Whether `/proc/<pid>/cgroup` says exactly that cgroup or one below it: an agent may give a unit of its own any name. */
function isIn(cgroup: string, text: string): boolean {
  const own = cgroupIn(text) ?? "";
  return own === cgroup || own.startsWith(`${cgroup}/`);
}
