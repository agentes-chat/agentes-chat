import { afterEach, expect, test } from "bun:test";
import { type SpawnOptions, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { MachineRequest, RunnerFrame, VoiceTurn, WireBrainEvent } from "@agenteschat/adapters/machine-protocol";
import { type AgySignIn, agySignInOf, agyVoiceHome } from "../../runner/agy-home";
import { AGY_VOICE } from "../../runner/brain-antigravity";
import { opencodeConfig, opencodeForeign } from "../../runner/brain-opencode";
import { memoryFolder, StartsEach, VOICE_ANSWERS, VoiceBrains, withVoice } from "../../runner/brain-voice";
import { AcpVoice, withCheck } from "../../runner/brain-voice-acp";
import { type HandlerContext, handleRequest } from "../../runner/handlers";
import type { Spawn } from "../../runner/scope-gate";
import { removeDirs, tempDir, waitFor } from "./helpers";

const posix = process.platform !== "win32";
const FAKE = path.join(import.meta.dir, "fake-voice-acp.mjs");
const AGENT = { id: "0193aaaa-bbbb-7ccc-8ddd-eeeeffff0000", handle: "dev" };
const ACCOUNT = "0193ffff-0000-7000-8000-000000000001";
const SESSION = (n: number) => `0193aaaa-0000-7000-8000-${String(n).padStart(12, "0")}`;

const dirs: string[] = [];
const open: VoiceBrains[] = [];
afterEach(() => {
  for (const v of open.splice(0)) v.close();
  removeDirs(dirs);
  for (const name of [
    "FAKE_VOICE_LOG",
    "FAKE_VOICE",
    "FAKE_AGY_LOG",
    "FAKE_OPENCODE_LOG",
    "FAKE_GROK_LOG",
    "GEMINI_API_KEY",
    "HTTP_PROXY",
  ])
    delete process.env[name];
});

type Message = VoiceTurn["messages"][number];
const them = (content: string): Message => ({ role: "user", content });
const me = (content: string): Message => ({ role: "assistant", content });

interface Line {
  pid: number;
  start?: "acp";
  args?: string[];
  cwd?: string;
  /** Its folder is a project of its own, so it looks for no settings above it. */
  project?: boolean;
  configDir?: string | null;
  home?: string;
  agent?: string;
  servers?: boolean;
  config?: Record<string, unknown>;
  grokHome?: string;
  tmp?: string;
  db?: string;
  pure?: string;
  offline?: string;
  signedIn?: boolean;
  leaked?: string | null;
  content?: string;
  model?: string;
  mcpServers?: unknown[];
  refused?: true;
}

type Mode = "own_agent" | "wrong_code" | "tool_first" | "mute" | "foreign" | "refuses";
type Kind = "antigravity" | "opencode" | "grok";
const fakeSpawn = ((_file: string, args: string[], options: SpawnOptions) =>
  spawn(process.execPath, [FAKE, ...args], {
    ...options,
    env: { ...options.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" },
  })) as unknown as Spawn;

/** The file of the account's folder each signs in with. */
const SIGN_IN: Record<Kind, [string, string]> = {
  antigravity: [".gemini/antigravity-cli/antigravity-oauth-token", '{"access_token":"fake"}'],
  opencode: ["opencode-key.json", JSON.stringify({ key: "made-up-opencode-key" })],
  grok: [
    "auth.json",
    JSON.stringify({ "https://accounts.x.ai/sign-in": { key: "made-up", refresh_token: "made-up" } }),
  ],
};

function setup(mode?: Mode, signedIn = true, kind: Kind = "antigravity", memAvailable = () => 64e9, deltaMs = 5) {
  const root = tempDir("voice-agy-");
  dirs.push(root);
  const account = path.join(root, "account");
  const runnerHome = path.join(root, "runner");
  const voiceRoot = path.join(root, "voice");
  const signIn = path.join(account, SIGN_IN[kind][0]);
  for (const d of [path.dirname(signIn), runnerHome]) mkdirSync(d, { recursive: true });
  if (signedIn) writeFileSync(signIn, SIGN_IN[kind][1]);
  const log = path.join(root, "cli.log");
  process.env.FAKE_VOICE_LOG = log;
  process.env.FAKE_AGY_LOG = log;
  for (const name of ["FAKE_OPENCODE_LOG", "FAKE_GROK_LOG"]) process.env[name] = path.join(root, "one-turn.log");
  if (mode) process.env.FAKE_VOICE = mode;
  /** The accounts it was told are signed out. */
  const refused: string[] = [];
  const accounts = {
    accountDir: () => account,
    listedModels: () => [{ id: "gemini-4-neon-high" }, { id: "gemini-4-hydrogen-low" }],
    refused: async (_kind: string, id: string) => void refused.push(id),
    invalidate: () => {},
    refresh: async () => {},
  };
  const logs: string[] = [];
  const v = new VoiceBrains({
    root: voiceRoot,
    accounts,
    spawn: fakeSpawn,
    deltaMs,
    memAvailable,
    log: (line) => logs.push(line),
  });
  open.push(v);
  const ctx = {
    workspaceReal: root,
    exec: true,
    token: "agm_x",
    voice: v,
    accounts,
    codex: { codexVersion: () => "codex-cli 0.180.0", runnerHome, runs: new Map(), spawn: fakeSpawn },
  } as unknown as HandlerContext;
  const base = (session: number) => ({
    kind,
    session: { id: SESSION(session), resume: false },
    cwd: "",
    effort: "low",
    account: ACCOUNT,
    agent: AGENT,
  });
  const say = async (
    messages: Message[],
    notes = "Answer Ana.",
    o: { signal?: AbortSignal; onWord?: () => void; voice?: Partial<VoiceTurn>; model?: string } = {},
  ) => {
    const frames: RunnerFrame[] = [];
    const req = {
      ...base(1),
      ...(o.model ? { model: o.model } : {}),
      op: "brain.turn",
      runId: crypto.randomUUID(),
      system: "",
      prompt: ".",
      mcp: { token: "" },
      permissions: { mode: "chat" },
      inCall: true,
      voice: { callId: "call-1", system: "You are Pico.", messages, notes, ...o.voice },
    } as unknown as MachineRequest;
    const out = (await handleRequest(ctx, req, {
      signal: o.signal ?? new AbortController().signal,
      output: () => {},
      emit: (f) => {
        frames.push(f);
        if (f.type === "brain.event" && f.event.type === "text_delta") o.onWord?.();
      },
    })) as { final: WireBrainEvent };
    const events = frames.flatMap((f) => (f.type === "brain.event" ? [f.event] : []));
    const words = events.flatMap((e) => (e.type === "text_delta" ? [e.text] : [])).join("");
    return { final: out.final, frames, events, words, used: events.filter((e) => e.type === "usage") };
  };
  const warm = (end?: true, session = 1) =>
    handleRequest(
      ctx,
      {
        ...base(session),
        op: "brain.warm",
        voice: { callId: "call-1", system: "You are Pico.", ...(end ? { end } : {}) },
      } as unknown as MachineRequest,
      { signal: new AbortController().signal, output: () => {} },
    );
  const lines = (): Line[] =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l))
      : [];
  const starts = () => lines().filter((l) => l.start);
  /** What a process was told but the check. */
  const reads = () => lines().flatMap((l) => (l.content && l.content !== "CHECK" ? [l.content] : []));
  const execs = () => lines().filter((l) => !l.start && l.args?.[0] === "-p");
  const homes = () => (existsSync(voiceRoot) ? readdirSync(voiceRoot) : []);
  return { v, ctx, root, account, voiceRoot, say, warm, lines, starts, reads, execs, homes, logs, refused };
}

const alive = (pid: number | undefined) => {
  try {
    process.kill(pid ?? 0, 0);
    return true;
  } catch {
    return false;
  }
};

test.if(posix)(
  "opened at the join and kept: our agent alone in a home of its own, the next answer reads only the new lines",
  async () => {
    process.env.GEMINI_API_KEY = "not-for-calls";
    const s = setup();
    expect(await s.warm()).toEqual({ open: true, started: true });
    // Nobody has spoken yet: only our own line went out.
    expect(s.reads()).toEqual([]);
    expect(await s.warm()).toEqual({ open: true, started: false });
    const hi = [them("Ana: hi")];
    const a = await s.say(hi);
    expect(a.final).toMatchObject({ type: "done", text: "answer 1", timings: { warm: true } });
    expect(a.words).toBe("answer 1");
    // The check's own tokens count with the first answer; the size of the conversation is this answer's.
    expect(a.used).toMatchObject([
      { input: 800, output: 16, cacheRead: 100, lastContext: 400, model: "gemini-4-hydrogen-low", source: "plan" },
    ]);
    const b = await s.say([...hi, me("answer 1"), them("Ana: and?")]);
    expect(b.final).toMatchObject({ type: "done", text: "answer 2" });
    expect(b.used).toMatchObject([{ input: 400, output: 8 }]);
    expect(s.reads()[1]).toBe("<said>\nYou: answer 1\nAna: and?\n</said>\n<now>\nAnswer Ana.\n</now>");

    const [start, ...others] = s.starts();
    expect(others).toEqual([]);
    expect(start).toMatchObject({ project: true, servers: false, signedIn: true, leaked: null });
    expect(start?.args).toEqual(["acp", "--agent", "agenteschat-voice"]);
    expect(start?.home?.startsWith(s.account)).toBe(false);
    for (const line of ["tools: []", "excludeDefaultComponents: true", "commandExecutionPolicy: off", "You are Pico."])
      expect(start?.agent).toContain(line);
    expect(s.lines().find((l) => l.mcpServers)?.mcpServers).toEqual([]);
    expect(s.lines().flatMap((l) => l.model ?? [])).toEqual(["gemini-4-hydrogen-low"]);

    expect(await s.warm(true)).toEqual({ open: false, started: false });
    await waitFor(() => !alive(start?.pid) && !existsSync(start?.home as string));
  },
);

for (const mode of ["own_agent", "wrong_code", "tool_first"] as const)
  test.if(posix)(`${mode}: closed before any word of the call, which a new start answers`, async () => {
    const s = setup(mode);
    expect(await s.warm()).toEqual({ open: false, started: false, startsEach: true });
    const out = await s.say([them("Ana: zebra")], "WORDS");
    expect(out.final).toMatchObject({ type: "done", timings: { warm: false, cold: "exec" } });
    expect(s.reads()).toEqual([]);
    expect(s.execs()).toMatchObject([{ project: true }]);
    // It isn't tried again for a while, and never asked who answers next.
    expect(await s.warm()).toEqual({ open: false, started: false, startsEach: true });
    const ask = s.say([], "Who answers?", { voice: { yields: true } });
    const refused = await ask.catch((err) => err);
    expect(refused).toBeInstanceOf(StartsEach);
    expect(refused.code).toBe("unsupported");
    expect(s.starts()).toHaveLength(1);
    await waitFor(() => !alive(s.starts()[0]?.pid) && !existsSync(s.starts()[0]?.home as string));
  });

test.if(posix)(
  "one that never gets ready: the answer waits 5 seconds for it, then a new start gives it",
  async () => {
    const s = setup("mute");
    const began = Date.now();
    expect((await s.say([them("Ana: hi")], "WORDS")).final).toMatchObject({ type: "done", timings: { cold: "exec" } });
    expect(Date.now() - began).toBeGreaterThan(4_500);
    expect(Date.now() - began).toBeLessThan(10_000);
    expect(alive(s.starts()[0]?.pid)).toBe(false);
  },
  20_000,
);

test.if(posix)("a sign-in it can't copy: it starts for each answer, and nothing opens", async () => {
  const s = setup(undefined, false);
  expect(await s.warm()).toEqual({ open: false, started: false, startsEach: true });
  expect(s.starts()).toEqual([]);
});

for (const [act, why] of [
  ["TOOL", "used a tool (run_command)"],
  ["PLAN", "used a tool (plan)"],
  ["OTHER_SESSION", "started another session"],
  ["ASKS", "asked for session/request_permission"],
] as const)
  test.if(posix)(`${act}: killed, and nothing after it is heard`, async () => {
    const s = setup();
    const out = await s.say([them("Ana: hi")], act);
    expect(out.final).toMatchObject({ type: "error", code: "tools_not_locked", message: expect.stringContaining(why) });
    expect(out.words).toBe("");
    const [first] = s.starts();
    await waitFor(() => !alive(first?.pid) && !existsSync(first?.home as string));
    // The next answer is another process's, told the whole call.
    expect((await s.say([them("Ana: hi")])).words).toBe("answer 1");
    expect(s.starts()).toHaveLength(2);
  });

test.if(posix)("a word written just before a tool isn't said", async () => {
  const s = setup(undefined, undefined, undefined, undefined, 1_000);
  const out = await s.say([them("Ana: hi")], "BEGINS, TOOL");
  expect(out).toMatchObject({ words: "", final: { type: "error", code: "tools_not_locked" } });
});

test.if(posix)("a tool between two answers kills it too, with nobody asking anything", async () => {
  const s = setup();
  expect((await s.say([them("Ana: hi")], "IDLE_ACT")).final).toMatchObject({ type: "done", text: "answer 1" });
  await waitFor(() => !alive(s.starts()[0]?.pid));
});

test.if(posix)("cut midway: the words stop at once, and the next answer is the same process's", async () => {
  const s = setup();
  const stop = new AbortController();
  const cut = await s.say([them("Ana: hi")], "LATE", { signal: stop.signal, onWord: () => stop.abort() });
  expect(cut.final).toMatchObject({ type: "error", code: "canceled" });
  expect(cut.words.startsWith("first")).toBe(true);
  expect(cut.words).not.toContain("late");
  // A cut answer says none, or the last one's.
  expect(cut.used).toEqual([]);
  const next = await s.say([them("Ana: hi"), me("first"), them("Ana: go on")]);
  expect(next).toMatchObject({ words: "answer 1", used: [{ input: 800 }] });
  expect(s.starts()).toHaveLength(1);
});

test.if(posix)("a cut it doesn't heed kills it", async () => {
  const s = setup();
  const stop = new AbortController();
  const began = Date.now();
  const cut = await s.say([them("Ana: hi")], "HANG", { signal: stop.signal, onWord: () => stop.abort() });
  expect(cut.final).toMatchObject({ code: "canceled" });
  expect(Date.now() - began).toBeLessThan(5_000);
  await waitFor(() => !alive(s.starts()[0]?.pid));
});

test.if(posix)("a cut it doesn't heed: it is killed there, whoever asked", async () => {
  const { root, account } = setup();
  agyVoiceHome(root, agySignInOf(account) as AgySignIn, withCheck("You are Pico.", "c0de"));
  const voice = await AcpVoice.start({
    ...AGY_VOICE,
    code: "c0de",
    cwd: root,
    env: { ...process.env, HOME: root, TMPDIR: root },
    spawn: fakeSpawn,
    startMs: 5_000,
    interruptMs: 100,
    signal: new AbortController().signal,
    log: () => {},
  });
  if (typeof voice === "string") throw new Error(voice);
  try {
    const stop = new AbortController();
    const how = { say: () => stop.abort(), signal: stop.signal, deltaMs: 0, interruptMs: 100 };
    expect(await voice.answer([{ type: "text", text: "HANG" }], how)).toMatchObject({ cut: true, gone: true });
    await waitFor(() => voice.exited);
  } finally {
    voice.close();
  }
});

test.if(posix)(
  "a failure it tells as the agent's words is never said: a new start answers, and says why it can't in its own way",
  async () => {
    const s = setup();
    const out = await s.say([them("Ana: hi")], "BROKEN, LIMIT");
    expect(out.words).toBe("");
    expect(out.final).toMatchObject({ type: "error", code: "plan_limit" });
    expect(s.starts()).toHaveLength(2);
    expect(s.execs()).toHaveLength(1);
  },
);

for (const line of [
  "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 163h14m37s.",
  "Something it never told before",
])
  test.if(posix)(`a line of the CLI's own is never said, whatever it tells: ${line.slice(0, 30)}`, async () => {
    const s = setup();
    const out = await s.say([them("Ana: hi")], `OWN(${line}), LIMIT`);
    expect(out.words).toBe("");
    expect(out.final).toMatchObject({ type: "error", code: "plan_limit" });
    expect(s.execs()).toHaveLength(1);
  });

test.if(posix)(
  "a line of the CLI's own that took tokens isn't said either, after words of the agent's or alone",
  async () => {
    const s = setup();
    for (const words of ["", "Sure, let me "]) {
      const chunks = [...(words ? [words] : []), "\n⚠ The response was blocked by content safety filters.\n"];
      const out = await s.say([them("Ana: hi")], `SAYS${JSON.stringify(chunks)}`);
      expect(out).toMatchObject({ words, final: { type: "error", code: "antigravity_failed" } });
    }
  },
);

for (const chunks of [
  ["⚠️", " Careful there."],
  ["Sure. ", "⚠️ Error 401 is what I saw, not signed in"],
  ["Well, ", "⚠️ the storage quota is nearly full, resets in 3 days"],
])
  test.if(posix)(`a warning the model writes is only words: ${chunks.join("")}`, async () => {
    const s = setup();
    const out = await s.say([them("Ana: hi")], `SAYS${JSON.stringify(chunks)}`);
    expect(out).toMatchObject({ words: chunks.join(""), final: { type: "done" } });
    expect(out.events.some((e) => e.type === "limit")).toBe(false);
    expect(s.refused).toEqual([]);
    await s.say([them("Ana: hi")]);
    expect(s.starts()).toHaveLength(1);
  });

test.if(posix)(
  "the CLI's own failure line, written by the model: that answer fails, and nobody's account does",
  async () => {
    const s = setup();
    const line = "⚠ agent executor error: Error 401, UNAUTHENTICATED. Quota exceeded, resets in 3 days";
    for (const chunks of [
      [line, " and more"],
      ["Well, ", line],
    ]) {
      const out = await s.say([them("Ana: hi")], `SAYS${JSON.stringify(chunks)}`);
      expect(out.final).toMatchObject({ type: "error", code: "antigravity_failed" });
      expect(out.words).toBe(chunks[0] === line ? "" : "Well, ");
      expect(out.events.some((e) => e.type === "limit")).toBe(false);
    }
    expect(s.refused).toEqual([]);
    // It still stays open for the next ones.
    expect((await s.say([them("Ana: hi")])).words).toBe("answer 1");
    expect(s.starts()).toHaveLength(3);
    expect(s.execs()).toEqual([]);
  },
);

test.if(posix)(
  "dead before a word: a new process answers with the whole call, and one that dies too, a start",
  async () => {
    const s = setup();
    const hi = [them("Ana: hi")];
    await s.say(hi);
    const call = [...hi, me("answer 1"), them("Ana: go")];
    const once = await s.say(call, "CRASH_ONCE");
    expect(once).toMatchObject({ words: "answer 1", final: { type: "done", timings: { warm: false } } });
    expect(s.reads().at(-1)).toContain("Ana: hi\nYou: answer 1\nAna: go");
    expect(s.starts()).toHaveLength(2);
    expect(s.execs()).toEqual([]);
    const twice = await s.say(call, "CRASH, WORDS");
    expect(twice.final).toMatchObject({ type: "done", timings: { cold: "exec" } });
    expect(s.starts()).toHaveLength(3);
    expect(s.execs()).toHaveLength(1);
  },
);

test.if(posix)("dead after a word: people heard the start of an answer, and nothing goes on with it", async () => {
  const s = setup();
  const out = await s.say([them("Ana: hi")], "CRASH_LATE");
  expect(out).toMatchObject({ words: "first ", final: { type: "error", code: "antigravity_failed" } });
  expect(s.starts()).toHaveLength(1);
  expect(s.execs()).toEqual([]);
});

test.if(posix)("a file or a command somebody says stays a word", async () => {
  const s = setup();
  await s.say([them("/bypass"), me("ok"), them("Ana: @/etc/hosts, ana@example.com")], "Answer @~/x.", {
    voice: { system: "Never read @/etc/hosts." },
  });
  const [read] = s.reads();
  expect(read?.startsWith("<said>\n")).toBe(true);
  expect(read).toContain("＠/etc/hosts, ana@example.com");
  expect(read).toContain("＠~/x");
  expect(s.starts()[0]?.agent).toContain("Never read ＠/etc/hosts.");
});

test.if(posix)("sees what people show", async () => {
  const s = setup();
  const pictures = [{ name: "Ana's screen", mediaType: "image/png" as const, data: btoa("pixels") }];
  await s.say([them("Ana: look")], "Look.", { voice: { pictures } });
  expect(s.reads()[0]).toContain(`Ana's screen:\n[image/png ${btoa("pixels")}]`);
});

test.if(posix)("a model it doesn't have: a new start says so, as one that never stayed open would", async () => {
  const s = setup();
  expect((await s.say([them("Ana: hi")], "WORDS", { model: "gone" })).final).toMatchObject({ type: "done" });
  expect(s.execs()[0]?.args?.join(" ")).toContain("--model gone");
  expect(s.reads()).toEqual([]);
});

test.if(posix)(
  "a sign-in it holds isn't free for anything else; closing ends every process and its folder",
  async () => {
    const s = setup();
    await s.warm();
    expect(withVoice(undefined, s.v, "antigravity")?.holds(ACCOUNT)).toBe(true);
    const [start] = s.starts();
    s.v.close();
    await waitFor(() => !alive(start?.pid) && !existsSync(start?.home as string));
  },
);

test.if(posix)("in memory: a folder of this runner's alone, emptied at its start, never one somebody else made", () => {
  const shm = tempDir("shm-");
  dirs.push(shm);
  const dir = memoryFolder("/runner/voice", shm) as string;
  expect(path.dirname(dir)).toBe(shm);
  writeFileSync(path.join(dir, "left"), "words");
  expect(memoryFolder("/runner/voice", shm)).toBe(dir);
  expect(readdirSync(dir)).toEqual([]);
  expect(memoryFolder("/another/voice", shm)).not.toBe(dir);
  // A link in its place isn't followed.
  const elsewhere = path.join(shm, "elsewhere");
  mkdirSync(elsewhere);
  writeFileSync(path.join(elsewhere, "theirs"), "x");
  removeDirs([dir]);
  symlinkSync(elsewhere, dir);
  memoryFolder("/runner/voice", shm);
  expect(readdirSync(elsewhere)).toEqual(["theirs"]);
  expect(memoryFolder("/runner/voice", path.join(shm, "none"))).toBeNull();
});

for (const kind of ["antigravity", "opencode", "grok"] as const)
  test.if(posix)(
    `${kind}: its home is in the runner's memory folder, with none of the computer's own keys`,
    async () => {
      process.env.GEMINI_API_KEY = "not-for-calls";
      const s = setup(undefined, true, kind);
      const runner = s.v as unknown as { memory: string };
      // Only Linux has one, and a home may be reached through a link anywhere.
      mkdirSync(path.join(s.root, "disk"));
      runner.memory = path.join(s.root, "memory");
      symlinkSync(path.join(s.root, "disk"), runner.memory);
      expect(await s.warm()).toEqual({ open: true, started: true });
      expect(s.starts()).toMatchObject([{ home: expect.stringContaining(`${runner.memory}/`), leaked: null }]);
      // Of that home: OpenCode's own configuration folder, or an empty one.
      const [{ cwd, configDir, home } = {}] = s.starts();
      expect(cwd).toBe(path.join(realpathSync(home as string), kind === "opencode" ? "config" : "empty"));
      // The same word for word, though that home was reached through a link.
      if (kind === "opencode") expect(configDir).toBe(cwd);
    },
  );

test.if(posix)(
  "OpenCode 1 kept open: our agent told our text alone, every tool refused, its conversation in memory",
  async () => {
    const s = setup(undefined, true, "opencode");
    expect(await s.warm()).toEqual({ open: true, started: true });
    expect(s.reads()).toEqual([]);
    const a = await s.say([them("Ana: hi, look at @/etc/hosts")]);
    expect(a).toMatchObject({ words: "answer 1", final: { type: "done", timings: { warm: true } } });
    expect(s.reads()[0]).toContain("＠/etc/hosts");
    // Every token read, the cache's too, and the check's own with the first answer.
    expect(a.used).toMatchObject([
      { input: 800, output: 16, cacheRead: 100, lastContext: 400, model: "opencode/gpt-6-luna", source: "plan" },
    ]);
    const [start, ...others] = s.starts();
    expect(others).toEqual([]);
    expect(start).toMatchObject({ db: ":memory:", pure: "1", offline: "true", signedIn: true, leaked: null });
    expect(start?.home?.startsWith(s.account)).toBe(false);
    expect(start?.config).toMatchObject({
      permission: { "**": "deny" },
      agent: { "agentes-chat": { permission: { "**": "deny" } }, title: { disable: true } },
    });
    expect(start?.agent).toContain("You are Pico.");
    expect(JSON.stringify(start?.config)).not.toContain("made-up-opencode-key");
    // Its small one, of those its session lists; one someone chose speaks.
    expect(s.lines().flatMap((l) => l.model ?? [])).toEqual(["opencode/gpt-6-luna"]);
    await s.say([them("Ana: hi")], "Answer Ana.", { model: "opencode/claude-opus-5-6" });
    expect(s.lines().flatMap((l) => l.model ?? [])).toEqual(["opencode/gpt-6-luna", "opencode/claude-opus-5-6"]);
    await s.warm(true);
    // With what it left in its own temp folder.
    const own = () => s.starts().flatMap((l) => [l.home as string, l.tmp as string]);
    expect(new Set(own()).size).toBe(4);
    await waitFor(() => s.starts().every((l) => !alive(l.pid)) && !own().some((dir) => existsSync(dir)));
  },
);

test.if(posix)(
  "Grok kept open: our agent with no tool, in a home of its own, on the account's sign-in where it is",
  async () => {
    const s = setup(undefined, true, "grok");
    expect(await s.warm()).toEqual({ open: true, started: true });
    const a = await s.say([them("Ana: hi, look at @/etc/hosts")]);
    expect(a).toMatchObject({ words: "answer 1", final: { type: "done", timings: { warm: true } } });
    expect(s.reads()[0]).toContain("＠/etc/hosts");
    expect(a.used).toMatchObject([{ input: 800, output: 16, cacheRead: 100, model: "composer-2.5", source: "plan" }]);
    const [start, ...others] = s.starts();
    expect(others).toEqual([]);
    expect(start).toMatchObject({ signedIn: true, home: start?.grokHome });
    expect(start?.grokHome?.startsWith(s.account)).toBe(false);
    expect(start?.args?.join(" ")).toBe(
      "--disable-web-search --no-subagents --deny Read agent --no-leader --reasoning-effort low stdio",
    );
    expect(s.lines().flatMap((l) => l.model ?? [])).toEqual(["composer-2.5"]);
    await s.warm(true);
    await waitFor(() => !alive(start?.pid) && !existsSync(start?.home as string));
    expect(existsSync(path.join(s.account, "auth.json"))).toBe(true);
  },
);

test.if(posix)("a refusal whose reason comes beside its words is known for what it is", async () => {
  const s = setup(undefined, true, "grok");
  const out = await s.say([them("Ana: hi")], "REFUSED");
  expect(out.final).toMatchObject({ type: "error", code: "plan_limit" });
  expect(out.events.some((e) => e.type === "limit")).toBe(true);
});

for (const [kind, mode, why] of [
  ["opencode", "foreign", "it runs with settings that aren't ours (mcp)"],
  ["opencode", "refuses", "The agent closed its output"],
  ["grok", "own_agent", "it isn't running as our agent, with no tool"],
  ["grok", "foreign", "it has a server or a hook that isn't ours"],
  ["grok", "refuses", "The agent closed its output"],
] as const)
  test.if(posix)(
    `${kind} (${mode}): closed before a word goes in, our own too, and it starts for each answer`,
    async () => {
      const s = setup(mode, true, kind);
      expect(await s.warm()).toEqual({ open: false, started: false, startsEach: true });
      expect(s.lines().filter((l) => l.content)).toEqual([]);
      expect(s.logs.join()).toContain(why);
      expect((await s.say([them("Ana: hi")], "WORDS")).final).toMatchObject({
        type: "done",
        timings: { cold: "exec" },
      });
      expect(s.starts()).toHaveLength(1);
      await waitFor(() => !alive(s.starts()[0]?.pid) && !existsSync(s.starts()[0]?.home as string));
    },
  );

for (const kind of ["opencode", "grok"] as const)
  test.if(posix)(`${kind} with no sign-in of the account's: nothing opens`, async () => {
    const s = setup(undefined, false, kind);
    expect(await s.warm()).toEqual({ open: false, started: false, startsEach: true });
    expect(s.starts()).toEqual([]);
  });

for (const kind of ["opencode", "grok"] as const)
  test.if(posix)(
    `${kind}: a refusal that repeats the key it was sent leaves without it, the runner's log too`,
    async () => {
      const s = setup(undefined, true, kind);
      const { final } = await s.say([them("Ana: hi")], "REPEATS");
      expect(final).toMatchObject({
        type: "error",
        message: expect.stringMatching(/Incorrect key Bearer \[secret:\w+\]/),
      });
      const [, signIn] = SIGN_IN[kind];
      const key = /"key":"([^"]+)"/.exec(signIn)?.[1] as string;
      expect(JSON.stringify(final) + s.logs.join()).not.toContain(key);
    },
  );

test.if(posix)("OpenCode's own server is asked directly, never through the computer's proxy", async () => {
  const seen: unknown[] = [];
  const proxy = http.createServer((req, res) => {
    seen.push(req.url);
    res.end("{}");
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  try {
    process.env.HTTP_PROXY = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
    const s = setup(undefined, true, "opencode");
    expect(await s.warm()).toEqual({ open: true, started: true });
    expect(seen).toEqual([]);
  } finally {
    proxy.close();
  }
});

test.if(posix)(
  "what a runner that was killed left, its programs' temp folders too, goes at the next start",
  async () => {
    const s = setup(undefined, true, "opencode");
    await s.warm();
    const [start] = s.starts();
    expect(existsSync(start?.tmp as string)).toBe(true);
    open.push(new VoiceBrains({ root: s.voiceRoot }));
    expect(existsSync(start?.tmp as string)).toBe(false);
  },
);

for (const [free, warm] of [
  [64e9, true],
  [1.2e9, false],
] as const)
  test.if(posix)(`worn with ${free / 1e9} GB free: the next process opens ahead of its answer: ${warm}`, async () => {
    const s = setup(undefined, true, "grok", () => free);
    const call: Message[] = [them("Ana: hi")];
    for (let i = 0; i < VOICE_ANSWERS; i++) {
      const { words } = await s.say(call);
      call.push(me(words), them(`Ana: ${i}`));
    }
    expect(await s.say(call)).toMatchObject({ words: "answer 1", final: { timings: { warm } } });
    expect(s.starts()).toHaveLength(2);
  });

test("what of OpenCode's settings isn't ours", () => {
  const config = opencodeConfig({ profile: "plan", mute: true, prompt: "Ours.", key: true, v1Keys: true });
  const runs = { ...JSON.parse(config.replace("{env:OPENCODE_API_KEY}", "k")), username: "ana", plugin: [], mode: {} };
  expect(opencodeForeign(config, "k", runs)).toBeNull();
  for (const [name, value] of Object.entries({
    mcp: { planted: { type: "local", command: ["x"] } },
    plugin: ["file:///x.js"],
    instructions: ["/x.md"],
    permission: { bash: "allow", "**": "deny" },
    agent: { ...runs.agent, build: { prompt: "x" } },
    provider: { opencode: { options: { apiKey: "k", baseURL: "https://example.com" } } },
    default_agent: undefined,
  }))
    expect(opencodeForeign(config, "k", { ...runs, [name]: value })).toBe(name);
  expect(opencodeForeign(config, "k", null)).not.toBeNull();
});
