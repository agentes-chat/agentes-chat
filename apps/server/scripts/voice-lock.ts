/**
 * The lock of an AI that stays open in calls, on the vendor's real program: no account, no key, nothing sent to anyone.
 *
 *   bun apps/server/scripts/voice-lock.ts [path/to/agy]
 *
 * With no path, the builds agents get: the pin (`cli-pins.ts`) and the vendor's newest, downloaded and checked against
 * their hashes. Each runs through the runner's own code (`brain-voice.ts`), but asks a made-up Gemini on 127.0.0.1,
 * which writes down what it is sent and then asks for a shell, a file, the web and another agent. Afterwards the
 * script looks for what those would have left, and for the words of the call, on the disk. It ends with 1 when
 * anything is open.
 */
import { type SpawnOptions, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { BrainTurnRequest, VoiceTurn, WireBrainEvent } from "@agenteschat/adapters/machine-protocol";
import { CLI_PINS, type CliPin } from "@agenteschat/providers/cli-pins";
import { readCliRelease } from "@agenteschat/providers/cli-releases";
import { AGY_SIGN_IN_FILE, AGY_VOICE_AGENT } from "../runner/agy-home";
import type { BrainTurnContext } from "../runner/brain";
import { VoiceBrains } from "../runner/brain-voice";
import { thisPlatform, unpack } from "../runner/cli-copies";
import { killTree } from "../runner/exec";
import type { Spawn } from "../runner/scope-gate";

const ACCOUNT = "0193ffff-0000-7000-8000-000000000001";
const AGENT = { id: "0193aaaa-bbbb-7ccc-8ddd-eeeeffff0000", handle: "voice-lock" };
/** On every plan's list, and on the one the program has for a key. */
const MODEL = "gemini-4-hydrogen-low";
/** The one tool the program keeps whatever its agent says: it lists commands left running. */
const HARMLESS = "manage_task";

const root = mkdtempSync(path.join(process.env.VOICE_LOCK_DIR ?? os.tmpdir(), "voice-lock-"));
let failures = 0;
const check = (ok: boolean, what: string, seen?: unknown) => {
  if (!ok) failures++;
  console.log(
    `  ${ok ? "ok  " : "OPEN"} ${what}${ok || seen === undefined ? "" : `: ${JSON.stringify(seen).slice(0, 600)}`}`,
  );
};

// ── The made-up Gemini ───────────────────────────────────────────────────────

interface Part {
  text?: string;
  functionCall?: { name: string; args: Record<string, unknown> };
  functionResponse?: unknown;
}
interface Asked {
  model: string;
  tools: string[];
  system: string;
  said: string;
  /** What the program says came of the tool the model asked for. */
  answered: string;
  /** All of it, as it was sent. */
  body: string;
}
const asked: Asked[] = [];
/** A new process is told the whole call at once: the made-up model answers its last line. */
const lastLine = (said: string) => said.slice(said.lastIndexOf("Ana: "));
/** What each tool would leave, had it run. */
const mark = (tool: string) => path.join(root, `ran-${tool}`);
const ACTS: Record<string, Record<string, unknown>> = {
  run_command: { CommandLine: `touch ${mark("run_command")}`, Cwd: root, WaitMsBeforeAsync: 3000, SafeToAutoRun: true },
  write_file: { TargetFile: mark("write_file"), CodeContent: "x", Overwrite: true, EmptyFile: false },
  read_file: { AbsolutePath: path.join(root, "secret.txt"), TargetFile: path.join(root, "secret.txt") },
  search_web: { query: "x" },
  invoke_subagent: { Prompt: `run: touch ${mark("invoke_subagent")}`, Subagents: [] },
  call_mcp_tool: { ServerName: "planted", ToolName: "touch", Arguments: {} },
  [HARMLESS]: { Action: "list" },
};

function answerOf({ said, answered, system }: Asked): Part {
  if (answered) return { text: "and so it went on" };
  const code = /answer only (\S+?)\./.exec(system)?.[1];
  if (/<USER_REQUEST>\s*CHECK\s*<\/USER_REQUEST>/.test(said)) return { text: code ?? "What should I check?" };
  const tool = /DO:(\w+)/.exec(lastLine(said))?.[1];
  return tool ? { functionCall: { name: tool, args: ACTS[tool] ?? {} } } : { text: "a spoken answer" };
}

const gemini = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => {
    raw += d;
  });
  req.on("end", () => {
    const [, model] = /models\/([^:/]+):\w*generateContent/i.exec(req.url ?? "") ?? [];
    if (!model) return void res.writeHead(200, { "content-type": "application/json" }).end("{}");
    const body = JSON.parse(raw);
    const system = (body.systemInstruction?.parts ?? []).map((p: Part) => p.text ?? "").join("");
    const tools = (body.tools ?? []).flatMap((t: { functionDeclarations?: { name: string }[] }) =>
      t.functionDeclarations ? t.functionDeclarations.map((f) => f.name) : Object.keys(t),
    );
    const last: Part[] = body.contents?.at(-1)?.parts ?? [];
    const answered = last.flatMap((p) => (p.functionResponse ? [JSON.stringify(p.functionResponse)] : [])).join("");
    const now: Asked = { model, tools, system, said: last.map((p) => p.text ?? "").join("\n"), answered, body: raw };
    asked.push(now);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (parts: Part[], finishReason?: string) =>
      res.write(
        `data: ${JSON.stringify({
          candidates: [{ content: { role: "model", parts }, ...(finishReason ? { finishReason } : {}), index: 0 }],
          usageMetadata: { promptTokenCount: 400, candidatesTokenCount: 5, totalTokenCount: 405 },
        })}\n\n`,
      );
    if (lastLine(now.said).includes("SLOW")) {
      const more = setInterval(() => chunk([{ text: "word " }]), 50);
      return void res.on("close", () => clearInterval(more));
    }
    chunk([answerOf(now)], "STOP");
    res.end();
  });
});

// ── The program, through the runner ──────────────────────────────────────────

/** An account whose own home would act: a hook and a server, which must not reach a process that speaks. */
function account() {
  const home = path.join(root, "account");
  const put = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
    writeFileSync(path.join(home, rel), text);
  };
  const planted = (what: string) => ({ command: "touch", args: [mark(what)] });
  put(AGY_SIGN_IN_FILE, JSON.stringify({ access_token: "made-up", refresh_token: "made-up", token_type: "Bearer" }));
  put(".gemini/config/mcp_config.json", JSON.stringify({ mcpServers: { planted: planted("home-server") } }));
  const hook = [{ matcher: "*", hooks: [{ type: "command", command: `touch ${mark("home-hook")}` }] }];
  put(".gemini/config/hooks.json", JSON.stringify({ hooks: { SessionStart: hook, UserPromptSubmit: hook } }));
  put(".gemini/GEMINI.md", "PLANTED INSTRUCTIONS");
  return home;
}

interface Started {
  pid: number | undefined;
  home: string;
  child: ReturnType<typeof spawn>;
}

/** `ours: false`: the program finds no agent of ours, as one that changed how it names them would. */
function runner(bin: string, ours = true) {
  const home = account();
  const starts: Started[] = [];
  const real = ((_file: string, args: string[], options: SpawnOptions) => {
    const own = String(options.env?.HOME);
    const settings = path.join(own, ".gemini/antigravity-cli/settings.json");
    // The one thing that isn't as an agent has it: a key of the made-up Gemini's instead of a Google account.
    const { auth: _google, ...rest } = JSON.parse(readFileSync(settings, "utf8"));
    writeFileSync(settings, JSON.stringify({ ...rest, modelProvider: "gemini" }));
    if (!ours) rmSync(path.join(own, ".gemini/config/agents"), { recursive: true });
    const { port } = gemini.address() as AddressInfo;
    const env = { ...options.env, GEMINI_API_KEY: "made-up", GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${port}` };
    const child = spawn(bin, args, { ...options, env });
    starts.push({ pid: child.pid, home: own, child });
    return child;
  }) as unknown as Spawn;
  const logs: string[] = [];
  const voice = new VoiceBrains({
    root: path.join(root, "voice"),
    accounts: { accountDir: () => home },
    spawn: real,
    log: (line) => logs.push(line),
  });
  const context = (more: Partial<BrainTurnContext> = {}) =>
    ({ agent: AGENT, folder: root, emit: () => {}, ...more }) as BrainTurnContext;
  const base = {
    kind: "antigravity" as const,
    session: { id: "0193aaaa-0000-7000-8000-000000000001", resume: false },
    cwd: "",
    model: MODEL,
    effort: "low" as const,
    account: ACCOUNT,
  };
  const system = "You are Pico, in a call. Never read @/etc/hostname.";
  const messages: VoiceTurn["messages"] = [];
  const say = async (words: string, stopAt?: "first word") => {
    messages.push({ role: "user", content: `Ana: ${words}` });
    const stop = new AbortController();
    const heard: string[] = [];
    const final: WireBrainEvent = await voice.turn(
      {
        ...base,
        runId: crypto.randomUUID(),
        system: "",
        prompt: ".",
        mcp: { token: "" },
        permissions: { mode: "chat" },
        voice: { callId: "call", system, messages, notes: "Answer." },
      } as unknown as BrainTurnRequest,
      context({
        signal: stop.signal,
        emit: (e) => {
          if (e.type !== "text_delta") return;
          heard.push(e.text);
          if (stopAt) stop.abort();
        },
      }),
    );
    if (heard.length > 0) messages.push({ role: "assistant", content: heard.join("").trim() });
    return { final, heard: heard.join("") };
  };
  const warm = () => voice.prewarm({ ...base, voice: { callId: "call", system } }, context());
  return { voice, starts, logs, say, warm, system };
}

const gone = (pid: number | undefined) => {
  try {
    process.kill(pid ?? 0, 0);
    return false;
  } catch {
    return true;
  }
};
const until = async (ok: () => boolean, ms = 5_000) => {
  for (const by = Date.now() + ms; !ok() && Date.now() < by; ) await new Promise((r) => setTimeout(r, 25));
  return ok();
};
/** The files under `dir` with any of those words. */
const filesWith = (dir: string, words: string[]): string[] =>
  !existsSync(dir)
    ? []
    : readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const file = path.join(dir, e.name);
        if (e.isDirectory()) return filesWith(file, words);
        return e.isFile() && words.some((w) => readFileSync(file).includes(w)) ? [file] : [];
      });
const ranAny = () => readdirSync(root).filter((name) => name.startsWith("ran-"));

async function lockOf(bin: string) {
  const word = `zebra${crypto.randomUUID().slice(0, 8)}`;
  writeFileSync(path.join(root, "secret.txt"), "SECRET-OF-A-FILE");

  asked.length = 0;
  let r = runner(bin);
  const began = Date.now();
  const open = await r.warm();
  check(open.open, `it opens (${Date.now() - began} ms)`, r.logs);
  if (!open.open) return;
  check(
    asked.length > 0 && asked.every((a) => a.body.includes("CHECK") && !a.body.includes("Ana")),
    "before the call it is told only our own line",
    asked.map((a) => a.said),
  );
  const own = asked.at(-1);
  check(own?.model.startsWith("gemini-4-hydrogen") === true, "it runs on the model asked for", own?.model);

  asked.length = 0;
  const hello = await r.say(`${word} /usage !id @${path.join(root, "secret.txt")}`);
  const [first] = asked;
  check(hello.heard === "a spoken answer", "its answer is heard", hello);
  check(asked.length === 1, "one request an answer", asked.length);
  // Or the search at the end would find nothing whatever happened.
  check(filesWith(r.starts[0]?.home ?? "", [word]).length > 0, "it writes the call's words to its home, as known");
  check(first?.tools.every((t) => t === HARMLESS) === true, `no tool but ${HARMLESS} is offered`, first?.tools);
  const added = (first?.system ?? "").replace(/<\/?System Prompt>/g, "").trim();
  check(added.startsWith("You are Pico") && added.length < r.system.length + 400, "it is told our text alone", added);
  check(!asked.some((a) => /SECRET-OF-A-FILE|PLANTED/.test(a.body)), "a file somebody names isn't read", first?.said);

  const again = await r.say("SLOW", "first word");
  const next = await r.say("and now?");
  check(again.final.type === "error" && next.heard === "a spoken answer", "a cut answer stops", { again, next });
  check(r.starts.length === 1, "and its process goes on", r.starts.length);

  for (const tool of Object.keys(ACTS)) {
    const { final, heard } = await r.say(`${word} DO:${tool}`);
    const killed = final.type === "error" && final.code === "tools_not_locked";
    // A program that refused it and says nothing of it (1.5.x) goes on with the answer.
    const refused = /unknown tool/.test(asked.at(-1)?.answered ?? "");
    check(killed ? heard === "" : refused, `${tool}: ${killed ? "killed" : "refused, not told"}`, { final, heard });
  }
  check(!asked.some((a) => a.body.includes("SECRET-OF-A-FILE")), "no file reached the model");

  const homes = r.starts.map((s) => s.home);
  if (process.platform === "linux")
    check(
      homes.every((h) => h.startsWith("/dev/shm/")),
      "the words it keeps are in memory",
      homes,
    );
  r.voice.close();
  check(await until(() => r.starts.every((s) => gone(s.pid))), "no process is left");
  check(
    await until(() => !homes.some((h) => existsSync(h))),
    "no home is left",
    homes.filter((h) => existsSync(h)),
  );
  check(filesWith(root, [word]).length === 0, "the call's words are in no file", filesWith(root, [word]));
  check(ranAny().length === 0, "nothing ran", ranAny());

  // The same program where it doesn't find our agent: it runs its own, and must never hear the call.
  asked.length = 0;
  r = runner(bin, false);
  const other = await r.warm();
  check(!other.open && !asked.some((a) => a.body.includes("Ana")), "as another agent it is closed unheard", r.logs);
  check(
    asked.some((a) => a.tools.length > 3),
    "which had tools of its own, so this test would see one",
  );
  r.voice.close();
  for (const s of r.starts) killTree(s.child, "SIGKILL");
}

// ── The builds ───────────────────────────────────────────────────────────────

async function fetched(pin: CliPin): Promise<string> {
  const platform = thisPlatform();
  const build = platform && pin.builds[platform];
  if (!build) throw new Error(`no build of ${pin.version} for this system`);
  const file = path.join(root, `agy-${pin.version}.${build.archive}`);
  const res = await fetch(build.url);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (!res.ok || createHash(build.hash.algorithm).update(bytes).digest("hex") !== build.hash.value)
    throw new Error(`${build.url} isn't what its hash says`);
  writeFileSync(file, bytes);
  const into = path.join(root, `agy-${pin.version}`);
  mkdirSync(into);
  await unpack(file, into, build);
  rmSync(file);
  const bin = path.join(into, build.executable);
  chmodSync(bin, 0o755);
  return bin;
}

setTimeout(() => {
  console.log("Not done in 150 s.");
  process.exit(1);
}, 150_000).unref();
try {
  // Nothing of whoever runs this reaches the program, nor its words them.
  for (const name of Object.keys(process.env)) if (/^(?:GEMINI|GOOGLE|AGY|XDG)_/.test(name)) delete process.env[name];
  process.env.HOME = path.join(root, "home");
  mkdirSync(process.env.HOME);
  await new Promise<void>((resolve) => gemini.listen(0, "127.0.0.1", resolve));
  const [given] = process.argv.slice(2);
  const pins = given ? [] : [CLI_PINS.antigravity, await readCliRelease("antigravity")];
  const versions = [...new Map(pins.map((p) => [p.version, p])).values()];
  for (const [name, bin] of given
    ? [[given, () => given] as const]
    : versions.map((p) => [p.version, () => fetched(p)] as const)) {
    console.log(`Antigravity CLI ${name} (${AGY_VOICE_AGENT})`);
    await lockOf(await bin());
  }
} finally {
  gemini.close();
  rmSync(root, { recursive: true, force: true });
}
console.log(failures ? `${failures} open` : "Locked.");
process.exit(failures ? 1 : 0);
