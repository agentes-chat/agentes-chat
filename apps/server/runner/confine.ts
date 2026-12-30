import type { SpawnOptions } from "node:child_process";
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { bubblewrapped, canHold, findBubblewrap, openDoor, shareSocket, signalHeld } from "./confine-linux";
import { RunnerError } from "./errors";
import { isExecutable } from "./executors";
import { isInside, realFor, runTmpEnv } from "./paths";
import type { Spawn } from "./scope-gate";

/**
 * ADR 0030 level 2 on macOS and Linux, behind `confineCommands` in the runner's config: an agent's commands, and the
 * CLI it thinks with, run under Seatbelt (`sandbox-exec`) or bubblewrap (`confine-linux.ts`). The kernel holds the
 * process and everything it starts to the agent's folders, whatever the command's text looks like, so what
 * `command-policy.ts` can't read in a script, a link or an encoded line still can't open a file outside them.
 *
 * It is fixed when a process starts: a folder allowed later reaches the next process.
 */
export interface Confinement {
  /** Read and written: the agent's folder, the ones allowed for it, its run's temp folder. */
  folders: string[];
  /** Read only: tools installed in the home, the runner's own files a run needs. */
  reads?: string[];
  /** Single files read and written (`~/.claude.json`), on macOS with the ones written beside them to replace them. */
  files?: string[];
  /** Folders with a lock beside them (`<folder>.lock`): Claude Code makes one while it renews its sign-in. */
  locked?: string[];
  /** Unix sockets it may reach: any other is closed, since what listens there runs outside the sandbox. */
  sockets?: string[];
  /** Closed even inside a folder allowed whole (the runner's home, when the person's home is one); `reads` still open. */
  closed?: string[];
  /** Read, never written, though a folder above them is: what the person's own Claude Code runs later. */
  frozen?: string[];
  /** The agent's temp folder, one of `folders`: `TMPDIR` and the package managers' caches (`heldEnv`). */
  temp?: string;
  /** Linux: the agent's own `/tmp`. The computer's has other programs' sockets. */
  tmp?: string;
  /** Linux: where the locks of the runner's own folders (`locked`) are, the same for every process held to one. */
  locks?: string;
  /** Linux: how the runner starts `hold.ts`, which closes the sockets no folder does. */
  hold?: string[];
}

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/**
 * Where people's files are, and their apps' temp files and caches: closed but for the agent's folders. Names and
 * sizes stay readable (`stat`, `realpath`).
 */
const PEOPLE = ["/Users", "/Volumes", "/Network", "/private/var/root", "/private/var/folders"];

/** Written by anything: tools name `/tmp` themselves whatever `TMPDIR` says. */
const TEMP = ["/private/tmp", "/private/var/tmp"];

/** Name lookups go through this one. */
const SYSTEM_SOCKETS = ["/private/var/run/mDNSResponder"];

/**
 * System services that hand over or do what the sandbox closes: the clipboard, the screen (its windows, pictures of
 * them, keys and clicks), the simulators' own, which starts any program of this computer outside the sandbox, and the
 * one that runs the person's shortcuts.
 */
const CLOSED_SERVICES = [
  "com.apple.pasteboard.1",
  "com.apple.windowserver.active",
  "com.apple.replayd",
  "com.apple.CoreSimulator.CoreSimulatorService",
  "com.apple.siri.VoiceShortcuts.xpc",
];

/** A path as a profile's string. */
const quoted = (p: string) => {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a line break would end the rule it is in
  if (/[\u0000-\u001f\u007f]/.test(p)) throw new RunnerError("bad_request", "A folder's name has a control character");
  return `"${p.replace(/[\\"]/g, "\\$&")}"`;
};

/**
 * What `c` reads without being able to put a link there: a path inside a folder it writes is readable already, and
 * following it would open whatever the process made it point to. The runner's own files (`closed`) it can't change.
 */
export function lentReads(c: Confinement): string[] {
  const within = (dirs: readonly string[], p: string) =>
    dirs.some((dir) => isInside(dir, path.resolve(p)) || isInside(realFor(dir), path.resolve(p)));
  return (c.reads ?? []).filter((p) => within(c.closed ?? [], p) || !within(c.folders, p));
}

/** Each path and the folders above it. */
const upwards = (paths: readonly string[]) => {
  const all = new Set<string>();
  for (let p of paths) for (; p !== path.dirname(p); p = path.dirname(p)) all.add(p);
  return [...all];
};

const rule = (what: string, filters: string[]) => (filters.length ? `(${what}\n  ${filters.join("\n  ")})` : "");
const subpaths = (paths: readonly string[]) =>
  [...new Set(paths.map(realFor))].filter((p) => p !== "/").map((p) => `(subpath ${quoted(p)})`);

/** The Seatbelt profile. A later rule wins, but only over one that names the same operation. */
export function confineProfile(c: Confinement): string {
  const closed = (c.closed ?? []).map(realFor);
  const folders = c.folders.map(realFor);
  // Where each is, and where it leads when it is a link: a link left writable could be put to another file.
  const frozen = (c.frozen ?? []).flatMap((p) => [path.join(realFor(path.dirname(p)), path.basename(p)), realFor(p)]);
  const locks = (c.locked ?? []).map((dir) => `${realFor(dir)}.lock`);
  const files = [...new Set([...(c.files ?? []).map(realFor), ...locks])].map(
    (p) => `(regex #"^${p.replace(/[.*+?^${}()|[\]\\"]/g, "\\$&")}(\\.[-A-Za-z0-9._]+)?$")`,
  );
  const sockets = [...SYSTEM_SOCKETS, ...(c.sockets ?? []).map(realFor)].map(
    (p) => `(remote unix-socket (path-literal ${quoted(p)}))`,
  );
  return [
    "(version 1)",
    "(allow default)",
    // Another process doing it instead: an app, a launchd job, an app told to by Apple Events, keys and clicks.
    "(deny lsopen)",
    "(deny job-creation)",
    "(deny appleevent-send)",
    "(deny hid-control)",
    "(deny user-preference-write)",
    rule(
      "deny mach-lookup",
      CLOSED_SERVICES.map((name) => `(global-name ${quoted(name)})`),
    ),
    // What the session's other programs listen on under a name of their own. Every app takes Accessibility's requests
    // there: with that permission given to the runner's app, a command could press another app's buttons.
    '(deny mach-lookup (local-name-prefix ""))',
    // Other processes: not ended, nor their environment read (keys are handed over there).
    "(deny signal)",
    "(allow signal (target same-sandbox))",
    "(deny process-info*)",
    "(allow process-info* (target same-sandbox))",
    '(deny sysctl-read (sysctl-name-prefix "kern.procargs"))',
    "(deny network-outbound (remote unix-socket))",
    rule("allow network-outbound", sockets),
    '(deny file-write* (subpath "/"))',
    rule("deny file-read* file-write*", subpaths(PEOPLE)),
    rule("allow file-read-metadata", subpaths(PEOPLE)),
    rule("allow file-read* file-write*", ['(subpath "/dev")', ...subpaths([...TEMP, ...folders])]),
    rule("deny file-read* file-write*", subpaths(closed)),
    rule("allow file-read* file-write*", [
      ...subpaths(folders.filter((f) => closed.some((dir) => isInside(dir, f)))),
      ...files,
    ]),
    rule("allow file-read*", subpaths(lentReads(c))),
    rule(
      "deny file-write*",
      [...new Set(frozen)].map((p) => `(subpath ${quoted(p)})`),
    ),
    // None of these renamed, nor a folder above them: a link in their place would lend the next process another
    // folder, and what is frozen or closed would be somewhere it isn't.
    rule(
      "deny file-write-unlink",
      upwards([...folders, ...closed, ...frozen]).map((p) => `(literal ${quoted(p)})`),
    ),
  ]
    .filter(Boolean)
    .join("\n");
}

/** Tools people install in their home, read only: one an agent could write would run as the person later. */
const HOME_TOOLS = [
  ".bun",
  ".nvm",
  ".volta",
  ".fnm",
  ".asdf",
  ".pyenv",
  ".rbenv",
  ".rustup",
  ".cargo/bin",
  ".deno/bin",
  ".local/bin",
  ".local/share/mise",
  ".local/share/claude",
  "Library/pnpm",
  "go/bin",
];

export const homeTools = (home = os.homedir()) => HOME_TOOLS.map((t) => path.join(home, t));

/** Git stops at a config it can't open, so the person's is read, never the logins git keeps in other files. */
const HOME_CONFIG = [".gitconfig", ".config/git/config", ".config/git/ignore", ".config/git/attributes"];

/** What this runner lends every agent it holds. */
export interface ConfineHost {
  runnerHome: string;
  /** How it starts itself, and where it listens: the agent's own tools (`agentes-runner mcp`) run held too. */
  mcp?: { socketPath: string; command: string[] };
  /** The folder every agent on this computer shares (ADR 0115). */
  shared?: () => string | null | undefined;
  /** Tests: the person's home, and why this computer can't hold a process (`confineProblem`). */
  home?: string;
  problem?: typeof confineProblem;
}

/** The files a program of the runner's reads: itself, or from a checkout its whole tree (its packages). */
function programFiles(command: readonly string[]): string[] {
  return command
    .filter((p) => path.isAbsolute(p))
    .map((p) => {
      if (!/\.[cm]?[jt]s$/.test(p)) return p;
      for (let dir = path.dirname(p); dir !== path.dirname(dir); dir = path.dirname(dir)) {
        if (existsSync(path.join(dir, "bun.lock"))) return dir;
      }
      return path.dirname(p);
    });
}

let ownTemp: string | undefined;

/** The person's temp folder as macOS names it, whatever this process's `TMPDIR` says. */
function userTemp(): string {
  ownTemp ??= spawnSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" }).stdout?.trim() ?? "";
  return ownTemp;
}

/** A temp folder of the agent's, whose name anyone could guess: only a real one of this user's is used. */
function ownTempFolder(dir: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (!st.isDirectory() || st.uid !== process.getuid?.()) {
    throw new RunnerError("not_allowed", `${dir} isn't a folder of this user's`);
  }
  return dir;
}

/**
 * Linux lends what is there when a process starts, so what the runner writes while it runs (a checkout's sign-in, the
 * socket of a runner started again) has its place made before.
 */
function madeBefore({ runnerHome, mcp }: ConfineHost, agentId: string) {
  const git = path.join(runnerHome, "git");
  for (const dir of [path.join(git, "github", agentId), path.join(runnerHome, "git-hooks")]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  closeSync(openSync(path.join(git, `${agentId}.token`), "a", 0o600));
  if (mcp) shareSocket(mcp.socketPath);
}

/** What `agent`'s commands may touch: its folder, the ones allowed for it, the shared one and its temp folder. */
export function agentConfinement(
  host: ConfineHost,
  agent: { id: string; folder: string; grants?: readonly string[] },
): Confinement {
  const home = host.home ?? os.homedir();
  const temp = ownTempFolder(
    path.join(realFor(os.tmpdir()), `agentes-held-${agent.id.replace(/[^A-Za-z0-9-]/g, "_")}`),
  );
  const shared = host.shared?.();
  const git = path.join(host.runnerHome, "git");
  if (process.platform === "linux") madeBefore(host, agent.id);
  return {
    folders: [agent.folder, ...(agent.grants ?? []), ...(shared ? [shared] : []), temp],
    closed: [host.runnerHome],
    reads: [
      ...homeTools(home),
      ...HOME_CONFIG.map((f) => path.join(home, f)),
      ...programFiles(host.mcp?.command ?? []),
      // Where Apple's `git`, `python3` and `clang` remember their real copies. Written, it would choose the person's.
      ...(userTemp() ? [path.join(userTemp(), "xcrun_db")] : []),
      // What its own checkouts sign in with (`git.ts`), the hooks its commits run, the objects its clones borrow.
      path.join(git, `${agent.id}.token`),
      path.join(git, "github", agent.id),
      path.join(host.runnerHome, "git-hooks"),
      path.join(host.runnerHome, "git-cache"),
      // The coding CLIs the runner fetched (`cli-copies.ts`).
      path.join(host.runnerHome, "clis"),
    ],
    ...(host.mcp ? { sockets: [host.mcp.socketPath] } : {}),
    temp,
    ...(process.platform === "linux"
      ? {
          tmp: ownTempFolder(`${temp}.tmp`),
          locks: path.join(host.runnerHome, "held-locks"),
          ...(host.mcp ? { hold: [...host.mcp.command, "hold"] } : {}),
        }
      : {}),
  };
}

/** In Claude Code's home: what makes any later Claude Code there run something. */
const CLAUDE_RUNS = [
  "settings.json",
  "settings.local.json",
  "CLAUDE.md",
  "agents",
  "commands",
  "hooks",
  "output-styles",
  "plugins",
  "skills",
];

/** Claude Code's home, its sign-in and sessions: an account's folder, else the person's own. */
export function claudeHomeLent(configDir: string | undefined, home = os.homedir()): Lent {
  const dir = configDir || path.join(home, ".claude");
  return {
    folders: [dir],
    locked: [dir],
    frozen: CLAUDE_RUNS.map((f) => path.join(dir, f)),
    ...(configDir ? {} : { files: [path.join(home, ".claude.json")] }),
  };
}

type Lent = Pick<Confinement, "folders" | "reads" | "files" | "frozen" | "locked">;

/** `c` with more lent to one process. */
export const lend = (c: Confinement, more: Lent): Confinement => ({
  ...c,
  frozen: [...(c.frozen ?? []), ...(more.frozen ?? [])],
  folders: [...c.folders, ...more.folders],
  reads: [...(c.reads ?? []), ...(more.reads ?? [])],
  files: [...(c.files ?? []), ...(more.files ?? [])],
  locked: [...(c.locked ?? []), ...(more.locked ?? [])],
});

/** Temp files and package caches where a held process may write them: the person's own caches are closed to it. */
export function heldEnv(c: Confinement): Record<string, string> {
  if (!c.temp) return {};
  const cache = path.join(c.temp, "cache");
  return {
    ...runTmpEnv(c.temp),
    XDG_CACHE_HOME: cache,
    CLANG_MODULE_CACHE_PATH: path.join(cache, "clang"),
    npm_config_cache: path.join(cache, "npm"),
    BUN_INSTALL_CACHE_DIR: path.join(cache, "bun"),
    YARN_CACHE_FOLDER: path.join(cache, "yarn"),
    PIP_CACHE_DIR: path.join(cache, "pip"),
    UV_CACHE_DIR: path.join(cache, "uv"),
    GOCACHE: path.join(cache, "go-build"),
    GRADLE_USER_HOME: path.join(cache, "gradle"),
  };
}

let seatbelt: boolean | undefined;

/** Why this computer can't hold a process; null: it can. */
export function confineProblem(
  platform: NodeJS.Platform = process.platform,
  hold?: readonly string[],
  uid = process.getuid?.(),
): string | null {
  if (platform !== "darwin" && platform !== "linux") return "only macOS and Linux can do that so far";
  // The system's files stay readable to a held process, and root's reads the ones only root may.
  if (uid === 0) return "the runner runs as root there (start it as a normal user, or install it in system mode)";
  if (platform === "linux") {
    const box = findBubblewrap();
    return typeof box === "string" ? box : hold && canHold(hold) ? null : openDoor();
  }
  // Not inside another sandbox: Seatbelt doesn't start in one.
  seatbelt ??=
    isExecutable(SANDBOX_EXEC) &&
    spawnSync(SANDBOX_EXEC, ["-p", "(version 1)(allow default)", "/usr/bin/true"]).status === 0;
  return seatbelt ? null : "its sandbox doesn't start here";
}

export const cantConfine = (why: string) =>
  new RunnerError("not_allowed", `This computer keeps agents' commands to their folders, but ${why}. Nothing was run.`);

/** `file args`, started in `cwd`, held to `c`. Never runs loose: where this computer can't hold it, it is refused. */
export function confined(
  file: string,
  args: readonly string[],
  c: Confinement,
  cwd: string,
  problem = confineProblem,
): { file: string; args: string[] } {
  const why = problem(process.platform, c.hold);
  if (why) throw cantConfine(why);
  return process.platform === "linux"
    ? bubblewrapped(file, args, { ...c, reads: lentReads(c) }, cwd)
    : { file: SANDBOX_EXEC, args: ["-p", confineProfile(c), file, ...args] };
}

/** `start` (default `spawn`) with every process it starts held to `c`. */
export const confinedSpawn =
  (c: Confinement, start: Spawn = spawn, problem = confineProblem): Spawn =>
  (file: string, args: readonly string[], options: SpawnOptions) => {
    const held = confined(file, args, c, String(options.cwd ?? process.cwd()), problem);
    const child = start(held.file, held.args, options);
    if (process.platform !== "linux") return child;
    // The child is bubblewrap, and what is told to stop is the program in it.
    const kill = child.kill.bind(child);
    child.kill = (signal) => (child.pid !== undefined && signalHeld(child.pid, signal)) || kill(signal);
    return child;
  };
