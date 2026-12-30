import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { linkSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Confinement } from "./confine";
import { errnoCode, RunnerError } from "./errors";
import { isExecutable } from "./executors";
import { isInside, realFor } from "./paths";

/**
 * `confine.ts` on Linux, with bubblewrap: the process gets a root folder of its own, empty but for the system's
 * programs (read only) and what the confinement lends. A home, another disk or a service's socket isn't closed there,
 * it isn't there. The network is the computer's, so what listens on it is as near as before.
 */
export const BUBBLEWRAP = "/usr/bin/bwrap";

/** The system's programs, their settings and what they look up, read only. */
const SYSTEM = [
  "/usr",
  "/bin",
  "/sbin",
  "/lib",
  "/lib32",
  "/lib64",
  "/libx32",
  "/etc",
  "/opt",
  "/sys",
  "/nix/store",
  "/home/linuxbrew/.linuxbrew",
  "/var/lib/alternatives",
  "/var/lib/ca-certificates",
  "/var/lib/dpkg",
  "/var/cache/fontconfig",
];

/** Processes and shared memory of its own; `--proc` shows only those. */
const NAMESPACES = ["--unshare-user", "--unshare-pid", "--unshare-ipc", "--unshare-cgroup-try", "--cap-drop", "ALL"];

/** Signals the runner stops a command with: bubblewrap sits them out, so it ends when the command does. */
const STOPS = "TERM,INT,HUP";

const lstat = (p: string) => {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
};

const depth = (p: string) => (p === "/" ? 0 : p.split("/").length);

/** The links on the way to `p`, as `[link, what it says]`: the new root has them too, so the same path leads there. */
function linksTo(p: string, left = 40): [string, string][] {
  let at = "/";
  const parts = path.resolve(p).split("/").filter(Boolean);
  for (const [i, part] of parts.entries()) {
    at = path.join(at, part);
    if (left === 0 || !lstat(at)?.isSymbolicLink()) continue;
    const to = readlinkSync(at);
    return [[at, to], ...linksTo(path.resolve(path.dirname(at), to, ...parts.slice(i + 1)), left - 1)];
  }
  return [];
}

/** What stays read only must be there to be held: made empty where the person has none. */
function makeFrozen(p: string) {
  const st = lstat(p);
  if (st?.isSymbolicLink()) {
    // A link can't be covered: the process could put a file of its own in its place.
    throw new RunnerError(
      "not_allowed",
      `${p} is a link, so this computer can't keep it as it is while an agent works`,
    );
  }
  if (st) return;
  mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  if (!/\.(json|md)$/.test(p)) return mkdirSync(p, { recursive: true, mode: 0o700 });
  try {
    writeFileSync(p, p.endsWith(".json") ? "{}\n" : "", { flag: "wx", mode: 0o600 });
  } catch (err) {
    if (errnoCode(err) !== "EEXIST") throw err;
  }
}

/** Beside a socket of the runner's: a folder with the same socket in it (`shareSocket`). */
const socketFolder = (socket: string) => `${socket}.d`;

/**
 * A runner that starts again listens on a new file, which a process held to the one before would never see. So the
 * folder is lent, not the file, and each start puts its socket there. `anew`: this is that start.
 */
export function shareSocket(socket: string, anew = false) {
  const dir = socketFolder(socket);
  const inside = path.join(dir, path.basename(socket));
  if (anew ? !lstat(dir) : lstat(inside)) return;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  rmSync(inside, { force: true });
  if (lstat(socket)?.isSocket()) linkSync(socket, inside);
}

/** Where a folder's lock is made (`Confinement.locks`): under a name of its own, with the folder's place in it. */
function lockFolder(locks: string, dir: string): string {
  const own = path.join(locks, createHash("sha256").update(dir).digest("hex").slice(0, 16));
  mkdirSync(path.join(own, path.basename(dir)), { recursive: true, mode: 0o700 });
  return own;
}

type Kind = "read" | "write" | "closed" | "temp";

/** The new root, as bubblewrap's arguments: folders before what is in them, so the nearest one decides. */
export function rootOf(c: Confinement, home: string): string[] {
  const resolver = lstat("/etc/resolv.conf")?.isSymbolicLink() ? path.dirname(realFor("/etc/resolv.conf")) : null;
  const reads = [
    ...SYSTEM,
    ...(resolver && resolver !== "/etc" && resolver !== "/" ? [resolver] : []),
    ...(c.reads ?? []),
  ];
  const folders = c.folders.map(realFor).filter((p) => p !== "/");
  // Its own path, whatever is there: one that is a link is refused (`makeFrozen`).
  const frozen = (c.frozen ?? []).map((p) => path.join(realFor(path.dirname(p)), path.basename(p)));
  const wanted = new Map<string, Kind>([["/tmp", "temp"]]);
  for (const p of reads) wanted.set(realFor(p), "read");
  for (const p of c.closed ?? []) wanted.set(realFor(p), "closed");
  for (const p of folders) wanted.set(p, "write");
  for (const p of c.files ?? []) wanted.set(realFor(p), "write");
  const sockets = (c.sockets ?? []).map(realFor);
  // In `/tmp`, which the process writes, the link to it could be in the next one's way.
  const shared = sockets.filter((p) => !isInside("/tmp", p) && lstat(socketFolder(p))?.isDirectory());
  for (const p of sockets) wanted.set(shared.includes(p) ? socketFolder(p) : p, "read");

  const kept = new Map<string, Kind>();
  /** The nearest folder above `p` that is there, and what it is. */
  const above = (p: string): [string, Kind] | null => {
    for (let dir = path.dirname(p); dir !== path.dirname(dir); dir = path.dirname(dir)) {
      const kind = kept.get(dir);
      if (kind) return [dir, kind];
    }
    return null;
  };
  /** The folders from the writable one above `p` down to it can't be renamed, which would leave `p`'s place free. */
  const pin = (p: string) => {
    const [top, kind] = above(p) ?? [];
    if (!top || kind !== "write") return;
    for (let dir = path.dirname(p); dir !== top; dir = path.dirname(dir)) kept.set(dir, "write");
  };
  for (const [p, kind] of [...wanted].sort(([a], [b]) => depth(a) - depth(b))) {
    const under = above(p)?.[1];
    if (kind === "closed") {
      if (!lstat(p) || (under !== "read" && under !== "write")) continue;
      pin(p);
    } else if (kind === "write") {
      if (under === "write" && !frozen.some((f) => path.dirname(f) === p)) continue;
    } else if (kind === "read" && (under === "read" || under === "write")) continue;
    kept.set(p, kind);
  }
  for (const p of frozen) {
    if (above(p)?.[1] !== "write") continue;
    makeFrozen(p);
    pin(p);
    kept.set(p, "read");
  }

  const steps = new Map<string, string[]>();
  for (const [p, kind] of kept) {
    if (kind === "closed") steps.set(p, ["--tmpfs", p]);
    else if (kind === "temp") steps.set(p, c.tmp ? ["--bind", c.tmp, p] : ["--tmpfs", p]);
    else steps.set(p, [kind === "write" ? "--bind-try" : "--ro-bind-try", p, p]);
  }
  // A lock is a folder made beside: that place is written too, though it isn't the computer's.
  for (const dir of (c.locked ?? []).map(realFor)) {
    const beside = path.dirname(dir);
    const under = above(dir)?.[1];
    if (beside === "/" || under === "write" || under === "read" || kept.has(beside)) continue;
    const runners = (c.closed ?? []).some((closed) => isInside(realFor(closed), dir));
    steps.set(beside, runners && c.locks ? ["--bind", lockFolder(c.locks, dir), beside] : ["--tmpfs", beside]);
  }
  for (const p of shared) steps.set(p, ["--symlink", path.join(socketFolder(p), path.basename(p)), p]);
  /** Free: nothing is there, nor under it, nor is it inside something lent. */
  const free = (p: string) => {
    const under = above(p)?.[1];
    return (!under || under === "closed") && ![...steps.keys()].some((at) => isInside(p, at));
  };
  const lexical = [...reads, ...c.folders, ...(c.files ?? []), ...(c.sockets ?? []), home];
  for (const [at, to] of lexical.flatMap((p) => linksTo(p))) if (free(at)) steps.set(at, ["--symlink", to, at]);
  if (free("/var/run")) steps.set("/var/run", ["--symlink", "/run", "/var/run"]);
  if (free("/var/tmp")) steps.set("/var/tmp", ["--symlink", "/tmp", "/var/tmp"]);
  for (const dir of ["/run", realFor(home)]) if (free(dir)) steps.set(dir, ["--dir", dir]);
  return [
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    ...[...steps].sort(([a], [b]) => depth(a) - depth(b)).flatMap(([, step]) => step),
    ...[...kept].flatMap(([p, kind]) => (kind === "closed" ? ["--remount-ro", p] : [])),
    "--remount-ro",
    "/",
  ];
}

interface Bubblewrap {
  flags: string[];
  /** `env` can give a command back the signals bubblewrap sits out. */
  sitsOut: boolean;
}

let bubblewrap: Bubblewrap | undefined;

const tail = (text: string | null) => (text ?? "").trim().split("\n").at(-1)?.slice(0, 200) ?? "";

/** Bubblewrap as it works here, or why it doesn't. Only a yes is kept: installed later, the next command finds it. */
export function findBubblewrap(): Bubblewrap | string {
  if (bubblewrap) return bubblewrap;
  if (/microsoft/i.test(readText("/proc/sys/kernel/osrelease"))) return "it can't do that inside Windows (WSL) yet";
  if (!isExecutable(BUBBLEWRAP)) {
    return "bubblewrap isn't installed (on Debian and Ubuntu: sudo apt install bubblewrap)";
  }
  const run = (flags: string[]) =>
    spawnSync(BUBBLEWRAP, [...flags, "--ro-bind", "/", "/", "--proc", "/proc", "/bin/true"], {
      encoding: "utf8",
      timeout: 10_000,
    });
  // An older bubblewrap (Ubuntu 22.04) can't refuse namespaces made inside; what is closed stays closed in those.
  const strict = [...NAMESPACES, "--disable-userns"];
  const flags = [strict, NAMESPACES].find((f) => run(f).status === 0);
  if (!flags) {
    if (readText("/proc/sys/kernel/apparmor_restrict_unprivileged_userns").trim() === "1") {
      return "this system lets no program make a sandbox before it has an AppArmor profile (the self-hosting guide has bubblewrap's)";
    }
    return `bubblewrap doesn't start here (${tail(run(NAMESPACES).stderr) || "no reason given"})`;
  }
  const sitsOut = spawnSync("/usr/bin/env", [`--default-signal=${STOPS}`, "/bin/true"]).status === 0;
  bubblewrap = { flags, sitsOut };
  return bubblewrap;
}

const readText = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

/** Agents' own displays (`desktop-session.ts`): each asks for a cookie only its agent has. */
const agentsDisplay = (n: number) => n >= 20 && n < 70;

/**
 * The screen or the session bus of the person, when it listens on a name instead of a file (`@` in `/proc/net/unix`):
 * the network's, not the disk's, so no folder closes it, and whoever reaches it types into the person's windows.
 */
export function openDoor(unix = readText("/proc/net/unix")): string | null {
  const displays = [...unix.matchAll(/ @\/tmp\/\.X11-unix\/X(\d+)$/gm)].some((m) => !agentsDisplay(Number(m[1])));
  if (!displays && !/ @\/tmp\/dbus-/.test(unix)) return null;
  return "someone's screen is open on it, which only Linux 6.12 or newer can close to a command";
}

let holds: { command: string; works: boolean } | undefined;

/** Whether `agentes-runner hold` (`hold.ts`) can close those names here. */
export function canHold(hold: readonly string[]): boolean {
  const command = hold.join("\0");
  if (holds?.command !== command) {
    const [file, ...args] = hold;
    const run = file ? spawnSync(file, [...args, "/", "/bin/true"], { cwd: "/", timeout: 20_000 }) : null;
    holds = { command, works: run?.status === 0 };
  }
  return holds.works;
}

/** `file args` in a root of its own, as a command line. */
export function bubblewrapped(
  file: string,
  args: readonly string[],
  c: Confinement,
  cwd: string,
): { file: string; args: string[] } {
  const box = findBubblewrap();
  if (typeof box === "string") throw new RunnerError("not_allowed", `Nothing was run: ${box}`);
  // Started from `/`, where no settings of the agent's choose what the runner's own program loads first.
  const hold = c.hold && canHold(c.hold) ? [...c.hold, cwd] : null;
  // `env` takes a program with `=` in its path for a variable.
  const command = [
    ...(hold ?? []),
    ...(!hold && file.includes("=") ? ["/bin/sh", "-c", 'exec "$@"', "sh"] : []),
    file,
    ...args,
  ];
  const run = [
    BUBBLEWRAP,
    ...box.flags,
    ...rootOf(c, os.homedir()),
    "--chdir",
    hold ? "/" : cwd,
    "--",
    ...(box.sitsOut ? ["/usr/bin/env", `--default-signal=${STOPS}`] : []),
    ...command,
  ];
  return box.sitsOut
    ? { file: "/bin/sh", args: ["-c", `trap "" ${STOPS.replaceAll(",", " ")}; exec "$@"`, "sh", ...run] }
    : { file: BUBBLEWRAP, args: run.slice(1) };
}

const childrenOf = (pid: number) =>
  readText(`/proc/${pid}/task/${pid}/children`).split(" ").map(Number).filter(Boolean);

/**
 * A signal for the command itself: `pid` is bubblewrap's, which has a first process of its own in there and the
 * command under it. That first one killed, everything in there ends.
 */
export function signalHeld(pid: number, signal: NodeJS.Signals | number = "SIGTERM"): boolean {
  const [first] = childrenOf(pid);
  const target = first && (signal === "SIGKILL" || signal === 9 ? first : childrenOf(first)[0]);
  if (!target) return false;
  try {
    return process.kill(target, signal);
  } catch {
    return false;
  }
}
