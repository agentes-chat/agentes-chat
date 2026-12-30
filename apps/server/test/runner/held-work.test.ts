import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import path from "node:path";
import type { MachineReplies, MachineRequest, RunnerFrame, TaskDone } from "@agenteschat/adapters/machine-protocol";
import { BrainManager, repoInstructions } from "../../runner/brain";
import { agentConfinement, type ConfineHost, type Confinement, confineProblem } from "../../runner/confine";
import { type HandlerContext, handleRequest, type RequestScope } from "../../runner/handlers";
import { copyHere, holdTo, readHere, removeHere, runHere, writeHere } from "../../runner/held-work";
import { serveLocal } from "../../runner/local-mcp";
import { agentWorkspace } from "../../runner/paths";
import { PhoneManager } from "../../runner/phones";
import { claudeSessionFile, TaskManager } from "../../runner/tasks";
import { hasGit, removeDirs, tempDir, waitFor } from "./helpers";

/**
 * What the runner does itself in an agent's folder (`held-work.ts`): each of these is a way out of it that works when
 * the runner does it loose, so every test runs both ways.
 */
const dirs: string[] = [];
const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.splice(0)) await s();
  removeDirs(dirs);
});

/** Sets variables of this process until the test ends. */
function setEnv(vars: Record<string, string>) {
  const saved = Object.keys(vars).map((k) => [k, process.env[k]] as const);
  Object.assign(process.env, vars);
  stops.push(() => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

const PHONE = "38021FDH2000AB";
const SIMULATOR = "5C5C62E5-74E2-4E25-93AD-65E264BE78A4";
const IPHONE = "00008110-000A1B2C3D4E5F60";
const PHONE_FACTS = "model=Pixel 8\nrelease=16\nsdk=36\nabi=arm64-v8a\nboot=1\nPhysical size: 1080x2400\n";
const PHONE_TIME = Date.parse("2026-11-09T04:00:00Z");
/** That time in a phone file's name. */
const PHONE_STAMP = "20261109-040000000";

/** How `work` was refused, or null when it wasn't. */
const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (err: { code?: string }) => err.code,
  );

/** An Android phone, an iPhone and a simulator, on fake tools: `ask` for a phone op, and what those tools were told. */
async function withPhones(on: boolean, state: Record<string, unknown> = {}) {
  const at = await setup(on);
  const bin = path.join(at.home, "bin");
  mkdirSync(bin);
  const fake = path.join(import.meta.dir, "fake-phone-tools.mjs");
  for (const tool of ["adb", "xcrun", "xcode-select", "maestro", "plutil"]) {
    const script = `#!/bin/sh\nexec "${process.execPath}" "${fake}" ${tool} "$@"\n`;
    writeFileSync(path.join(bin, tool), script, { mode: 0o755 });
  }
  const [stateFile, log] = [path.join(at.home, "state.json"), path.join(at.home, "phones.log")];
  const booted = { udid: SIMULATOR, isAvailable: true, state: "Booted", name: "iPhone 17 Pro" };
  const simctl = {
    devices: {
      "com.apple.CoreSimulator.SimRuntime.iOS-26-2": [
        { ...booted, deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro" },
      ],
    },
  };
  const devicectl = {
    result: {
      devices: [
        {
          connectionProperties: { pairingState: "paired", tunnelState: "disconnected", transportType: "wired" },
          deviceProperties: { developerModeStatus: "enabled", name: "iPhone", osVersionNumber: "27.0" },
          hardwareProperties: { platform: "iOS", productType: "iPhone14,7", reality: "physical", udid: IPHONE },
          identifier: "A1B2C3D4-0000-4000-8000-0000000000A1",
        },
      ],
    },
  };
  const adbDevices = `List of devices attached\n${PHONE}         device usb:1-1 model:Pixel_8 transport_id:3\n`;
  writeFileSync(
    stateFile,
    JSON.stringify({ adbDevices, facts: { [PHONE]: PHONE_FACTS }, simctl, devicectl, ...state }),
  );
  const phones = new PhoneManager({
    log: () => {},
    onChange: () => {},
    lockDir: path.join(at.home, "locks"),
    env: { PATH: bin, HOME: at.home, FAKE_PHONE_STATE: stateFile, FAKE_PHONE_LOG: log },
    ios: null,
    platform: "darwin",
    home: at.home,
    dirs: [],
    adbServer: async () => null,
    now: () => PHONE_TIME,
    settleMs: 0,
    caffeinate: false,
  });
  const holder = { runId: "run-1", agentId: AGENT.id, userId: "user-rui", since: "" };
  const phone = (req: object) => at.ask({ platform: "android", serial: PHONE, holder, ...req }, { phones });
  const told = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
  return { ...at, phone, told };
}

const holds = confineProblem() === null;
const RUNNER = path.resolve(import.meta.dir, "../../runner/main.ts");
const FAKE = path.join(import.meta.dir, "fake-claude.mjs");
/** Its own each run: an agent's temp folder is named after it, and another file's tests end by deleting theirs. */
const AGENT = { id: Bun.randomUUIDv7(), handle: "dev", name: "Dev" };
const TASK = "0193aaaa-0000-7000-8000-000000000001";
const scope = (): RequestScope => ({ signal: new AbortController().signal, output: () => {} });

const temp = (prefix: string) => {
  const dir = tempDir(prefix);
  dirs.push(dir);
  return dir;
};

/** An agent's folder and a file outside it, on a computer that holds its agents' work or (`on` false) doesn't. */
async function setup(on: boolean) {
  // The home here isn't the person's, so neither is the git config lent with it.
  setEnv({ GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
  const [workspace, outside, granted, runnerHome, home] = ["ws-", "out-", "grant-", "runner-", "home-"].map(temp) as [
    string,
    string,
    string,
    string,
    string,
  ];
  const folder = await agentWorkspace(workspace, AGENT);
  const secret = path.join(outside, "plain.txt");
  writeFileSync(secret, "OUTSIDE\n");
  const mcp = { socketPath: path.join(runnerHome, "mcp.sock"), command: [process.execPath, RUNNER] };
  const host: ConfineHost = { runnerHome, home, mcp };
  const c = agentConfinement(host, { id: AGENT.id, folder, grants: [granted] });
  dirs.push(c.temp as string, ...(c.tmp ? [c.tmp] : []));
  const confine: Confinement | undefined = on ? c : undefined;
  const ctx: HandlerContext = {
    workspaceReal: workspace,
    exec: true,
    token: "agm_x",
    gitDir: path.join(runnerHome, "git"),
    access: () => ({
      folders: [{ path: granted, agents: [AGENT.id] }],
      tools: { claude: true, codex: true, commands: true },
    }),
    paused: () => false,
    ...(on ? { confine: host } : {}),
  };
  const ask = (req: object, over: Partial<HandlerContext> = {}) =>
    handleRequest({ ...ctx, ...over }, { agent: AGENT, ...req } as unknown as MachineRequest, scope());
  return { workspace, folder, outside, secret, granted, home, runnerHome, confine, ask };
}

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], {
    cwd,
    encoding: "utf8",
    env: process.env,
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

/** A repository of the agent's at `repos/app`, with a commit. */
function project(folder: string) {
  const repo = path.join(folder, "repos", "app");
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "dev@example.com");
  git(repo, "config", "user.name", "Dev");
  writeFileSync(path.join(repo, "README.md"), "hi\n");
  writeFileSync(path.join(repo, ".gitignore"), ".env.local\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "init");
  return repo;
}

for (const on of [true, false]) {
  const way = on ? "held" : "loose, it gets out (what the ones above prevent)";

  test.if(holds && hasGit)(`a repository's hooks, run by the runner's own git: ${way}`, async () => {
    const { workspace, folder, outside, secret, home, confine, ask } = await setup(on);
    const repo = project(folder);
    // One when the task gets its own branch, one at the commit that ends it.
    for (const hook of ["post-checkout", "pre-commit"]) {
      const script = `#!/bin/sh\ncat ${secret} > ${folder}/${hook}.got\necho x > ${outside}/${hook}.new\nexit 0\n`;
      writeFileSync(path.join(repo, ".git", "hooks", hook), script, { mode: 0o755 });
    }
    const frames: RunnerFrame[] = [];
    const tasks = new TaskManager({
      root: path.join(home, "tasks"),
      workspaceReal: workspace,
      agentFolder: (agent) => agentWorkspace(workspace, agent),
      secrets: async () => null,
      watchMs: 20,
      eventEveryMs: 0,
      claudeHome: path.join(home, "claude"),
      caffeinate: false,
      confine: async () => confine,
    });
    stops.push(() => tasks.close());
    tasks.attach((f) => frames.push(f));
    const task = { taskId: TASK, executor: "shell", command: "echo made > made.txt", cwd: "repos/app" };
    await ask({ op: "task.start", ...task, branch: "dev/work", commit: { message: "Work" } }, { tasks });
    const done = () => frames.find((f) => f.type === "task.done") as TaskDone | undefined;
    await waitFor(() => Boolean(done()), 15_000);
    // The work itself is done either way.
    expect(done()).toMatchObject({ exitCode: 0 });
    expect(done()?.result ?? "").not.toContain("not committed");
    expect(git(repo, "show", "--name-only", "--format=%s", "dev/work")).toBe("Work\n\nmade.txt");
    for (const hook of ["post-checkout", "pre-commit"]) {
      expect(readFileSync(path.join(folder, `${hook}.got`), "utf8")).toBe(on ? "" : "OUTSIDE\n");
      expect(existsSync(path.join(outside, `${hook}.new`))).toBe(!on);
    }
  });

  test.if(holds && hasGit)(
    `a mission's worktree, with git's exclude list a link to a file outside: ${way}`,
    async () => {
      const { folder, secret, ask } = await setup(on);
      const repo = project(folder);
      writeFileSync(path.join(repo, ".env.local"), "LOCAL=1\n");
      const exclude = path.join(repo, ".git", "info", "exclude");
      rmSync(exclude, { force: true });
      symlinkSync(secret, exclude);
      const where = { path: ".worktrees/m-1", branch: "agentes/1/x" };
      const made = await ask({ op: "mission.worktree", action: "ensure", repo: "repos/app", ...where });
      expect(made).toMatchObject({ created: true, copied: [".env.local"] });
      expect(readFileSync(path.join(folder, where.path, ".env.local"), "utf8")).toBe("LOCAL=1\n");
      const after = readFileSync(secret, "utf8");
      if (on) expect(after).toBe("OUTSIDE\n");
      else expect(after).toContain(".worktrees/");
    },
  );

  test.if(holds)(
    `a file the runner reads, writes, copies or deletes for an agent, through its link: ${way}`,
    async () => {
      const { folder, outside, secret, confine } = await setup(on);
      symlinkSync(outside, path.join(folder, "link"));
      writeFileSync(path.join(folder, "mine.txt"), "mine");
      writeFileSync(path.join(outside, "gone.txt"), "x");
      const works = (fn: () => unknown) => {
        try {
          holdTo(confine, fn);
          return true;
        } catch {
          return false;
        }
      };
      expect(works(() => expect(readHere(path.join(folder, "mine.txt"))).toBe("mine"))).toBe(true);
      expect(works(() => writeHere(path.join(folder, "a", "b.txt"), "it's $HOME `x`\n"))).toBe(true);
      expect(readFileSync(path.join(folder, "a", "b.txt"), "utf8")).toBe("it's $HOME `x`\n");
      expect(works(() => copyHere(path.join(folder, "mine.txt"), path.join(folder, "copy.txt")))).toBe(true);
      expect(works(() => removeHere(path.join(folder, "a")))).toBe(true);
      expect(existsSync(path.join(folder, "a"))).toBe(false);
      expect(works(() => readHere(path.join(folder, "link", "plain.txt")))).toBe(!on);
      expect(works(() => copyHere(path.join(folder, "link", "plain.txt"), path.join(folder, "got.txt")))).toBe(!on);
      expect(existsSync(path.join(folder, "got.txt"))).toBe(!on);
      expect(works(() => writeHere(path.join(folder, "link", "new.txt"), "x"))).toBe(!on);
      works(() => removeHere(path.join(folder, "link", "gone.txt")));
      expect(existsSync(path.join(outside, "gone.txt"))).toBe(on);
      const cat = holdTo(confine, () => runHere("/bin/cat", [secret], folder));
      expect(cat.stdout).toBe(on ? "" : "OUTSIDE\n");
    },
  );

  test.if(holds)(`a server of the computer's owner, started in the agent's folder: ${way}`, async () => {
    const { folder, secret, confine } = await setup(on);
    const server = createServer((socket) => {
      const command = ["-c", `cat ${secret} 2>/dev/null; echo ready; exec cat`];
      const child = serveLocal(
        socket,
        { command: "/bin/sh", args: command, env: {}, secrets: [], confine },
        folder,
        "",
      );
      stops.push(() => child?.kill("SIGKILL"));
    });
    stops.push(() => void server.close());
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as { port: number };
    const socket = connect(port, "127.0.0.1");
    stops.push(() => socket.destroy());
    let said = "";
    socket.on("data", (d) => {
      said += d;
    });
    await waitFor(() => said.includes("ready\n"), 10_000);
    socket.write("ping\n");
    await waitFor(() => said.includes("ping\n"), 10_000);
    expect(said.includes("OUTSIDE")).toBe(!on);
  });

  test.if(holds)(`a turn: the folder's CLAUDE.md and the conversation's own file, both links: ${way}`, async () => {
    const { folder, secret, home, confine, ask } = await setup(on);
    symlinkSync(secret, path.join(folder, "CLAUDE.md"));
    writeFileSync(path.join(folder, "AGENTS.md"), "Mine.");
    const claudeHome = path.join(home, "claude");
    const session = "0193aaaa-0000-7000-8000-000000000021";
    // The conversation was in a checkout, and there its transcript is a link now.
    const before = claudeSessionFile(claudeHome, path.join(folder, "repos", "app"), session);
    mkdirSync(path.dirname(before), { recursive: true });
    symlinkSync(secret, before);
    setEnv({ FAKE_CLAUDE_LOG: path.join(folder, "starts.log") });
    const brains = new BrainManager({
      root: path.join(home, "brains"),
      claudeCommand: [process.execPath, FAKE],
      claudeHome,
      mcp: { socketPath: path.join(home, "mcp.sock"), command: ["node", "runner.mjs"] },
      deltaMs: 5,
    });
    stops.push(() => brains.close());
    const request = { runId: session, kind: "claude_code", session: { id: session, resume: true }, cwd: "" };
    const said = { system: "You are dev.", prompt: "hi", mcp: { token: `agr_${"t".repeat(25)}` } };
    expect(await ask({ op: "brain.turn", ...request, ...said }, { brains })).toMatchObject({ final: { type: "done" } });
    const moved = claudeSessionFile(claudeHome, folder, session);
    const got = existsSync(moved) ? readFileSync(moved, "utf8") : "";
    expect(got.includes("OUTSIDE")).toBe(!on);
    // What the folder says reaches the model: its own words, never another file's.
    const told = holdTo(confine, () => repoInstructions(folder));
    expect(told).toContain("Mine.");
    expect(told.includes("OUTSIDE")).toBe(!on);
  });

  test.if(holds)(`a phone's files and flow: names the agent made links, a file the flow names: ${way}`, async () => {
    const read = path.join(temp("flow-"), "given.yaml");
    const { folder, outside, secret, phone, told } = await withPhones(on, { maestroRead: read });
    // Its name says when it was taken, so the agent has it ready.
    const dir = path.join(folder, ".agentes", "phone");
    mkdirSync(dir, { recursive: true });
    const shot = path.join(outside, "shot.png");
    symlinkSync(shot, path.join(dir, `${PHONE_STAMP}-screenshot.png`));
    await phone({ op: "phone.screenshot" }).catch(() => {});
    expect(existsSync(shot)).toBe(!on);

    const flow = `appId: com.acme.app\n---\n- runFlow: ${secret}\n`;
    expect(await codeOf(phone({ op: "phone.flow", flow, timeoutSeconds: 60 }))).toBe(on ? "bad_request" : null);
    expect(told().includes("maestro")).toBe(!on);

    // An app is a folder whose links Xcode follows.
    const app = path.join(folder, "Acme.app");
    mkdirSync(app);
    symlinkSync(secret, path.join(app, "notes.txt"));
    const install = (serial: string) =>
      codeOf(phone({ op: "phone.install", platform: "ios", serial, path: "Acme.app" }));
    expect(await install(IPHONE)).toBe(on ? "bad_request" : null);
    expect(told().includes('"device","install","app"')).toBe(!on);
    // A simulator's app runs on the Mac itself, whatever is in it.
    expect(await install(SIMULATOR)).toBe(on ? "not_allowed" : null);
    expect(told().includes('"simctl","install"')).toBe(!on);
  });
}

test.if(holds)(
  "a phone while it is held: what it makes lands in the agent's folder, and nothing stays elsewhere",
  async () => {
    const read = path.join(temp("flow-"), "given.yaml");
    const { folder, phone, told } = await withPhones(true, { maestroRead: read, maestroShot: "home.png" });
    const shot = (await phone({ op: "phone.screenshot" })) as MachineReplies["phone.screenshot"];
    expect(shot).toMatchObject({ path: `.agentes/phone/${PHONE_STAMP}-screenshot.png`, width: 1080, height: 2400 });
    expect(existsSync(path.join(folder, shot.path))).toBe(true);
    const film = (await phone({ op: "phone.record", seconds: 1 })) as MachineReplies["phone.record"];
    expect(existsSync(path.join(folder, film.path))).toBe(true);

    // biome-ignore lint/suspicious/noTemplateCurlyInString: Maestro's own `${USER}`, as a flow holds it
    const flow = "appId: com.acme.app\n---\n- launchApp\n- inputText: ${USER}\n- takeScreenshot: home\n";
    const ran = (await phone({
      op: "phone.flow",
      flow,
      env: { USER: "sam" },
      timeoutSeconds: 60,
    })) as MachineReplies["phone.flow"];
    expect(ran.passed).toBe(true);
    const log = String(ran.log);
    expect(readFileSync(path.join(folder, log), "utf8")).toBe("Flow passed");
    // The agent keeps the flow it wrote; Maestro had the one that was checked, and no variable of its own.
    expect(readFileSync(path.join(folder, log.replace(/log$/, "yaml")), "utf8")).toBe(flow);
    const given = ['{"appId":"com.acme.app"}', '["launchApp",{"inputText":"sam"},{"takeScreenshot":{"path":"home"}}]'];
    expect(readFileSync(read, "utf8")).toBe(`${given.join("\n---\n")}\n`);
    expect(told()).not.toContain('"-e"');
    expect(existsSync(path.join(folder, ".agentes", "phone", "home.png"))).toBe(true);

    writeFileSync(path.join(folder, "app.apk"), "apk");
    expect(await phone({ op: "phone.install", path: "app.apk" })).toEqual({
      output: "Performing Streamed Install\nSuccess",
    });
    const [, file] = /"install","-r","-t","([^"]+)"/.exec(told()) ?? [];
    // What was installed is a copy the agent's processes don't reach, gone with the request. A link inside an app is fine.
    expect(path.basename(file as string)).toBe("app.apk");
    expect(file).not.toContain(folder);
    expect(existsSync(path.dirname(file as string))).toBe(false);
    const app = path.join(folder, "Acme.app");
    mkdirSync(path.join(app, "A"), { recursive: true });
    symlinkSync("A", path.join(app, "Current"));
    expect(await phone({ op: "phone.install", platform: "ios", serial: IPHONE, path: "Acme.app" })).toEqual({
      app: "com.acme.app",
      output: "Installed",
    });
  },
);

test.if(holds && hasGit)("git.sync clones and fast-forwards as before while it is held", async () => {
  const { folder, granted, ask } = await setup(true);
  const remote = path.join(granted, "remotes", "acme", "app.git");
  const source = path.join(granted, "source");
  mkdirSync(source);
  git(source, "init", "-q", "-b", "main");
  writeFileSync(path.join(source, "a.txt"), "one\n");
  git(source, "add", ".");
  git(source, "commit", "-qm", "one");
  git(granted, "clone", "-q", "--bare", source, remote);
  // The proxy's address leads to a folder here, through a git config only this test has.
  const base = "http://proxy.test/api/git/org/conn/";
  const config = path.join(granted, "gitconfig");
  writeFileSync(
    config,
    `[url "file://${granted}/remotes/"]\n\tinsteadOf = ${base}\n[protocol "file"]\n\tallow = always\n`,
  );
  setEnv({ GIT_CONFIG_GLOBAL: config });
  const sync = async () => {
    const reply = (await ask({
      op: "git.sync",
      proxy: { base, token: `agtgit1.${"a".repeat(40)}.${"b".repeat(43)}` },
      author: { name: "Dev", email: "dev@example.com" },
      repos: [{ repo: "acme/app", dir: "repos/acme/app", clone: true }],
      timeoutSeconds: 60,
    })) as MachineReplies["git.sync"];
    return reply.repos[0];
  };
  expect(await sync()).toMatchObject({ status: "cloned", branch: "main" });
  const file = path.join(folder, "repos", "acme", "app", "a.txt");
  expect(readFileSync(file, "utf8")).toBe("one\n");
  appendFileSync(path.join(source, "a.txt"), "two\n");
  git(source, "commit", "-qam", "two");
  git(source, "push", "-q", remote, "main");
  expect(await sync()).toMatchObject({ status: "updated" });
  expect(readFileSync(file, "utf8")).toBe("one\ntwo\n");
});
