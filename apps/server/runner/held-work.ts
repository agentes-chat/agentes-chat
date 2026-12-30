import { AsyncLocalStorage } from "node:async_hooks";
import { type ChildProcess, type SpawnOptions, spawn, spawnSync } from "node:child_process";
import type { EventEmitter } from "node:events";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Confinement, confined, confinedSpawn, heldEnv, lend } from "./confine";
import { RunnerError } from "./errors";
import type { Spawn } from "./scope-gate";

/**
 * What the runner itself does in an agent's folder, held as that agent's commands are (`confine.ts`, ADR 0030 level
 * 2). Its git runs the repository's hooks and filters, a server of the owner's loads what is in the folder it starts in,
 * and a file it reads or writes there may be a link, all of them the agent's to write: loose, each would be a way out
 * of the sandbox.
 *
 * `holdTo` says whose work it is; without it, or with no confinement, everything here is the plain call.
 */
const whose = new AsyncLocalStorage<Confinement | undefined>();

/** Runs `fn`, and all it starts, held to `c` (undefined: loose, for the runner's own folders). */
export const holdTo = <T>(c: Confinement | undefined, fn: () => T): T => whose.run(c, fn);

/** Whether this work is held: what only the person has (a signing key) isn't there. */
export const isHeld = () => whose.getStore() !== undefined;

const heldEnvOf = (c: Confinement, env: NodeJS.ProcessEnv = process.env) => ({ ...env, ...heldEnv(c) });

/** `start` (default `spawn`). */
export const startHere = (file: string, args: readonly string[], options: SpawnOptions, start: Spawn = spawn) => {
  const c = whose.getStore();
  return c
    ? confinedSpawn(c, start)(file, args, { ...options, env: heldEnvOf(c, options.env) })
    : start(file, args, options);
};

/** How long a held read or write of one file may take (a pipe left in its place never ends). */
const FILE_MS = 10_000;

/** `spawnSync` with text in and out. */
export function runHere(file: string, args: string[], cwd: string, more: { input?: string; timeout?: number } = {}) {
  const c = whose.getStore();
  const run = c ? confined(file, args, c, cwd) : { file, args };
  return spawnSync(run.file, run.args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    ...(c ? { env: heldEnvOf(c), killSignal: "SIGKILL" as const } : {}),
    ...more,
  });
}

/** The most `askGit` reads. */
const ANSWER_MAX_BYTES = 1024 * 1024;

/**
 * git's stdout trimmed, or null when it failed or said too much. Over `timeoutMs` it is stopped (`stop`) and the answer
 * is `late`, at once: git waiting on the disk may take longer to end.
 */
export function askGit(
  cwd: string,
  args: string[],
  timeoutMs: number,
  { env, late = null, stop }: { env?: NodeJS.ProcessEnv; late?: string | null; stop?: NodeJS.Signals } = {},
) {
  return new Promise<string | null>((resolve) => {
    let child: ChildProcess;
    try {
      child = startHere("git", args, {
        cwd,
        ...(env ? { env } : {}),
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
    } catch {
      resolve(null);
      return;
    }
    const said: Buffer[] = [];
    let size = 0;
    const done = (answer: string | null) => {
      clearTimeout(timer);
      resolve(answer);
    };
    const giveUp = (answer: string | null) => {
      done(answer);
      child.kill(stop);
    };
    const timer = setTimeout(() => giveUp(late), timeoutMs);
    child.stdout?.on("data", (d: Buffer) => {
      size += d.length;
      if (size > ANSWER_MAX_BYTES) giveUp(null);
      else said.push(d);
    });
    // Through EventEmitter: some @types/node versions lose ChildProcess's event methods.
    const events = child as unknown as EventEmitter;
    events.on("error", () => done(null));
    events.on("close", (code: number | null) => done(code === 0 ? Buffer.concat(said).toString("utf8").trim() : null));
  });
}

/** The held program that does a file's work, where `fs` would do it as the runner. */
function heldFile(c: Confinement, file: string, args: string[], input?: string): string {
  const cwd = c.folders[0] ?? path.sep;
  const r = runHere(file, args, cwd, { timeout: FILE_MS, ...(input === undefined ? {} : { input }) });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(r.stderr.trim() || `${path.basename(file)} failed`);
  return r.stdout;
}

/** `readFileSync`, as text. */
export function readHere(file: string): string {
  const c = whose.getStore();
  return c ? heldFile(c, "/bin/cat", [file]) : readFileSync(file, "utf8");
}

/** `writeFileSync`, making the folder it goes in. */
export function writeHere(file: string, text: string) {
  const c = whose.getStore();
  const dir = path.dirname(file);
  if (c) {
    heldFile(c, "/bin/sh", ["-c", 'mkdir -p "$1" && cat > "$2"', "sh", dir, file], text);
    return;
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, text);
}

/** `copyFileSync`. */
export function copyHere(from: string, to: string) {
  const c = whose.getStore();
  if (c) heldFile(c, "/bin/cp", [from, to]);
  else copyFileSync(from, to);
}

/** `rmSync` of whatever is at `target`. */
export function removeHere(target: string) {
  const c = whose.getStore();
  if (c) heldFile(c, "/bin/rm", ["-rf", target]);
  else rmSync(target, { recursive: true, force: true });
}

/** How long a held copy may take: an app of a few hundred MB from another disk. */
const CARRY_MS = 5 * 60_000;

/**
 * Copies a file or a folder between the agent's folders and `mine`, a folder of the runner's own that no process of the
 * agent's reaches. Its links are copied as links.
 */
export function carryHere(from: string, to: string, mine: string): Promise<void> {
  const c = whose.getStore();
  // On a Mac's disk, a clone: no second copy of its bytes.
  const flags = process.platform === "darwin" ? "-cRP" : "-RP";
  const script = `mkdir -p "$1" && cp ${flags} "$2" "$3"`;
  return holdTo(c && lend(c, { folders: [mine] }), () => {
    const args = ["-c", script, "sh", path.dirname(to), from, to];
    const child = startHere("/bin/sh", args, { cwd: mine, stdio: ["ignore", "ignore", "pipe"] });
    let said = "";
    child.stderr?.on("data", (d: Buffer) => {
      if (said.length < 2000) said += d.toString("utf8");
    });
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => child.kill("SIGKILL"), CARRY_MS);
      const events = child as unknown as EventEmitter;
      const end = (problem?: string) => {
        clearTimeout(timer);
        if (problem === undefined) resolve();
        else reject(new RunnerError("internal", `Copying ${path.basename(from)} failed: ${problem}`));
      };
      events.on("error", (err: Error) => end(err.message));
      events.on("close", (code: number | null) => end(code === 0 ? undefined : said.trim() || "it took too long"));
    });
  });
}
