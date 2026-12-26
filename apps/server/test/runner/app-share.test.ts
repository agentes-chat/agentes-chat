import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import path from "node:path";
import { PassThrough } from "node:stream";
import {
  APP_SHARE,
  APPS_PROTOCOL,
  MACHINE_PROTOCOL_VERSION,
  type MachineRequest,
  parseRunnerFrame,
  parseServerFrame,
} from "@agenteschat/adapters/machine-protocol";
import { AGENT_USERS_FILE, type AgentUser, adbServerPort } from "../../runner/agent-users";
import {
  AgentApps,
  APP_LOG_BYTES,
  AppShare,
  type AppsSystem,
  appOps,
  listeningInodes,
  parseListeners,
  type WorkerAppDial,
  type WorkerAppStart,
} from "../../runner/app-share";
import { browserPortsForUid } from "../../runner/browser-ports";
import { RunnerError } from "../../runner/errors";
import {
  type HandlerContext,
  handleRequest,
  MAX_IN_FLIGHT,
  NEW_WORK_OPS,
  RequestRunner,
  type RequestScope,
} from "../../runner/handlers";
import type { DataListener, DataSocket } from "../../runner/streams";
import { Supervisor, type SupervisorOptions, type WorkerState } from "../../runner/supervisor";
import { runWorker } from "../../runner/worker";
import { errorCode, removeDirs, tempDir, waitFor } from "./helpers";

/**
 * An agent's app on the computer (ADR 0342): the sockets, the bytes and the programs are real, and what only Linux has
 * (`ss`, `/proc`, systemd's scopes) is played by `Computer`. The real ones are in `isolation.root.test.ts`.
 */

const posix = process.platform !== "win32";
const dirs: string[] = [];
const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  removeDirs(dirs);
});
const newDir = (prefix: string) => {
  const dir = tempDir(prefix);
  dirs.push(dir);
  return dir;
};

const ANA = { id: "a1b2c3d4-0000-4000-8000-000000000001", handle: "ana", name: "Ana" };
const BIA = { id: "b2c3d4e5-0000-4000-8000-000000000002", handle: "bia", name: "Bia" };
const UID = 21000;
const USERS: AgentUser[] = [
  { id: ANA.id, user: "ag-a1b2c3d4", uid: UID },
  { id: BIA.id, user: "ag-b2c3d4e5", uid: 21001 },
];
const userOf = (agent: { id: string }) => USERS.find((u) => u.id === agent.id) as AgentUser;
const APP_A = "0193f6b4-1111-7000-8000-00000000000a";
const APP_B = "0193f6b4-2222-7000-8000-00000000000b";
const STREAM = "s".repeat(43);
const TOKEN = "agm_not-a-real-token";
const BIG = 5_000_000;

const SLICE = `/agents.slice/agents-${UID}.slice`;
const scopeOf = (app: string) => `${SLICE}/agents-${UID}-app.slice/agentes-app-${app}.scope`;
/** One of the agent's programs that isn't an app's. */
const UNSHOWN = `${SLICE}/run-r1.scope`;

interface Listener {
  address: string;
  port: number;
  inode: number;
  /** The program's cgroup, by pid; none: another agent's, whose processes ss can't name. */
  pids: Record<number, string>;
  name?: string;
}

const TABLE_ADDRESS: Record<string, string> = {
  "127.0.0.1": "0100007F",
  "0.0.0.0": "00000000",
  "::1": "00000000000000000000000001000000",
  "::": "0".repeat(32),
  "*": "0".repeat(32),
  "::ffff:127.0.0.1": "0000000000000000FFFF00000100007F",
  "10.0.0.5": "0500000A",
  "127.0.0.2": "0200007F",
};

/** What `ss` and `/proc` say on a computer with these listeners. */
class Computer implements AppsSystem {
  readonly on: Listener[] = [];
  looks = 0;
  /** Just before `/proc/net/tcp` is read, which is after the connection. */
  meanwhile: () => unknown = () => {};
  /** What `ss` waits for. */
  looking: Promise<void> = Promise.resolve();

  listen(address: string, port: number, pids: Listener["pids"], name = "node") {
    const l: Listener = { address, port, inode: 5000 + this.on.length, pids, name };
    this.on.push(l);
    return l;
  }

  async listeners() {
    this.looks++;
    const said = this.on.map((l) => {
      const held = Object.keys(l.pids).map((pid) => `("${l.name}",pid=${pid},fd=20)`);
      const users = held.length ? `users:(${held.join(",")}) ` : "";
      const local = l.address.includes(":") ? `[${l.address}]` : l.address;
      return `LISTEN 0      511    ${local}:${l.port}   0.0.0.0:*    ${users}uid:${UID} ino:${l.inode} sk:7a cgroup:/x <->`;
    });
    await Bun.sleep(5);
    await this.looking;
    return `${said.join("\n")}\n`;
  }

  async cgroup(pid: number) {
    const cgroup = this.on.map((l) => l.pids[pid]).find(Boolean);
    return cgroup ? `0::${cgroup}\n` : "";
  }

  async tables() {
    await this.meanwhile();
    const hex = (n: number) => n.toString(16).toUpperCase().padStart(4, "0");
    const rows = this.on.map(
      (l, i) =>
        `   ${i}: ${TABLE_ADDRESS[l.address]}:${hex(l.port)} 00000000:0000 0A 00000000:00000000 00:00000000 00000000 ${UID}        0 ${l.inode} 1 0 100 0 0 10 0`,
    );
    return ["  sl  local_address rem_address   st tx_queue", ...rows].join("\n");
  }
}

/** The app's program on 127.0.0.1: says what it hears, uppercased. */
async function program() {
  const heard: string[] = [];
  let connections = 0;
  const conns: Socket[] = [];
  const server = createServer((conn) => {
    connections++;
    conns.push(conn);
    conn.on("error", () => undefined);
    conn.on("data", (d: Buffer) => {
      heard.push(d.toString());
      conn.write(d.toString().toUpperCase());
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => server.close());
  return { port: (server.address() as { port: number }).port, heard, conns, connections: () => connections };
}

/** Root's Unix socket, as the worker sees it: each connection's bytes. */
async function rootSocket() {
  const socket = path.join(newDir("ap-"), "s");
  const got: { conn: Socket; text: string }[] = [];
  const server = createServer((conn) => {
    const entry = { conn, text: "" };
    got.push(entry);
    conn.on("error", () => undefined);
    conn.on("data", (d: Buffer) => {
      entry.text += d.toString();
    });
  });
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  cleanup.push(() => {
    for (const { conn } of got) conn.destroy();
    server.close();
  });
  return { socket, got };
}

function agentApps(system: AppsSystem, over: Partial<ConstructorParameters<typeof AgentApps>[0]> = {}) {
  const dir = newDir("apps-");
  const apps = new AgentApps({
    dir: path.join(dir, "apps"),
    uid: UID,
    folder: async () => dir,
    grants: async () => [],
    secrets: async () => null,
    enter: async () => undefined,
    system,
    ...over,
  });
  cleanup.push(() => apps.close());
  return { apps, dir };
}

const dialOf = (app: string, port: number, socket: string): WorkerAppDial => ({
  op: "app.dial",
  app,
  port,
  streamId: STREAM,
  socket,
});
const startOf = (port: number, start: string, scope: WorkerAppStart["scope"] = "gone"): WorkerAppStart => ({
  op: "app.start",
  app: APP_A,
  port,
  start,
  scope,
  turn: "t1",
});

test("ss's listeners: every address form, no process of another user's, and a name that looks like a process", () => {
  const line = (local: string, users: string) =>
    `LISTEN 0 511 ${local} 0.0.0.0:* ${users}uid:21000 ino:41 sk:1 cgroup:/x <->`;
  const read = (local: string, users = 'users:(("node",pid=7,fd=3)) ') => parseListeners(line(local, users))[0];
  expect(read("127.0.0.1:3000")).toEqual({ address: "127.0.0.1", port: 3000, inode: "41", pids: [7] });
  expect(read("[::1]:3000")?.address).toBe("::1");
  expect(read("[::ffff:127.0.0.1]:3000")?.address).toBe("::ffff:127.0.0.1");
  expect(read("*:3000")?.address).toBe("*");
  expect(read("127.0.0.53%lo:3000")?.address).toBe("127.0.0.53");
  expect(read("127.0.0.1:3000", "")?.pids).toEqual([]);
  expect(read("127.0.0.1:3000", 'users:(("x",pid=9,",pid=7,fd=3)) ')?.pids).toEqual([9, 7]);
  expect(parseListeners("\nsomething else\n")).toEqual([]);
});

test("the listening sockets of a port, IPv4 and IPv6, never a connection's or another port's", () => {
  const row = (local: string, state: string, inode: number) =>
    `   0: ${local} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000 21000        0 ${inode} 1 0`;
  const tables = [
    row("0100007F:0BB8", "0A", 12),
    row("0100007F:0BB8", "01", 13),
    row("0100007F:0BB9", "0A", 14),
    row("00000000000000000000000001000000:0BB8", "0A", 11),
  ].join("\n");
  expect(listeningInodes(tables, 3000, "127.0.0.1")).toEqual(["12"]);
  expect(listeningInodes(tables, 3000, "::1")).toEqual(["11"]);
  // Every way to listen that answers there; an all-zero IPv6 address may answer both.
  const [mapped, any4, mappedAny, any6] = [
    "0000000000000000FFFF00000100007F",
    "00000000",
    "0000000000000000FFFF000000000000",
    "0".repeat(32),
  ];
  const all = [mapped, any4, mappedAny, any6, "0500000A"]
    .map((address, i) => row(`${address}:0BB8`, "0A", i))
    .join("\n");
  expect(listeningInodes(all, 3000, "127.0.0.1")).toEqual(["0", "1", "2", "3"]);
  expect(listeningInodes(all, 3000, "::1")).toEqual(["3"]);
});

test.if(posix)(
  "which program a connection reaches: the app's own scope on a loopback address, or nothing",
  async () => {
    const app = await program();
    const mine = { 70: scopeOf(APP_A) };
    /** Where the app was reached with these listeners on its port, or the error. */
    const reached = async (...listeners: [address: string, pids: Listener["pids"], name?: string][]) => {
      const computer = new Computer();
      for (const [address, pids, name] of listeners) computer.listen(address, 4100, pids, name);
      const hosts: string[] = [];
      const { apps } = agentApps(computer, {
        connect: (host) => {
          hosts.push(host);
          return createConnection({ host: "127.0.0.1", port: app.port });
        },
      });
      const { socket } = await rootSocket();
      const code = await errorCode(() => apps.dial(dialOf(APP_A, 4100, socket)));
      return code === "ok" ? hosts[0] : code;
    };

    expect(await reached(["127.0.0.1", mine])).toBe("127.0.0.1");
    expect(await reached(["0.0.0.0", mine])).toBe("127.0.0.1");
    expect(await reached(["*", mine])).toBe("127.0.0.1");
    // How a Java server bound to localhost, or Node asked for that address, listens.
    expect(await reached(["::ffff:127.0.0.1", mine])).toBe("127.0.0.1");
    expect(await reached(["::1", mine])).toBe("::1");
    expect(await reached(["::", mine])).toBe("::1");
    expect(await reached(["127.0.0.1", { 70: `${scopeOf(APP_A)}/below` }])).toBe("127.0.0.1");

    // Not on loopback, or not there at all.
    expect(await reached(["10.0.0.5", mine])).toBe("not_found");
    expect(await reached(["127.0.0.2", mine])).toBe("not_found");
    expect(await reached()).toBe("not_found");

    // Its port taken by a program nobody showed, or by another app, or shared with one.
    expect(await reached(["127.0.0.1", { 80: UNSHOWN }])).toBe("not_found");
    expect(await reached(["127.0.0.1", { 80: scopeOf(APP_B) }])).toBe("not_found");
    expect(await reached(["127.0.0.1", mine], ["127.0.0.1", { 80: UNSHOWN }])).toBe("not_found");
    expect(await reached(["127.0.0.1", { ...mine, 80: UNSHOWN }])).toBe("not_found");
    expect(await reached(["127.0.0.1", { 80: UNSHOWN }, 'x",pid=70,'])).toBe("not_found");

    // Another agent with the same number on the other address changes nothing; on the app's own it does.
    expect(await reached(["127.0.0.1", mine], ["::1", {}])).toBe("127.0.0.1");
    expect(await reached(["127.0.0.1", mine], ["::", {}])).toBe("127.0.0.1");
    expect(await reached(["127.0.0.1", {}], ["::1", mine])).toBe("::1");
    expect(await reached(["127.0.0.1", {}])).toBe("not_found");

    // The scope's whole path: the agent names units of its own manager as it likes.
    const manager = `${SLICE}/agentes-containers-${UID}.service/app.slice/agentes-app-${APP_A}.scope`;
    expect(await reached(["127.0.0.1", { 80: manager }])).toBe("not_found");
    expect(await reached(["127.0.0.1", { 80: `${scopeOf(APP_A)}x` }])).toBe("not_found");
    expect(await reached(["127.0.0.1", { 80: scopeOf(APP_A).replaceAll(String(UID), "21001") }])).toBe("not_found");
  },
);

test.if(posix)("the port changing hands between the look and the connection: nothing passes either way", async () => {
  const app = await program();
  const { socket, got } = await rootSocket();
  const computer = new Computer();
  const held = computer.listen("127.0.0.1", app.port, { 70: scopeOf(APP_A) });
  const { apps } = agentApps(computer);
  // There and back within one check: the app's own scope holds the port again, on another socket.
  computer.meanwhile = () => {
    held.inode = 9999;
  };
  expect(await errorCode(() => apps.dial(dialOf(APP_A, app.port, socket)))).toBe("not_found");
  // Another listener beside it, as a port shared by two programs has.
  computer.meanwhile = () => {
    if (computer.on.length === 1) computer.listen("0.0.0.0", app.port, { 80: UNSHOWN });
  };
  expect(await errorCode(() => apps.dial(dialOf(APP_A, app.port, socket)))).toBe("not_found");
  expect(got).toHaveLength(0);
  expect(app.heard).toEqual([]);

  // The same number on the other loopback address, taken and let go by whoever holds it, is no change of the app's.
  computer.on.splice(1);
  computer.meanwhile = () => computer.listen("::1", app.port, {});
  expect(await errorCode(() => apps.dial(dialOf(APP_A, app.port, socket)))).toBe("ok");
  computer.on.splice(1);
  computer.listen("::", app.port, {});
  computer.meanwhile = () => computer.on.splice(1);
  expect(await errorCode(() => apps.dial(dialOf(APP_A, app.port, socket)))).toBe("ok");
  got.splice(0);

  computer.meanwhile = () => {};
  expect(await apps.dial(dialOf(APP_A, app.port, socket))).toEqual({ connected: true });
  await waitFor(() => got[0]?.text === STREAM);
});

test.if(posix)("a connection that ends on either side ends on the other, also while the port is checked", async () => {
  const app = await program();
  const { socket, got } = await rootSocket();
  const computer = new Computer();
  computer.listen("127.0.0.1", app.port, { 70: scopeOf(APP_A) });
  const mine: Socket[] = [];
  const { apps } = agentApps(computer, {
    connect: (host, port) => {
      const conn = createConnection({ host, port });
      mine.push(conn);
      return conn;
    },
  });
  const dial = () => apps.dial(dialOf(APP_A, app.port, socket));
  // Reset, as a program killed with bytes unread leaves its connections: no end of its stream comes first.
  computer.meanwhile = async () => {
    await waitFor(() => app.conns.length === 1);
    app.conns[0]?.resetAndDestroy();
    await waitFor(() => mine[0]?.destroyed === true);
  };
  expect(await errorCode(dial)).toBe("not_found");
  expect(got).toHaveLength(0);
  computer.meanwhile = () => {};

  await dial();
  await waitFor(() => got[0]?.text === STREAM && app.conns.length === 2);
  app.conns[1]?.resetAndDestroy();
  await waitFor(() => got[0]?.conn.destroyed === true);

  // A program that never answers the end of a connection with its own.
  const deaf = createServer({ allowHalfOpen: true }, (conn) => {
    conn.on("error", () => undefined);
    cleanup.push(() => conn.destroy());
  });
  await new Promise<void>((resolve) => deaf.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => deaf.close());
  const { port } = deaf.address() as { port: number };
  computer.listen("127.0.0.1", port, { 71: scopeOf(APP_A) });
  await apps.dial(dialOf(APP_A, port, socket));
  await waitFor(() => got[1]?.text === STREAM);
  got[1]?.conn.destroy();
  await waitFor(() => mine[2]?.destroyed === true);
});

test.if(posix)("a refused connection is tried again at once, five times at most", async () => {
  const app = await program();
  const gone = createServer();
  await new Promise<void>((resolve) => gone.listen(0, "127.0.0.1", resolve));
  const dead = (gone.address() as { port: number }).port;
  await new Promise((resolve) => gone.close(resolve));
  const computer = new Computer();
  computer.listen("127.0.0.1", 4100, { 70: scopeOf(APP_A) });
  const { socket } = await rootSocket();
  const after = async (refusals: number) => {
    let tries = 0;
    const { apps } = agentApps(computer, {
      connect: () => createConnection({ host: "127.0.0.1", port: tries++ < refusals ? dead : app.port }),
    });
    return [await errorCode(() => apps.dial(dialOf(APP_A, 4100, socket))), tries];
  };
  expect(await after(5)).toEqual(["ok", 6]);
  expect(await after(6)).toEqual(["not_found", 6]);
});

test.if(posix)(
  "connections that come together share one look; one that comes during it waits for the next",
  async () => {
    const app = await program();
    const computer = new Computer();
    computer.listen("127.0.0.1", app.port, { 70: scopeOf(APP_A) });
    const { apps } = agentApps(computer);
    const { socket, got } = await rootSocket();
    const dial = () => apps.dial(dialOf(APP_A, app.port, socket));
    const first = Array.from({ length: 20 }, dial);
    await waitFor(() => computer.looks === 1);
    const second = Array.from({ length: 10 }, dial);
    await Promise.all([...first, ...second]);
    expect(computer.looks).toBe(2);
    await waitFor(() => got.length === 30);
  },
);

test.if(posix)(
  "a start: the command in the folder asked, its output in a file, held until root has it in its scope",
  async () => {
    const computer = new Computer();
    const entered: [number, string][] = [];
    let ran = false;
    const { apps, dir } = agentApps(computer, {
      enter: async (pid, turn) => {
        await Bun.sleep(50);
        ran = readFileSync(path.join(dir, "apps", `${APP_A}.log`), "utf8") !== "";
        entered.push([pid, turn]);
        return undefined;
      },
      secrets: async () => ({
        env: { SHOP_KEY: "not-a-real-secret" },
        redact: (text) => text.replaceAll("not-a-real-secret", "[secret]"),
      }),
    });
    mkdirSync(path.join(dir, "shop"));
    // A pipe to the runner would kill a server at its next line once the runner restarts.
    const start = `basename "$PWD"; [ -f /dev/fd/1 ] && [ -f /dev/fd/2 ] && echo file; echo "key $SHOP_KEY"; echo gone >&2; exit 3`;
    expect(await apps.start(ANA, { ...startOf(4100, start), cwd: "shop" })).toEqual({ state: "starting" });
    expect(ran).toBe(false);
    expect(entered.map(([, turn]) => turn)).toEqual(["t1"]);
    const log = path.join(dir, "apps", `${APP_A}.log`);
    await waitFor(() => readFileSync(log, "utf8").includes("gone"));
    expect(statSync(log).mode & 0o777).toBe(0o600);
    expect(await apps.start(ANA, startOf(4100, start, "ended"))).toEqual({
      state: "failed",
      lines: ["shop", "file", "key [secret]", "gone"],
    });

    expect(await errorCode(() => apps.start(ANA, { ...startOf(4100, "true"), cwd: "nowhere" }))).toBe("not_found");
    const file = path.relative(dir, log);
    expect(await errorCode(() => apps.start(ANA, { ...startOf(4100, "true"), cwd: file }))).toBe("bad_request");
    expect(await errorCode(() => apps.start(ANA, { ...startOf(4100, "true"), cwd: "../.." }))).not.toBe("ok");
    // What a person would have to approve never runs with nobody to ask.
    expect(await errorCode(() => apps.start(ANA, startOf(4100, "git push origin main")))).toBe("approval_needed");
    expect(entered).toHaveLength(1);
  },
);

test.if(posix)("a program root couldn't move into its scope never runs", async () => {
  const { apps, dir } = agentApps(new Computer(), { enter: async () => "systemd didn't move it" });
  await expect(apps.start(ANA, startOf(4100, "touch ran"))).rejects.toThrow("systemd didn't move it");
  await Bun.sleep(200);
  expect(await Bun.file(path.join(dir, "ran")).exists()).toBe(false);
});

test.if(posix)("a held program that is killed fails its start at once, and never runs", async () => {
  const kill = (pid: number) => process.kill(pid, "SIGKILL");
  const enters: ((pid: number) => Promise<string | undefined>)[] = [
    // Root then finds no such process, or never answers.
    async (pid) => {
      kill(pid);
      await Bun.sleep(100);
      return "That isn't this agent's process";
    },
    (pid) => {
      kill(pid);
      return new Promise(() => {});
    },
  ];
  for (const enter of enters) {
    const { apps, dir } = agentApps(new Computer(), { enter });
    const at = Date.now();
    expect(await errorCode(() => apps.start(ANA, startOf(4100, "touch ran")))).toBe("internal");
    expect(Date.now() - at).toBeLessThan(2000);
    expect(existsSync(path.join(dir, "ran"))).toBe(false);
  }
});

test("a start looks at the port first: ready, still starting, or held by another program of the agent's", async () => {
  const cases: [Listener["pids"] | null, string, string][] = [
    [{ 70: scopeOf(APP_A) }, "alive", "ready"],
    [null, "alive", "starting"],
    [{ 80: UNSHOWN }, "gone", "port_taken"],
    [{ 80: scopeOf(APP_B) }, "gone", "port_taken"],
    [{ 80: UNSHOWN }, "alive", "port_taken"],
  ];
  for (const [pids, scope, state] of cases) {
    const computer = new Computer();
    if (pids) computer.listen("127.0.0.1", 4100, pids);
    const { apps } = agentApps(computer, {
      enter: async () => {
        throw new Error("nothing is started");
      },
    });
    expect(await apps.start(ANA, startOf(4100, "true", scope as WorkerAppStart["scope"]))).toEqual({
      state: state as "ready",
    });
  }
  // Another agent on one loopback address leaves the other free; on both, there is no room for the app.
  const other = new Computer();
  other.listen("::1", 4100, {});
  let started = 0;
  const { apps } = agentApps(other, {
    enter: async () => {
      started++;
      return undefined;
    },
  });
  if (posix) expect(await apps.start(ANA, startOf(4100, "true"))).toEqual({ state: "starting" });
  other.listen("127.0.0.1", 4100, {});
  expect(await apps.start(ANA, startOf(4100, "true"))).toEqual({ state: "port_taken" });
  expect(started).toBe(posix ? 1 : 0);
});

test("what an app prints is kept in bounds: a file past its size, or left alone for a week, is emptied in place", () => {
  const dir = path.join(newDir("apps-"), "apps");
  mkdirSync(dir);
  const file = (name: string, bytes: number, days = 0) => {
    writeFileSync(path.join(dir, name), Buffer.alloc(bytes, "x"));
    const at = new Date(Date.now() - days * 24 * 3600_000);
    utimesSync(path.join(dir, name), at, at);
  };
  file("big.log", APP_LOG_BYTES + 1);
  file("old.log", 10, 8);
  file("fresh.log", 10);
  agentApps(new Computer(), { dir });
  const size = (name: string) => statSync(path.join(dir, name)).size;
  expect([size("big.log"), size("old.log"), size("fresh.log")]).toEqual([0, 0, 10]);
});

test.if(posix)(
  "a look whose ss is frozen ends in its time, and the next one looks",
  async () => {
    const bin = newDir("bin-");
    const ss = (script: string) => writeFileSync(path.join(bin, "ss"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    const before = process.env.PATH;
    process.env.PATH = `${bin}:${before}`;
    cleanup.push(() => {
      process.env.PATH = before;
    });
    const { apps } = agentApps(new Computer(), { system: undefined });
    ss("kill -STOP $$");
    expect(await errorCode(() => apps.start(ANA, startOf(4100, "true", "alive")))).toBe("internal");
    ss("exit 0");
    expect(await apps.start(ANA, startOf(4100, "true", "alive"))).toEqual({ state: "starting" });
  },
  15_000,
);

test.if(posix)("a file emptied while its app writes goes on from its start", async () => {
  const { apps, dir } = agentApps(new Computer());
  await apps.start(ANA, startOf(4100, "echo one; until [ -f go ]; do sleep 0.02; done; echo two"));
  const log = path.join(dir, "apps", `${APP_A}.log`);
  await waitFor(() => readFileSync(log, "utf8") === "one\n");
  truncateSync(log);
  writeFileSync(path.join(dir, "go"), "");
  await waitFor(() => statSync(log).size > 0);
  expect(readFileSync(log, "utf8")).toBe("two\n");
});

/** Root's side over a worker that answers as told, and scopes the test fills. */
function share(over: Partial<ConstructorParameters<typeof AppShare>[0]> = {}) {
  const home = newDir("as-");
  writeFileSync(path.join(home, AGENT_USERS_FILE), JSON.stringify(USERS));
  const scopes = new Set<string>();
  const ran: string[][] = [];
  const clock = { now: 1_000_000 };
  const asked: (WorkerAppStart | WorkerAppDial)[] = [];
  let sticks = false;
  const root = new AppShare({
    home,
    runDir: path.join(home, "r"),
    gid: () => process.getgid?.() ?? 0,
    system: {
      populated: (cgroup) => scopes.has(cgroup),
      now: () => clock.now,
      run: async (argv) => {
        ran.push(argv);
        if (!sticks) for (const s of [...scopes]) if (s.endsWith(`/${argv.at(-1)}`)) scopes.delete(s);
        return 0;
      },
    },
    ...over,
  });
  cleanup.push(() => root.close());
  const starts = (answer: (req: WorkerAppStart) => "starting" | "ready" | "failed" | "port_taken") => {
    return (req: { app?: string; port?: number; start?: string } = {}) =>
      root.start(
        async () => USERS[0] as AgentUser,
        ANA,
        { op: "app.start", app: APP_A, port: 4100, start: "bun run dev", ...req },
        async (sent) => {
          const r = sent as WorkerAppStart;
          asked.push(r);
          return { state: answer(r) };
        },
        new AbortController().signal,
      );
  };
  return { root, scopes, ran, clock, asked, starts, stick: () => (sticks = true) };
}

/** A data socket in memory: what was sent on it, and a way to play the server's side. */
function fakeData() {
  const sent: Uint8Array[] = [];
  let listener: DataListener | null = null;
  let closed = false;
  const socket: DataSocket = {
    send: (data) => {
      if (typeof data !== "string") sent.push(data);
    },
    close: () => {
      if (closed) return;
      closed = true;
      listener?.closed();
    },
    bufferedAmount: 0,
    listen: (on) => {
      listener = on;
    },
  };
  return {
    socket,
    text: () => Buffer.concat(sent).toString(),
    size: () => sent.reduce((n, piece) => n + piece.byteLength, 0),
    peer: (text: string) => listener?.bytes(new TextEncoder().encode(text)),
    isClosed: () => closed,
  };
}

test("ports that are never an app's, and what isn't an app at all, are refused before the worker hears of them", async () => {
  const t = share();
  const start = t.starts(() => "ready");
  const { cdp, stream } = browserPortsForUid(UID);
  const refusedDial = (port: number, app = APP_A) =>
    errorCode(() =>
      t.root.dial(
        ANA,
        { op: "app.dial", app, port, streamId: STREAM },
        async (r) => t.asked.push(r as WorkerAppDial),
        async () => fakeData().socket,
        new AbortController().signal,
      ),
    );
  for (const port of [0, 22, 80, 1023, 65536, 3000.5, cdp, stream, adbServerPort(UID)]) {
    expect(await errorCode(() => start({ port }))).toBe("bad_request");
    expect(await refusedDial(port)).toBe("bad_request");
  }
  expect(await errorCode(() => start({ app: "../x" }))).toBe("bad_request");
  expect(await refusedDial(4100, "x")).toBe("bad_request");
  expect(await errorCode(() => start({ start: " " }))).toBe("bad_request");
  expect(await errorCode(() => start({ start: "x".repeat(APP_SHARE.command + 1) }))).toBe("bad_request");
  expect(t.asked).toEqual([]);
  expect(await start({ port: 1024 })).toEqual({ state: "ready" });
});

test("a start that fails says so once, then starts again; one that already ran and ended just starts", async () => {
  const t = share();
  let listens = false;
  const start = t.starts((r) => (r.scope === "ended" ? "failed" : listens ? "ready" : "starting"));
  const scopes = () => t.asked.map((r) => (r as WorkerAppStart).scope);
  expect(await start()).toEqual({ state: "starting" });
  t.scopes.add(scopeOf(APP_A));
  expect(await start()).toEqual({ state: "starting" });
  t.scopes.clear();
  expect(await start()).toEqual({ state: "failed" });
  expect(await start()).toEqual({ state: "starting" });
  expect(scopes()).toEqual(["gone", "alive", "ended", "gone"]);

  t.scopes.add(scopeOf(APP_A));
  listens = true;
  expect(await start()).toEqual({ state: "ready" });
  t.scopes.clear();
  listens = false;
  expect(await start()).toEqual({ state: "starting" });
  expect(scopes().slice(4)).toEqual(["alive", "gone"]);
});

test("a slow start: five minutes without listening ends it, counted again from the last time it listened", async () => {
  const t = share();
  let listens = false;
  const start = t.starts((r) => (r.scope === "ended" ? "failed" : listens ? "ready" : "starting"));
  /** Asked every half a minute for all of `ms`: the last answer. */
  const waited = async (ms: number) => {
    let reply = await start();
    for (const end = t.clock.now + ms; t.clock.now < end; ) {
      expect(reply).toEqual({ state: "starting" });
      t.clock.now = Math.min(end, t.clock.now + 30_000);
      reply = await start();
    }
    return reply;
  };
  await start();
  t.scopes.add(scopeOf(APP_A));
  expect(await waited(APP_SHARE.startMs - 1)).toEqual({ state: "starting" });
  listens = true;
  expect(await start()).toEqual({ state: "ready" });
  t.clock.now += 24 * 3600_000;
  listens = false;
  expect(await waited(APP_SHARE.startMs - 1)).toEqual({ state: "starting" });
  // Nobody asked for an hour: it wasn't waited for, so one look that finds it not listening ends nothing.
  t.clock.now += 3600_000;
  expect(await start()).toEqual({ state: "starting" });
  expect(t.ran).toEqual([]);
  expect(await waited(APP_SHARE.startMs)).toEqual({ state: "failed" });
  expect(t.ran).toEqual([["/usr/bin/systemctl", "stop", `agentes-app-${APP_A}.scope`]]);
  expect(t.scopes.size).toBe(0);
  // Ended since, with nobody waiting: opened again, it starts instead of telling an old failure.
  await start();
  t.clock.now += 3600_000;
  expect(await start()).toEqual({ state: "starting" });
});

test("stop ends the agent's own app's scope and says whether anything is left; never another agent's", async () => {
  const t = share();
  const stop = (agent = ANA) => t.root.stop(agent, { op: "app.stop", app: APP_A });
  t.scopes.add(scopeOf(APP_A));
  expect(await stop(BIA)).toEqual({ stopped: true });
  expect(await stop({ ...ANA, id: "c0000000-0000-4000-8000-000000000003" })).toEqual({ stopped: true });
  expect(t.ran).toEqual([]);
  expect(await stop()).toEqual({ stopped: true });
  expect(t.ran).toHaveLength(1);
  expect(await stop()).toEqual({ stopped: true });
  expect(t.ran).toHaveLength(1);
  t.scopes.add(scopeOf(APP_A));
  t.stick();
  expect(await stop()).toEqual({ stopped: false });
  expect(await errorCode(() => t.root.stop(ANA, { op: "app.stop", app: "x.scope other" }))).toBe("bad_request");
});

test("stop never waits for a worker that says nothing: the starts before it end, the next one asks again", async () => {
  const t = share();
  t.scopes.add(scopeOf(APP_A));
  let asked = 0;
  const start = (agent = 0, signal = new AbortController().signal) =>
    errorCode(() =>
      t.root.start(
        async () => USERS[agent] as AgentUser,
        agent ? BIA : ANA,
        { op: "app.start", app: APP_A, port: 4100, start: "bun run dev" },
        () => {
          asked++;
          return new Promise(() => {});
        },
        signal,
      ),
    );
  const first = start();
  const second = start();
  // Another agent's request names no app of this one's.
  const other = new AbortController();
  const theirs = start(1, other.signal);
  await waitFor(() => asked === 2);
  expect(await t.root.stop(ANA, { op: "app.stop", app: APP_A })).toEqual({ stopped: true });
  expect(t.ran).toHaveLength(1);
  expect(await Promise.all([first, second])).toEqual(["internal", "internal"]);
  // The second never reached the worker.
  expect(asked).toBe(2);
  expect(await Promise.race([theirs, Bun.sleep(50).then(() => "still asked")])).toBe("still asked");
  other.abort();
  expect(await theirs).toBe("internal");
  expect(await t.starts(() => "starting")()).toEqual({ state: "starting" });

  // An agent whose user isn't made yet, which its start waits for.
  const eve = { ...ANA, id: "c0000000-0000-4000-8000-000000000003" };
  const req = { op: "app.start" as const, app: APP_A, port: 4100, start: "bun run dev" };
  const making = () => new Promise<never>(() => {});
  const early = errorCode(() => t.root.start(making, eve, req, making, new AbortController().signal));
  expect(await t.root.stop(eve, { op: "app.stop", app: APP_A })).toEqual({ stopped: true });
  expect(await early).toBe("internal");
});

test("a worker that says nothing is given up after its time, or as soon as the server cancels, and keeps no place", async () => {
  const t = share({ limits: { perAgent: 1, perComputer: 1, workerMs: 100 } });
  const signals: AbortSignal[] = [];
  const silent = (_req: unknown, signal: AbortSignal) => {
    signals.push(signal);
    return new Promise<never>(() => {});
  };
  const req = { op: "app.start" as const, app: APP_A, port: 4100, start: "bun run dev" };
  const never = new AbortController().signal;
  await expect(t.root.start(async () => USERS[0] as AgentUser, ANA, req, silent, never)).rejects.toThrow(
    "didn't answer in time",
  );
  expect(signals[0]?.aborted).toBe(true);
  const dial = (signal: AbortSignal, root = t.root) =>
    root.dial(
      ANA,
      { op: "app.dial", app: APP_A, port: 4100, streamId: STREAM },
      silent,
      async () => fakeData().socket,
      signal,
    );
  await expect(dial(never)).rejects.toThrow("didn't answer in time");
  const slow = share({ limits: { perAgent: 1, perComputer: 1 } });
  for (let i = 0; i < 3; i++) {
    const cancel = new AbortController();
    const dialed = errorCode(() => dial(cancel.signal, slow.root));
    const before = signals.length;
    await waitFor(() => signals.length > before);
    cancel.abort();
    expect(await dialed).toBe("internal");
  }
});

test("a start given up ends what root was moving into the scope, whatever the worker does, and never an app that runs", async () => {
  const t = share();
  const given = (moved?: () => Promise<boolean>) => {
    const req = { op: "app.start" as const, app: APP_A, port: 4100, start: "bun run dev" };
    const cancel = AbortSignal.timeout(20);
    return errorCode(() =>
      t.root.start(
        async () => USERS[0] as AgentUser,
        ANA,
        req,
        () => new Promise(() => {}),
        cancel,
        moved,
      ),
    );
  };
  const intoScope = async () => {
    t.scopes.add(scopeOf(APP_A));
    return true;
  };
  expect(await given(intoScope)).toBe("internal");
  expect(t.scopes.size).toBe(0);
  await intoScope();
  expect(await given()).toBe("internal");
  expect(t.scopes.size).toBe(1);
});

/** Root's dial with a worker that hands over a connection of its own: root is given no other way to the app. */
function dials(t: ReturnType<typeof share>, agent = ANA) {
  const conns: Socket[] = [];
  const go = async (o: { hand?: boolean; data?: () => Promise<DataSocket>; port?: number } = {}) => {
    const data = fakeData();
    await t.root.dial(
      agent,
      { op: "app.dial", app: APP_A, port: o.port ?? 4100, streamId: STREAM },
      async (sent) => {
        const { socket, streamId } = sent as WorkerAppDial;
        t.asked.push(sent as WorkerAppDial);
        if (o.hand === false) throw new Error("the app isn't there");
        const conn = createConnection(socket);
        conn.on("error", () => undefined);
        conns.push(conn);
        cleanup.push(() => conn.destroy());
        // Another program of the agent's, on the same socket meanwhile, with a ticket nobody gave it.
        const stranger = createConnection(socket);
        stranger.on("error", () => undefined);
        const refused = new Promise((resolve) => stranger.once("close", resolve));
        stranger.write(`${"x".repeat(43)}hello from elsewhere`);
        await refused;
        // The app may speak first, in the same piece as the ticket.
        conn.write(`${streamId}hi `);
        conn.on("data", (d: Buffer) => conn.write(d.toString().toUpperCase()));
        return { connected: true };
      },
      o.data ?? (async () => data.socket),
      new AbortController().signal,
    );
    return data;
  };
  return { go, conns };
}

test.if(posix)("root joins the handed connection to the data socket, and connects to no port itself", async () => {
  const app = await program();
  const t = share();
  const { go } = dials(t);
  const data = await go({ port: app.port });
  await waitFor(() => data.text() === "hi ");
  data.peer("get");
  await waitFor(() => data.text() === "hi GET");
  // The worker's ticket isn't the stream's id, and the one socket on the port heard nobody.
  expect((t.asked[0] as WorkerAppDial).streamId).not.toBe(STREAM);
  expect(app.connections()).toBe(0);
  // Only the agent's group reaches the socket.
  const { socket } = t.asked[0] as WorkerAppDial;
  expect(statSync(socket).mode & 0o777).toBe(0o660);
  expect(statSync(path.dirname(socket)).mode & 0o777).toBe(0o750);
});

test.if(posix)(
  "at most so many connections for an agent and for the computer, each given back when it ends",
  async () => {
    const t = share({ limits: { perAgent: 2, perComputer: 3 } });
    const ana = dials(t);
    const bia = dials(t, BIA);
    const open = [await ana.go(), await ana.go()];
    expect(await errorCode(() => ana.go())).toBe("no_slot");
    await bia.go();
    expect(await errorCode(() => bia.go())).toBe("no_slot");
    // The visitor's side, then the app's.
    open[0]?.socket.close();
    await ana.go();
    ana.conns[1]?.destroy();
    await waitFor(() => open[1]?.isClosed() === true);
    // A connection that couldn't be made holds no place: the worker found no app, or the server took no stream.
    expect(await errorCode(() => ana.go({ hand: false }))).toStartWith("other");
    expect(await errorCode(() => ana.go({ data: () => Promise.reject(new Error("no stream")) }))).toStartWith("other");
    await ana.go();
    expect(await errorCode(() => ana.go())).toBe("no_slot");
  },
);

test.if(posix)(
  "a connection that can't be made leaves nothing open, and one that never says its ticket is cut",
  async () => {
    const t = share({ limits: { handMs: 200 } });
    const { go, conns } = dials(t);
    // The server took no stream: what the worker handed over ends.
    const refused = async () => {
      await waitFor(() => conns.length === 1);
      await Bun.sleep(50);
      throw new RunnerError("internal", "no stream");
    };
    expect(await errorCode(() => go({ data: refused }))).toBe("internal");
    await waitFor(() => conns[0]?.destroyed === true);
    // The worker found no app: the stream already open ends.
    const data = fakeData();
    expect(await errorCode(() => go({ hand: false, data: async () => data.socket }))).toStartWith("other");
    await waitFor(() => data.isClosed());
    // The app gone before the stream was there.
    const late = fakeData();
    const gone = async () => {
      await waitFor(() => conns.length === 2);
      await Bun.sleep(50);
      conns[1]?.destroy();
      await Bun.sleep(50);
      return late.socket;
    };
    expect(await errorCode(() => go({ data: gone }))).toBe("not_found");
    expect(late.isClosed()).toBe(true);

    const mute = createConnection((t.asked[0] as WorkerAppDial).socket);
    mute.on("error", () => undefined);
    const since = Date.now();
    await new Promise((resolve) => mute.once("close", resolve));
    expect(Date.now() - since).toBeGreaterThanOrEqual(150);
  },
);

test("connections opening at once leave the agents' own requests their room", async () => {
  const replies: Record<string, unknown>[] = [];
  const open: (() => void)[] = [];
  const runner = new RequestRunner(
    { workspaceReal: "/tmp", exec: true, token: "" },
    (frame) => replies.push(frame as unknown as Record<string, unknown>),
    () => {},
    (_ctx, req) =>
      req.op === "app.dial" ? new Promise<void>((resolve) => open.push(resolve)) : Promise.resolve({ entries: [] }),
  );
  const dialing = Array.from({ length: MAX_IN_FLIGHT + 1 }, (_, i) =>
    runner.start(`d${i}`, { op: "app.dial", agent: ANA, app: APP_A, port: 4100, streamId: STREAM }),
  );
  await runner.start("l", { op: "list", path: "", depth: 1 });
  expect(replies).toMatchObject([{ id: "l", ok: true }]);
  for (const done of open) done();
  await Promise.all(dialing);
  // Counted back, or the ceiling would rise with each.
  const held = Array.from({ length: MAX_IN_FLIGHT }, (_, i) =>
    runner.start(`h${i}`, { op: "list", path: "", depth: 1 }),
  );
  await runner.start("over", { op: "list", path: "", depth: 1 });
  expect(replies.at(-1)).toMatchObject({ id: "over", ok: false, error: { message: "busy" } });
  await Promise.all(held);
});

const STATE: WorkerState = {
  access: { folders: [], tools: { claude: false, codex: false, commands: true, browser: false } },
  paused: { paused: false },
  limits: { maxConcurrentTasks: 3, taskMaxSeconds: 3600, brainIdleMinutes: 10, brainMaxProcesses: 3 },
};

/**
 * The whole road but the server: requests as the root runner takes them, its supervisor, a real worker on the other end
 * of pipes, and systemd played by the test (a process moved is one in `scopes`).
 */
function road(over: Partial<SupervisorOptions> = {}) {
  const home = newDir("rd-");
  writeFileSync(path.join(home, AGENT_USERS_FILE), JSON.stringify(USERS));
  const proc = newDir("proc-");
  const agentHome = newDir("agent-home-");
  const computer = new Computer();
  const toWorker: string[] = [];
  const pids = new Map<string, number>();
  const moved: string[][] = [];
  /** What systemd's answer waits for once it moved a program. */
  const systemd = { answers: Promise.resolve() };
  const alive = (pid: number | undefined) => {
    try {
      process.kill(-(pid as number), 0);
      return true;
    } catch {
      return false;
    }
  };
  const end = async (scope: string) => {
    const pid = pids.get(scope);
    if (!pid || !alive(pid)) return;
    process.kill(-pid, "SIGTERM");
    await waitFor(() => !alive(pid));
  };
  const runs: Promise<number>[] = [];
  const sup = new Supervisor({
    home,
    proc,
    user: userOf,
    start: (user) => {
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const out = new PassThrough();
      stdin.on("data", (d: Buffer) => toWorker.push(d.toString()));
      // The process as Linux's /proc shows it, there before root looks.
      out.on("data", (d: Buffer) => {
        const pid = /"type":"app.enter".*"pid":(\d+)/.exec(d.toString())?.[1];
        if (pid) {
          mkdirSync(path.join(proc, pid), { recursive: true });
          writeFileSync(path.join(proc, pid, "status"), `Uid:\t${[UID, UID, UID, UID].join("\t")}\n`);
          writeFileSync(path.join(proc, pid, "cgroup"), `0::${UNSHOWN}\n`);
        }
        stdout.write(d);
      });
      const exited = runWorker({
        agentId: user.id,
        home: newDir("worker-home-"),
        dir: agentHome,
        input: stdin,
        output: out,
        log: () => {},
        self: { command: [process.execPath, "/nonexistent/agentes-runner.mjs"], compiled: false },
        apps: { uid: UID, system: computer },
      });
      runs.push(exited);
      return { stdin, stdout, exited, kill: () => stdin.end() };
    },
    busctl: async (args) => {
      moved.push(args);
      const pid = Number(args[args.indexOf("PIDs") + 3]);
      const scope = `${SLICE}/${args[args.indexOf("Slice") + 2]}/${args[7]}`;
      if (alive(pids.get(scope))) return { code: 1, output: "Unit already exists" };
      writeFileSync(path.join(proc, String(pid), "cgroup"), `0::${scope}\n`);
      pids.set(scope, pid);
      await systemd.answers;
      return { code: 0, output: "" };
    },
    scopeOomPolicy: () => true,
    token: TOKEN,
    server: "https://agentes.test",
    send: () => true,
    state: () => STATE,
    log: () => {},
    ...over,
  });
  const root = new AppShare({
    home,
    runDir: path.join(home, "r"),
    gid: () => process.getgid?.() ?? 0,
    system: {
      populated: (cgroup) => pids.has(cgroup) && alive(pids.get(cgroup)),
      now: Date.now,
      run: async (argv) => {
        await end(`${SLICE}/agents-${UID}-app.slice/${argv.at(-1)}`);
        return 0;
      },
    },
  });
  const data = fakeData();
  const dialed: string[] = [];
  const paused = { now: false };
  const streams = {
    dial: async (id: string) => {
      dialed.push(id);
      return data.socket;
    },
  };
  const ctx: HandlerContext = {
    workspaceReal: home,
    exec: true,
    token: TOKEN,
    paused: () => paused.now,
    systemMode: () => true,
    workers: sup,
    agentApps: appOps(root, userOf, sup, streams),
  };
  sup.boot();
  sup.attach();
  cleanup.push(async () => {
    for (const scope of pids.keys()) await end(scope);
    root.close();
    await sup.close(2000);
    await Promise.all(runs);
  });
  const run = (req: Record<string, unknown>, signal = new AbortController().signal) =>
    handleRequest(ctx, { agent: ANA, ...req } as MachineRequest, {
      signal,
      output: () => {},
    });
  return { run, ctx, computer, toWorker, moved, pids, data, dialed, paused, systemd };
}

test.if(posix)(
  "the whole road: started, opened, stopped; the worker never gets the computer's token, and its scope is the app's",
  async () => {
    const t = road();
    const free = await program();
    const port = free.port + (free.port > 40_000 ? -7000 : 7000);
    const script = `require("node:http").createServer((req, res) => res.end(req.url === "/big" ? "x".repeat(${BIG}) : "board")).listen(${port}, "127.0.0.1", () => console.log("up"))`;
    const start = { op: "app.start", app: APP_A, port, start: `exec "${process.execPath}" -e '${script}'` };
    expect(await t.run(start)).toEqual({ state: "starting" });
    expect(t.moved).toHaveLength(1);
    const asked = t.moved[0] as string[];
    expect(asked.slice(7, 9)).toEqual([`agentes-app-${APP_A}.scope`, "fail"]);
    // Stop's limit, and a process the kernel stops for memory takes only itself.
    expect(asked.slice(9, 16)).toEqual(["5", "OOMPolicy", "s", "continue", "TimeoutStopUSec", "t", "10000000"]);
    expect(asked[asked.indexOf("Slice") + 2]).toBe(`agents-${UID}-app.slice`);
    // Asked again while it runs, it starts nothing.
    expect(await t.run(start)).toEqual({ state: "starting" });
    expect(t.moved).toHaveLength(1);

    const pid = [...t.pids.values()][0] as number;
    const up = () =>
      fetch(`http://127.0.0.1:${port}/`).then(
        (res) => res.ok,
        () => false,
      );
    while (!(await up())) await Bun.sleep(20);
    t.computer.listen("127.0.0.1", port, { [pid]: scopeOf(APP_A) });
    expect(await t.run(start)).toEqual({ state: "ready" });
    expect(await t.run({ op: "app.dial", app: APP_A, port, streamId: STREAM })).toEqual({ connected: true });
    expect(t.dialed).toEqual([STREAM]);
    t.data.peer("GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
    await waitFor(() => t.data.text().endsWith("board") || t.data.text().includes("\r\n\r\n5\r\nboard"));
    // More than any of the sockets on the way holds at once.
    expect(await t.run({ op: "app.dial", app: APP_A, port, streamId: STREAM })).toEqual({ connected: true });
    t.data.peer("GET /big HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
    await waitFor(() => t.data.size() > BIG, 10_000);
    expect(t.data.text().slice(-BIG)).toBe("x".repeat(BIG));
    expect(await errorCode(() => t.run({ op: "app.dial", app: APP_B, port, streamId: STREAM }))).toBe("not_found");
    expect(t.toWorker.join("")).toContain("app.dial");
    expect(t.toWorker.join("")).not.toContain(TOKEN);
    expect(t.toWorker.join("")).not.toContain(STREAM);

    // A paused computer starts nothing and lets nobody in, but still stops what runs.
    t.paused.now = true;
    expect(await errorCode(() => t.run(start))).toBe("paused");
    expect(await errorCode(() => t.run({ op: "app.dial", app: APP_A, port, streamId: STREAM }))).toBe("paused");
    expect(await t.run({ op: "app.stop", app: APP_A })).toEqual({ stopped: true });
    expect(() => process.kill(pid, 0)).toThrow();
  },
  30_000,
);

test.if(posix)("a stop ends a start that still waits for the agent's check at the runner's start", async () => {
  const checked = Promise.withResolvers<void>();
  const t = road({ prepareExisting: () => () => checked.promise });
  const starting = errorCode(() => t.run({ op: "app.start", app: APP_A, port: 4100, start: "exec sleep 30" }));
  const dialing = errorCode(() => t.run({ op: "app.dial", app: APP_A, port: 4100, streamId: STREAM }));
  await Bun.sleep(20);
  expect(await t.run({ op: "app.stop", app: APP_A })).toEqual({ stopped: true });
  expect(await starting).toBe("internal");
  checked.resolve();
  // A connection starts nothing: it finds no app.
  expect(await dialing).toBe("not_found");
  expect(t.moved).toEqual([]);
});

test.if(posix)(
  "a computer paused while a start or a connection waits for that check lets neither through",
  async () => {
    const checked = Promise.withResolvers<void>();
    let state = STATE;
    const t = road({ prepareExisting: () => () => checked.promise, state: () => state });
    const starting = errorCode(() => t.run({ op: "app.start", app: APP_A, port: 4100, start: "exec sleep 30" }));
    const dialing = errorCode(() => t.run({ op: "app.dial", app: APP_A, port: 4100, streamId: STREAM }));
    await Bun.sleep(20);
    state = { ...STATE, paused: { ...STATE.paused, paused: true } };
    checked.resolve();
    expect(await Promise.all([starting, dialing])).toEqual(["paused", "paused"]);
    expect(t.moved).toEqual([]);
  },
);

test.if(posix)("an agent that leaves while its start waits for that check gets no program into its scope", async () => {
  const checked = Promise.withResolvers<void>();
  let here = true;
  const t = road({ prepareExisting: () => () => checked.promise, here: () => here });
  const starting = errorCode(() => t.run({ op: "app.start", app: APP_A, port: 4100, start: "exec sleep 30" }));
  await Bun.sleep(20);
  here = false;
  checked.resolve();
  expect(await starting).toBe("internal");
  expect(t.moved).toEqual([]);
});

test.if(posix)("the program of a start that was stopped never runs for the start after it", async () => {
  const t = road();
  const ran = path.join(newDir("ran-"), "ran");
  const first = Promise.withResolvers<void>();
  t.computer.looking = first.promise;
  const start = (name: string) =>
    t.run({ op: "app.start", app: APP_A, port: 4100, start: `echo ${name} >> ${ran}; exec sleep 30` });
  const stopped = errorCode(() => start("first"));
  await waitFor(() => t.computer.looks === 1);
  expect(await t.run({ op: "app.stop", app: APP_A })).toEqual({ stopped: true });
  expect(await stopped).toBe("internal");
  const second = start("second");
  await waitFor(() => t.toWorker.join("").includes("echo second"));
  first.resolve();
  expect(await second).toEqual({ state: "starting" });
  await waitFor(() => existsSync(ran) && readFileSync(ran, "utf8") !== "");
  expect(readFileSync(ran, "utf8")).toBe("second\n");
});

test.if(posix)(
  "a start given up while root moves its program leaves nothing in the scope for the next one",
  async () => {
    const t = road();
    const ran = path.join(newDir("ran-"), "ran");
    const start = (name: string, signal?: AbortSignal) =>
      t.run({ op: "app.start", app: APP_A, port: 4100, start: `echo ${name} >> ${ran}; exec sleep 30` }, signal);
    // By a stop, then by the server.
    for (const n of [1, 3]) {
      const move = Promise.withResolvers<void>();
      t.systemd.answers = move.promise;
      const cancel = new AbortController();
      const given = errorCode(() => start("given up", cancel.signal));
      await waitFor(() => t.moved.length === n);
      if (n === 3) cancel.abort();
      const stopped = n === 1 ? t.run({ op: "app.stop", app: APP_A }) : undefined;
      const next = start("next");
      await Bun.sleep(20);
      t.systemd.answers = Promise.resolve();
      move.resolve();
      expect(await given).toBe("internal");
      if (stopped) expect(await stopped).toEqual({ stopped: true });
      expect(await next).toEqual({ state: "starting" });
      expect(t.moved).toHaveLength(n + 1);
      await waitFor(() => existsSync(ran) && readFileSync(ran, "utf8") === "next\n".repeat((n + 1) / 2));
      if (n === 1) expect(await t.run({ op: "app.stop", app: APP_A })).toEqual({ stopped: true });
    }
  },
);

test("a runner in any other mode says it can't, and one from before these requests knows none of them", async () => {
  const ctx: HandlerContext = { workspaceReal: "/tmp", exec: true, token: "" };
  const scope: RequestScope = { signal: new AbortController().signal, output: () => {} };
  const run = (req: object, over: Partial<HandlerContext> = {}) =>
    errorCode(() => handleRequest({ ...ctx, ...over }, { agent: ANA, ...req } as MachineRequest, scope));
  expect(MACHINE_PROTOCOL_VERSION).toBeGreaterThanOrEqual(APPS_PROTOCOL);
  for (const req of [
    { op: "app.start", app: APP_A, port: 4100, start: "true" },
    { op: "app.dial", app: APP_A, port: 4100, streamId: STREAM },
    { op: "app.stop", app: APP_A },
  ]) {
    expect(await run(req)).toBe("unsupported");
    expect(await run(req, { systemMode: () => true })).toBe("unsupported");
  }
  // A runner drops a request it doesn't know and stays connected; a server takes a runner newer than itself.
  const frame = (op: string) => parseServerFrame(JSON.stringify({ type: "request", id: "1", op }));
  expect(frame("app.start")).not.toBeNull();
  expect(frame("app.unknown")).toBeNull();
  const hello = { type: "hello", token: "agm_x", version: "9.9.9", protocol: MACHINE_PROTOCOL_VERSION + 1 };
  const about = { os: "linux", arch: "x64", hostname: "box", workspace: "/w", exec: true };
  expect(parseRunnerFrame(JSON.stringify({ ...hello, ...about }))).toMatchObject({ type: "hello" });
  // Commands off: no app starts.
  const agentApps = {
    start: async () => ({ state: "ready" as const }),
    dial: async () => ({ connected: true as const }),
  };
  const start = { op: "app.start", app: APP_A, port: 4100, start: "true" };
  expect(await run(start, { agentApps })).toBe("ok");
  expect(await run(start, { agentApps, exec: false })).toBe("exec_disabled");
  expect([...NEW_WORK_OPS].filter((op) => op.startsWith("app."))).toEqual(["app.start", "app.dial"]);
});
