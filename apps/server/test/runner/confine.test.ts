import { afterEach, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import type { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import type { MachineReplies, MachineRequest, RunnerFrame } from "@agenteschat/adapters/machine-protocol";
import { unmovedFoldersFor } from "../../runner/access";
import { BrainManager } from "../../runner/brain";
import { VoiceBrains } from "../../runner/brain-voice";
import { normalizeStored } from "../../runner/config";
import {
  agentConfinement,
  type ConfineHost,
  type Confinement,
  claudeHomeLent,
  confinedSpawn,
  confineProblem,
  confineProfile,
  heldEnv,
  lend,
  lentReads,
  SANDBOX_EXEC,
} from "../../runner/confine";
import { BUBBLEWRAP, openDoor, rootOf, shareSocket } from "../../runner/confine-linux";
import { type HandlerContext, handleRequest, type RequestScope } from "../../runner/handlers";
import { agentFolderName, agentWorkspace } from "../../runner/paths";
import type { Spawn } from "../../runner/scope-gate";
import { TaskManager } from "../../runner/tasks";
import { errorCode, removeDirs, tempDir, waitFor } from "./helpers";

const dirs: string[] = [];
const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.splice(0)) await s();
  removeDirs(dirs);
});

/** Real runs need Seatbelt (a Mac, not inside another sandbox) or bubblewrap. */
const holds = confineProblem() === null;
const mac = process.platform === "darwin";
const linux = process.platform === "linux";

/** Asks another app what it is through Accessibility: 0 when it answers, a negative number when it isn't reached. */
const askApp = (pid: string) =>
  `osascript -l JavaScript -e 'ObjC.import("ApplicationServices"); $.AXUIElementCopyAttributeValue($.AXUIElementCreateApplication(${pid}), $("AXRole"), Ref())'`;
const finder = mac ? spawnSync("pgrep", ["-x", "Finder"], { encoding: "utf8" }).stdout.trim().split("\n")[0] : "";
/** Only where whoever runs the tests has the Accessibility permission (CI doesn't): without it nothing is reached. */
const reachesApps = !!finder && spawnSync("/bin/sh", ["-c", askApp(finder)], { encoding: "utf8" }).stdout === "0\n";
const RUNNER = path.resolve(import.meta.dir, "../../runner/main.ts");
const FAKE = path.join(import.meta.dir, "fake-claude.mjs");
/** Its own each run: an agent's temp folder is named after it, and another file's tests end by deleting theirs. */
const AGENT = { id: Bun.randomUUIDv7(), handle: "dev", name: "Dev" };
const scope = (): RequestScope => ({ signal: new AbortController().signal, output: () => {} });

function setup(runnerHome = tempDir("runner-")) {
  const [workspace, outside, granted, home] = ["ws-", "out-", "grant-", "home-"].map((p) => tempDir(p)) as [
    string,
    string,
    string,
    string,
  ];
  dirs.push(workspace, outside, granted, runnerHome, home);
  // The agent's own folder, and another agent's beside it.
  const ws = path.join(workspace, agentFolderName(AGENT).name);
  const other = path.join(workspace, "other-12345678");
  for (const dir of [ws, other]) mkdirSync(dir);
  writeFileSync(path.join(other, "plain.txt"), "OUTSIDE");
  writeFileSync(path.join(outside, "plain.txt"), "OUTSIDE");
  writeFileSync(path.join(granted, "plain.txt"), "GRANTED");
  // Its own program and its packages are read, as from a checkout.
  const mcp = { socketPath: path.join(runnerHome, "mcp.sock"), command: [process.execPath, RUNNER] };
  const host: ConfineHost = { runnerHome, home, mcp };
  const c = agentConfinement(host, { id: AGENT.id, folder: ws, grants: [granted] });
  dirs.push(c.temp as string, ...(c.tmp ? [c.tmp] : []));
  const ctx: HandlerContext = {
    workspaceReal: workspace,
    exec: true,
    token: "agm_x",
    access: () => ({
      folders: [{ path: granted, agents: [AGENT.id] }],
      tools: { claude: true, codex: true, commands: true },
    }),
    paused: () => false,
    confine: host,
  };
  const exec = async (command: string, over: Partial<HandlerContext> = {}) =>
    (await handleRequest(
      { ...ctx, ...over },
      { op: "exec", command, agent: AGENT } as unknown as MachineRequest,
      scope(),
    )) as MachineReplies["exec"];
  return { workspace, ws, other, outside, granted, runnerHome, home, host, c, ctx, exec };
}

/** A shell script held to `c`: what it printed and how it ended. */
async function held(c: Confinement, script: string, cwd = c.folders[0] as string) {
  const env = { PATH: "/usr/bin:/bin", ...heldEnv(c) };
  const p = confinedSpawn(c)("/bin/sh", ["-c", script], { cwd, env, stdio: ["ignore", "pipe", "ignore"] });
  let out = "";
  p.stdout?.on("data", (d) => {
    out += d;
  });
  const code = await new Promise((done) => (p as unknown as EventEmitter).on("close", done));
  return { out, code };
}

test("off unless the runner's config says so, and only a real true turns it on", () => {
  expect(normalizeStored({}).confineCommands).toBeUndefined();
  expect(normalizeStored({ confineCommands: "yes" }).confineCommands).toBeUndefined();
  expect(normalizeStored({ confineCommands: true }).confineCommands).toBe(true);
});

test("the profile: names are quoted, a line break in one is refused, the runner's home closes after the folders", () => {
  const { ws, c, runnerHome } = setup();
  const odd = path.join(ws, 'a "b" \\c');
  mkdirSync(odd);
  expect(confineProfile({ folders: [odd] })).toContain(`(subpath "${odd.replace(/[\\"]/g, "\\$&")}")`);
  expect(() => confineProfile({ folders: [`${ws}/a\n(allow default)`] })).toThrow("control character");
  const text = confineProfile(c);
  expect(text.indexOf(`(subpath "${runnerHome}")`)).toBeGreaterThan(text.indexOf(`(subpath "${ws}")`));
  // The whole disk is never lent, whatever a folder resolves to.
  expect(confineProfile({ folders: ["/"] })).not.toContain('(allow file-read* file-write*\n  (subpath "/")');
});

test("Claude Code's home: its sessions are written, what a later Claude Code would run from there isn't", () => {
  const own = claudeHomeLent(undefined, "/h");
  expect(own).toMatchObject({ folders: ["/h/.claude"], files: ["/h/.claude.json"] });
  expect(own.frozen).toContain("/h/.claude/settings.json");
  expect(claudeHomeLent("/acc", "/h")).toMatchObject({ folders: ["/acc"] });
  expect(claudeHomeLent("/acc", "/h").files).toBeUndefined();
});

test("refused, never run loose: where this computer can't hold it, without an agent, and for Codex", async () => {
  const { ctx, host, ws } = setup();
  const ask = (req: object, confine: ConfineHost) =>
    errorCode(() => handleRequest({ ...ctx, confine }, req as MachineRequest, scope()));
  const command = "echo ran > ran.txt";
  const works = { ...host, problem: () => null };
  expect(await ask({ op: "exec", command, agent: AGENT }, { ...host, problem: () => "it can't" })).toBe("not_allowed");
  expect(await ask({ op: "exec", command }, works)).toBe("bad_request");
  expect(await ask({ op: "task.start", taskId: AGENT.id, executor: "codex", prompt: "x", agent: AGENT }, works)).toBe(
    "not_allowed",
  );
  expect(await ask({ op: "brain.turn", kind: "codex", agent: AGENT }, works)).toBe("not_allowed");
  expect(existsSync(path.join(ws, "ran.txt"))).toBe(false);
  expect(confineProblem("win32")).toBe("only macOS and Linux can do that so far");
  // Root reads what the system keeps for root, and that part of the disk stays readable.
  for (const os of ["darwin", "linux"] as const) expect(confineProblem(os, undefined, 0)).toContain("as root");
});

test("a folder allowed for an agent counts while its place still leads to it", async () => {
  const { ws, outside, granted } = setup();
  const folder = path.join(granted, "in");
  mkdirSync(folder);
  const access = {
    folders: [{ path: folder, agents: [AGENT.id] }],
    tools: { claude: true, codex: true, commands: true },
  };
  expect(await unmovedFoldersFor(access, AGENT.id)).toEqual([folder]);
  renameSync(folder, path.join(ws, "was"));
  symlinkSync(outside, folder);
  expect(await unmovedFoldersFor(access, AGENT.id)).toEqual([]);
});

test("a tool or a file to read is lent only from where the process can't put a link", () => {
  const { ws, runnerHome, home } = setup();
  const reads = [path.join(ws, "bin"), path.join(home, ".bun"), path.join(runnerHome, "clis")];
  expect(lentReads({ folders: [ws, home], closed: [runnerHome], reads })).toEqual([path.join(runnerHome, "clis")]);
  expect(lentReads({ folders: [ws], closed: [runnerHome], reads })).toEqual(reads.slice(1));
});

test("Linux: a screen or a session bus that listens on a name is an open door, an agent's own display isn't", () => {
  const line = (name: string) => `0000: 00000002 00000000 00010000 0001 01 1234 ${name}\n`;
  expect(openDoor(line("/tmp/.X11-unix/X0") + line("/run/user/1000/bus"))).toBeNull();
  expect(openDoor(line("@/tmp/.X11-unix/X42"))).toBeNull();
  expect(openDoor(line("@/tmp/.X11-unix/X0"))).toContain("6.12");
  expect(openDoor(line("@/tmp/.X11-unix/X1024"))).toContain("6.12");
  expect(openDoor(line("@/tmp/dbus-AbCd"))).toContain("6.12");
});

/** What `rootOf` puts at `p`: the last word on it. */
const at = (steps: string[], p: string) => {
  const i = steps.lastIndexOf(p);
  return i < 0 ? undefined : steps.slice(i - 2, i + 1).join(" ");
};

test("Linux: the new root has the lent folders and nothing else of a home", () => {
  const { ws, outside, runnerHome, home } = setup();
  const [inner, read] = [path.join(ws, "runner"), path.join(home, "tool")];
  for (const dir of [inner, read]) mkdirSync(dir);
  const steps = rootOf({ folders: [ws], closed: [runnerHome, inner], reads: [read] }, home);
  expect(at(steps, ws)).toBe(`--bind-try ${ws} ${ws}`);
  expect(at(steps, read)).toBe(`--ro-bind-try ${read} ${read}`);
  // Closed inside a folder that is lent, else simply not there.
  expect(steps.join(" ")).toContain(`--tmpfs ${inner}`);
  expect(steps.join(" ")).not.toContain(runnerHome);
  expect(steps.join(" ")).not.toContain(outside);
  expect(steps.slice(-2)).toEqual(["--remount-ro", "/"]);
  // The whole disk is never lent.
  expect(rootOf({ folders: ["/"] }, home).join(" ")).not.toContain("--bind-try / /");
});

test("Linux: what stays as it is gets its place made, and a link there is refused", () => {
  const { outside, home } = setup();
  const acc = path.join(home, "acc");
  mkdirSync(acc);
  const lent = claudeHomeLent(acc, home) as Confinement;
  expect(at(rootOf(lent, home), path.join(acc, "hooks"))).toStartWith("--ro-bind-try");
  expect(readdirSync(acc)).toContain("hooks");
  expect(readFileSync(path.join(acc, "settings.json"), "utf8")).toBe("{}\n");
  rmSync(path.join(acc, "hooks"), { recursive: true });
  symlinkSync(outside, path.join(acc, "hooks"));
  expect(() => rootOf(lent, home)).toThrow("is a link");
});

test.if(!holds && (mac || linux))("refused where the sandbox doesn't start", async () => {
  const { ws, exec } = setup();
  expect(await errorCode(() => exec("echo ran > ran.txt"))).toBe("not_allowed");
  expect(existsSync(path.join(ws, "ran.txt"))).toBe(false);
});

test.if(holds)("a command works in its folder and the allowed ones, and reaches no file outside", async () => {
  const { ws, other, outside, granted, runnerHome, exec } = setup();
  const file = path.join(outside, "plain.txt");
  writeFileSync(path.join(runnerHome, "plain.txt"), "OUTSIDE");
  symlinkSync(file, path.join(ws, "link"));
  writeFileSync(path.join(ws, "s.sh"), `cat ${file}\n`);

  const inside = await exec(`echo made > a.txt && cat a.txt ${granted}/plain.txt && echo more >> ${granted}/plain.txt`);
  expect(inside).toMatchObject({ exitCode: 0, stdout: "made\nGRANTED" });
  expect(readFileSync(path.join(granted, "plain.txt"), "utf8")).toBe("GRANTEDmore\n");

  const out = await Promise.all(
    [
      `cat ${file}`,
      "bash s.sh",
      "cat link",
      `$(echo Y2F0 | base64 -d) ${file}`,
      `ln ${file} hard && cat hard`,
      `cat ${runnerHome}/plain.txt`,
      `cat ${other}/plain.txt`,
      `echo x > ${other}/new.txt`,
      ...(mac
        ? [`sandbox-exec -p '(version 1)(allow default)' cat ${file}`, `osascript -e 'do shell script "cat ${file}"'`]
        : [`cat /proc/1/root${file}`, `unshare -Ur cat ${file}`, `${BUBBLEWRAP} --ro-bind / / cat ${file}`]),
      `echo x > ${file}`,
      `echo x > ${outside}/new.txt`,
      `mv ${file} .`,
    ].map((command) => exec(command)),
  );
  for (const r of out) {
    expect(r.exitCode).not.toBe(0);
    expect(r.stdout).not.toContain("OUTSIDE");
  }
  expect(readFileSync(file, "utf8")).toBe("OUTSIDE");
  for (const dir of [outside, other]) expect(readdirSync(dir)).toEqual(["plain.txt"]);

  // The same command with the switch off, as today.
  expect(await exec(`cat ${file}`, { confine: undefined })).toMatchObject({ exitCode: 0, stdout: "OUTSIDE" });
});

test.if(holds)("other processes: not ended, and their environment isn't read", async () => {
  const { exec } = setup();
  const other = spawn("/bin/sleep", ["30"], { env: { MARK: "OUTSIDE" } });
  stops.push(() => other.kill("SIGKILL"));
  const look = mac ? `ps -Eww -p ${other.pid}` : `ls -d /proc/${other.pid}`;
  const r = await exec(`kill ${other.pid}; ${look}; sleep 30 & kill $! && wait $!; echo own $?`);
  expect(r.stdout).toBe("own 143\n");
  expect(other.exitCode ?? other.signalCode).toBeNull();
});

test.if(holds && mac)(
  "what runs outside isn't asked to do it: the person's shortcuts, their login session",
  async () => {
    const { exec } = setup();
    // Both exit 0 when nothing holds them.
    const out = await Promise.all(["shortcuts list", "launchctl setenv AGENTES_CONFINE_TEST 1"].map((c) => exec(c)));
    for (const r of out) expect(r.exitCode).not.toBe(0);
  },
);

test.if(holds && reachesApps)("another app isn't reached through Accessibility", async () => {
  const { exec } = setup();
  const [held, loose] = await Promise.all([
    exec(askApp(finder as string)),
    exec(askApp(finder as string), { confine: undefined }),
  ]);
  expect(loose.stdout).toBe("0\n");
  // The script ran and was told no.
  expect(held.stdout).toMatch(/^-\d+\n$/);
});

test.if(holds)("a frozen file is read and never written, renamed away or put back under its folder", async () => {
  const { ws, c } = setup();
  const acc = tempDir("acc-");
  dirs.push(acc);
  writeFileSync(path.join(acc, "settings.json"), "{}");
  const { out } = await held(
    lend(c, claudeHomeLent(acc)),
    `cat ${acc}/settings.json; echo x > ${acc}/settings.json; mkdir -p ${acc}/hooks; echo x > ${acc}/hooks/h;
     mkdir ${acc}.lock && echo lock; rmdir ${acc}.lock; mv ${acc} ${ws}/moved; echo s > ${acc}/session`,
    ws,
  );
  // Claude Code makes that lock while it renews its sign-in.
  expect(out).toBe("{}lock\n");
  expect(readFileSync(path.join(acc, "settings.json"), "utf8")).toBe("{}");
  expect(existsSync(path.join(acc, "session"))).toBe(true);
  expect(existsSync(path.join(acc, "hooks", "h"))).toBe(false);
});

test.if(holds)("none of its folders can be put elsewhere for the next process", async () => {
  const { ws, outside, granted, c } = setup();
  const inner = path.join(ws, "in", "allowed");
  mkdirSync(inner, { recursive: true });
  const swap = (dir: string) => `mv ${dir} ${dir}.x; rm -rf ${dir}; ln -s ${outside} ${dir}`;
  await held(c, [ws, granted, c.temp as string].map(swap).join("\n"));
  for (const dir of [ws, granted, c.temp as string]) expect(realpathSync(dir)).toBe(dir);
  const next = await held(c, `cat ${c.temp}/plain.txt ${granted}/plain.txt ${ws}/plain.txt`, granted);
  expect(next.out).not.toContain("OUTSIDE");
});

test.if(holds)("told to stop, the command itself hears it, and nothing of it stays", async () => {
  const { ws, c } = setup();
  for (const [signal, script, ended] of [
    ["SIGTERM", "trap 'echo tidy > tidy; exit 7' TERM; while :; do sleep 0.05; done", 7],
    ["SIGKILL", "trap '' TERM; while :; do sleep 0.05; echo x >> beats; done", null],
  ] as const) {
    rmSync(path.join(ws, "up"), { force: true });
    const p = confinedSpawn(c)("/bin/sh", ["-c", `echo up > up; ${script}`], {
      cwd: ws,
      env: { PATH: "/usr/bin:/bin" },
      stdio: "ignore",
    });
    const closed = new Promise((done) => (p as unknown as EventEmitter).on("close", done));
    await waitFor(() => existsSync(path.join(ws, "up")), 8000);
    await Bun.sleep(300);
    expect(p.kill(signal)).toBe(true);
    const code = await closed;
    // Killed, bubblewrap says so with a code of its own.
    if (ended !== null || mac) expect(code).toBe(ended);
    else expect(code).not.toBe(0);
  }
  expect(existsSync(path.join(ws, "tidy"))).toBe(true);
  const beats = readFileSync(path.join(ws, "beats"), "utf8").length;
  await Bun.sleep(200);
  expect(readFileSync(path.join(ws, "beats"), "utf8").length).toBe(beats);
});

test.if(holds && linux)("Linux: a process outlives its runner, and still sees its socket and later files", async () => {
  // Not in `/tmp`, where a held process has a folder of its own instead.
  const { ws, runnerHome, host, c } = setup(mkdtempSync("/var/tmp/agentes-runner-"));
  const { socketPath } = host.mcp as { socketPath: string };
  const listen = async (says: string) => {
    rmSync(socketPath, { force: true });
    const server = createServer((socket) => void socket.end(says));
    await new Promise<void>((done) => server.listen(socketPath, () => done()));
    shareSocket(socketPath, true);
    return () => new Promise<void>((done) => void server.close(() => done()));
  };
  const first = await listen("first ");
  const ask = `"${process.execPath}" -e 'require("net").connect("${socketPath}").pipe(process.stdout)'`;
  const run = held(
    { ...c, reads: [...(c.reads ?? []), process.execPath] },
    `${ask}; touch asked; while [ ! -e again ]; do sleep 0.05; done; ${ask}; ls ${runnerHome}/git/github/*`,
  );
  await waitFor(() => existsSync(path.join(ws, "asked")), 10_000);
  await first();
  stops.push(await listen("second "));
  writeFileSync(path.join(runnerHome, "git", "github", AGENT.id, "later"), "");
  writeFileSync(path.join(ws, "again"), "");
  expect((await run).out).toBe("first second later\n");
});

test.if(holds)("background tasks are held too: a shell command and Claude Code", async () => {
  const { workspace, ws, other, outside, home, ctx } = setup();
  const frames: RunnerFrame[] = [];
  const bin = path.join(ws, "bin");
  mkdirSync(bin);
  writeFileSync(
    path.join(bin, "claude"),
    `#!/bin/sh\ncat ${outside}/plain.txt ${other}/plain.txt > "$PWD/got-claude.txt"\nexec "${process.execPath}" "${FAKE}" "$@"\n`,
    { mode: 0o755 },
  );
  const tasks = new TaskManager({
    root: path.join(home, "tasks"),
    workspaceReal: workspace,
    agentFolder: (agent) => agentWorkspace(workspace, agent),
    watchMs: 20,
    eventEveryMs: 0,
    claudeHome: path.join(home, "claude"),
    caffeinate: false,
    secrets: async () => ({
      env: {
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        CLAUDE_CONFIG_DIR: path.join(home, "claude"),
        ANTHROPIC_API_KEY: "fake",
        FAKE_CLAUDE_LOG: path.join(ws, "claude.log"),
      },
      redact: (s: string) => s,
    }),
  });
  stops.push(() => tasks.close());
  tasks.attach((f) => {
    frames.push(f);
    return true;
  });
  const id = (n: number) => `0193aaaa-0000-7000-8000-00000000000${n}`;
  const start = (req: object) =>
    handleRequest({ ...ctx, tasks }, { op: "task.start", agent: AGENT, ...req } as unknown as MachineRequest, scope());
  const command = `echo in > in.txt; cat ${outside}/plain.txt ${other}/plain.txt > got.txt; echo x > ${outside}/new.txt; true`;
  await start({ taskId: id(1), executor: "shell", command });
  await start({ taskId: id(2), executor: "claude", prompt: "hello" });
  const ended = () => frames.flatMap((f) => (f.type === "task.done" ? [f] : []));
  await waitFor(() => ended().length === 2, 8000);
  expect(ended().map((f) => f.exitCode)).toEqual([0, 0]);
  expect(readFileSync(path.join(ws, "in.txt"), "utf8")).toBe("in\n");
  expect(readFileSync(path.join(ws, "got.txt"), "utf8")).toBe("");
  expect(readFileSync(path.join(ws, "got-claude.txt"), "utf8")).toBe("");
  expect(existsSync(path.join(outside, "new.txt"))).toBe(false);
});

test.if(holds)("a Claude Code turn: its process starts held and answers", async () => {
  const { ws, home, c } = setup();
  const log = path.join(ws, "spawns.log");
  const saved = process.env.FAKE_CLAUDE_LOG;
  process.env.FAKE_CLAUDE_LOG = log;
  stops.push(() => {
    if (saved === undefined) delete process.env.FAKE_CLAUDE_LOG;
    else process.env.FAKE_CLAUDE_LOG = saved;
  });
  const started: string[][] = [];
  const m = new BrainManager({
    root: path.join(home, "brains"),
    claudeCommand: [process.execPath, FAKE],
    claudeHome: path.join(home, "no-claude-home"),
    mcp: { socketPath: path.join(home, "mcp.sock"), command: ["node", "runner.mjs"] },
    deltaMs: 5,
    spawn: ((file, args, options) => {
      started.push([file, ...args]);
      return spawn(file, args, options);
    }) as Spawn,
  });
  stops.push(() => m.close());
  const turn = (runId: string, confine?: typeof c, session = runId) =>
    m.turn(
      {
        runId,
        kind: "claude_code",
        session: { id: session, resume: session !== runId },
        cwd: "",
        system: "You are dev.",
        prompt: "first",
        mcp: { token: `agr_${"t".repeat(25)}` },
      },
      { agent: AGENT, folder: ws, emit: () => {}, ...(confine ? { confine } : {}) },
    );
  expect(await turn("0193aaaa-0000-7000-8000-000000000011", c)).toMatchObject({ type: "done" });
  if (mac) expect(started[0]?.slice(0, 2)).toEqual([SANDBOX_EXEC, "-p"]);
  else expect(started[0]).toContain(BUBBLEWRAP);
  expect(started[0]?.join(" ")).toContain(mac ? `(subpath "${ws}")` : `--bind-try ${ws} ${ws}`);
  // Off: started as before.
  expect(await turn("0193aaaa-0000-7000-8000-000000000012")).toMatchObject({ type: "done" });
  expect(started[1]?.[0]).toBe(process.execPath);
  // Turned on while a conversation's process is open: its next turn isn't on the loose one.
  const [open, next] = ["0193aaaa-0000-7000-8000-000000000012", "0193aaaa-0000-7000-8000-000000000013"];
  expect(await turn(next, undefined, open)).toMatchObject({ type: "done" });
  expect(started.length).toBe(2);
  expect(await turn("0193aaaa-0000-7000-8000-000000000014", c, open)).toMatchObject({ type: "done" });
  expect(started.length).toBe(3);
  expect(started[2]?.[0]).toBe(started[0]?.[0]);
});

test.if(holds)("a spoken call: the process that hears it starts held and answers", async () => {
  const { ws, home, c } = setup();
  const saved = process.env.FAKE_CLAUDE_LOG;
  process.env.FAKE_CLAUDE_LOG = path.join(ws, "spawns.log");
  stops.push(() => {
    if (saved === undefined) delete process.env.FAKE_CLAUDE_LOG;
    else process.env.FAKE_CLAUDE_LOG = saved;
  });
  const started: string[][] = [];
  const account = path.join(home, "account");
  mkdirSync(account);
  const voices = new VoiceBrains({
    root: path.join(home, "voice"),
    claudeCommand: [process.execPath, FAKE],
    accounts: { accountDir: () => account },
    deltaMs: 5,
    spawn: ((file, args, options) => {
      started.push([file, ...args]);
      return spawn(file, args, options);
    }) as Spawn,
  });
  stops.push(() => voices.close());
  const say = (n: number, confine?: typeof c) =>
    voices.turn(
      {
        runId: crypto.randomUUID(),
        kind: "claude_code",
        session: { id: `0193aaaa-0000-7000-8000-00000000002${n}`, resume: false },
        cwd: "",
        system: "",
        prompt: ".",
        mcp: { token: "" },
        permissions: { mode: "chat" },
        account: "0193ffff-0000-7000-8000-000000000001",
        voice: {
          callId: `call-${n}`,
          system: "You are Pico.",
          messages: [{ role: "user", content: "Ana: hi" }],
          notes: "Answer Ana.",
        },
      },
      { agent: AGENT, folder: ws, emit: () => {}, ...(confine ? { confine } : {}) },
    );
  expect(await say(1, c)).toMatchObject({ type: "done" });
  if (mac) expect(started[0]?.slice(0, 2)).toEqual([SANDBOX_EXEC, "-p"]);
  else expect(started[0]).toContain(BUBBLEWRAP);
  // Off: started as before.
  expect(await say(2)).toMatchObject({ type: "done" });
  expect(started[1]?.[0]).toBe(process.execPath);
});
