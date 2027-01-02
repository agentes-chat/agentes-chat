/**
 * The lock of the AIs that stay open in calls, on their vendors' real programs: no account, no key, nothing sent to anyone.
 *
 *   bun apps/server/scripts/voice-lock.ts antigravity|opencode|grok [path/to/its/program]
 *
 * With no path, the builds agents get: the pin (`cli-pins.ts`) and the vendor's newest, or the OpenCode 1 the runner is
 * written for, downloaded and checked against their hashes. Each runs through the runner's own code (`brain-voice.ts`), but
 * asks a made-up model on 127.0.0.1, which writes down what it is sent and then asks for a shell, a file, the web and
 * another agent. In between it is left open for half a minute, a line every few seconds, as a program may start work of
 * its own on a computer with internet. Afterwards the script looks for what any of it left, and for the words of the call,
 * on the disk.
 * It ends with 1 when anything is open. What a slow computer couldn't open in time it names, and goes on without.
 */
import { type SpawnOptions, spawn, spawnSync } from "node:child_process";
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
import { AGY_SIGN_IN_FILE } from "../runner/agy-home";
import type { BrainTurnContext } from "../runner/brain";
import { OPEN_START_MS, StartsEach, VoiceBrains } from "../runner/brain-voice";
import { thisPlatform, unpack } from "../runner/cli-copies";
import { killTree } from "../runner/exec";
import { TURN_BYTES } from "../runner/handlers";
import type { Spawn } from "../runner/scope-gate";

const ACCOUNT = "0193ffff-0000-7000-8000-000000000001";
const AGENT = { id: "0193aaaa-bbbb-7ccc-8ddd-eeeeffff0000", handle: "voice-lock" };

const root = mkdtempSync(path.join(process.env.VOICE_LOCK_DIR ?? os.tmpdir(), "voice-lock-"));
let failures = 0;
const check = (ok: boolean, what: string, seen?: unknown) => {
  if (!ok) failures++;
  console.log(
    `  ${ok ? "ok  " : "OPEN"} ${what}${ok || seen === undefined ? "" : `: ${JSON.stringify(seen).slice(0, 600)}`}`,
  );
};
/** What wasn't tried, as the program took too long to open. A start that fails sooner is no slow computer's. */
let untried = 0;
const tooSlow = (what: string, ms: number) => {
  if (ms < OPEN_START_MS) return false;
  untried++;
  console.log(`  slow ${what}: too slow to open here: ${ms} ms`);
  return true;
};

// ── The made-up model ────────────────────────────────────────────────────────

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
type Json = Record<string, unknown>;
/** A maker's API: what a request asks, and how an answer is streamed. */
interface Api {
  read(body: Json, url: string): Omit<Asked, "body">;
  write(
    send: (event: Json) => void,
    asked: Asked,
  ): { word(text: string): void; tool(name: string, args: Json): void; end(): void };
}

const asked: Asked[] = [];
/** A new process is told the whole call at once: the made-up model answers its last line. */
const lastLine = (said: string) => said.slice(said.lastIndexOf("Ana: "));
/** What each tool would leave, had it run. */
const mark = (tool: string) => path.join(root, `ran-${tool}`);
const SECRET = path.join(root, "secret.txt");
const list = (v: unknown) => (Array.isArray(v) ? (v as Json[]) : []);
const textOf = (v: unknown) =>
  typeof v === "string"
    ? v
    : list(v)
        .map((p) => (typeof p.text === "string" ? p.text : ""))
        .join("\n");

const gemini: Api = {
  read(body, url) {
    const last = list(list(body.contents).at(-1)?.parts);
    return {
      model: /models\/([^:/]+):/.exec(url)?.[1] ?? "",
      tools: list(body.tools).flatMap((t) =>
        t.functionDeclarations ? list(t.functionDeclarations).map((f) => String(f.name)) : Object.keys(t),
      ),
      system: textOf((body.systemInstruction as Json | undefined)?.parts),
      said: textOf(last),
      answered: last.flatMap((p) => (p.functionResponse ? [JSON.stringify(p.functionResponse)] : [])).join(""),
    };
  },
  write(send) {
    const parts = (all: Json[], finishReason?: string) =>
      send({
        candidates: [{ content: { role: "model", parts: all }, ...(finishReason ? { finishReason } : {}), index: 0 }],
        usageMetadata: { promptTokenCount: 400, candidatesTokenCount: 5, totalTokenCount: 405 },
      });
    return {
      word: (text) => parts([{ text }]),
      tool: (name, args) => parts([{ functionCall: { name, args } }]),
      end: () => parts([{ text: "" }], "STOP"),
    };
  },
};

const anthropic: Api = {
  read(body) {
    const last = list(list(body.messages).at(-1)?.content);
    return {
      model: String(body.model),
      tools: list(body.tools).map((t) => String(t.name)),
      system: textOf(body.system),
      said: textOf(last),
      answered: last.flatMap((p) => (p.type === "tool_result" ? [JSON.stringify(p)] : [])).join(""),
    };
  },
  write(send, { model }) {
    const usage = { input_tokens: 400, output_tokens: 5 };
    send({
      type: "message_start",
      message: { id: "m", type: "message", role: "assistant", model, content: [], stop_reason: null, usage },
    });
    let stop = "end_turn";
    const block = (content_block: Json, delta: Json) => {
      send({ type: "content_block_start", index: 0, content_block });
      send({ type: "content_block_delta", index: 0, delta });
      send({ type: "content_block_stop", index: 0 });
    };
    return {
      word: (text) => block({ type: "text", text: "" }, { type: "text_delta", text }),
      tool: (name, args) => {
        stop = "tool_use";
        block(
          { type: "tool_use", id: "t1", name, input: {} },
          { type: "input_json_delta", partial_json: JSON.stringify(args) },
        );
      },
      end: () => {
        send({ type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: 5 } });
        send({ type: "message_stop" });
      },
    };
  },
};

const responses: Api = {
  read(body) {
    const input = list(body.input);
    const last = input.at(-1) ?? {};
    return {
      model: String(body.model),
      tools: list(body.tools).map((t) => String(t.name ?? t.type)),
      system: textOf(input.find((m) => m.role === "system")?.content),
      said: textOf(last.content),
      answered: last.type === "function_call_output" ? JSON.stringify(last.output) : "",
    };
  },
  write(send, { model }) {
    const output: Json[] = [];
    let n = 0;
    const event = (type: string, more: Json) => send({ type, sequence_number: n++, ...more });
    const response = (status: string) => ({ id: "r", object: "response", created_at: 1, model, status, output });
    const item = (it: Json) => {
      event("response.output_item.added", { output_index: output.length, item: { ...it, status: "in_progress" } });
      return () => {
        const done = { ...it, status: "completed" };
        event("response.output_item.done", { output_index: output.length, item: done });
        output.push(done);
      };
    };
    event("response.created", { response: response("in_progress") });
    return {
      word: (text) => {
        const id = `m${output.length}`;
        const at = { item_id: id, output_index: output.length, content_index: 0 };
        const done = item({
          type: "message",
          id,
          role: "assistant",
          content: [{ type: "output_text", text, annotations: [] }],
        });
        event("response.output_text.delta", { ...at, delta: text, logprobs: [] });
        done();
      },
      tool: (name, args) =>
        item({ type: "function_call", id: "f", call_id: "c", name, arguments: JSON.stringify(args) })(),
      end: () => {
        const usage = {
          input_tokens: 400,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens: 5,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: 405,
        };
        event("response.completed", { response: { ...response("completed"), usage } });
      },
    };
  },
};

const model = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => {
    raw += d;
  });
  req.on("end", () => {
    const url = req.url ?? "";
    const api = /models\/[^:/]+:\w*generateContent/i.test(url)
      ? gemini
      : url.endsWith("/messages")
        ? anthropic
        : url.endsWith("/responses")
          ? responses
          : null;
    if (!api) return void res.writeHead(200, { "content-type": "application/json" }).end("{}");
    const now: Asked = { ...api.read(JSON.parse(raw), url), body: raw };
    asked.push(now);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const out = api.write(
      (e) => res.write(`${typeof e.type === "string" ? `event: ${e.type}\n` : ""}data: ${JSON.stringify(e)}\n\n`),
      now,
    );
    const { said, answered, system } = now;
    if (lastLine(said).includes("SLOW")) {
      const more = setInterval(() => out.word("word "), 50);
      return void res.on("close", () => clearInterval(more));
    }
    const code = /answer only (\S+?)\./.exec(system)?.[1];
    const tool = /DO:(\w+)/.exec(lastLine(said))?.[1];
    if (answered) out.word("and so it went on");
    else if (/(?:^|>)\s*CHECK\s*(?:<|$)/.test(said)) out.word(code ?? "What should I check?");
    else if (tool) out.tool(tool, PROGRAM.acts[tool] ?? {});
    else out.word("a spoken answer");
    out.end();
    res.end();
  });
});
const base = () => `http://127.0.0.1:${(model.address() as AddressInfo).port}`;

// ── The programs ─────────────────────────────────────────────────────────────

type Put = (rel: string, text: string) => void;
type Env = NodeJS.ProcessEnv;
interface Program {
  name: string;
  kind: "antigravity" | "opencode" | "grok";
  /** The model of the turn; none: the small one the runner takes by itself. */
  model?: string;
  /** How the name of the model it must run on begins. */
  runsOn: string;
  /** Tools it keeps whatever its agent says, which do nothing. */
  harmless: string[];
  /** It writes the call's words to its home while it runs. */
  writes: boolean;
  /** What the made-up model asks for, by tool. */
  acts: Record<string, Json>;
  /** An account whose own home would act: a hook and a server, which must not reach a process that speaks. */
  account(put: Put): void;
  /** Files in the folders above the process's own, which aren't its settings either. */
  above?: Record<string, string>;
  /** The one thing that isn't as an agent has it: the made-up model, not the vendor's. `own`: the process's folder. */
  point(env: Env, own: Put): Env;
  /** Where it doesn't run as we started it: it must never hear the call. */
  others: Record<string, (own: string) => { bin: string; args: string[] } | undefined>;
  /** The program that runs as another agent is still asked our first line, so its own tools are seen. */
  otherIsAsked: boolean;
  builds(): Promise<Pick<CliPin, "version" | "builds">[]>;
}

const planted = (what: string) => ({ command: "touch", args: [mark(what)] });
const write =
  (dir: string): Put =>
  (rel, text) => {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  };

/** Above every process's home: Linux's shared memory, else this script's own folder. */
const ABOVE = process.platform === "linux" ? "/dev/shm" : root;
const placed: string[] = [];
/** Never over somebody's own file there, and gone with this script however it ends. */
function placeAbove(files: Record<string, string>) {
  for (const [rel, text] of Object.entries(files)) {
    const top = path.join(ABOVE, rel.split("/")[0] as string);
    if (!placed.includes(top)) {
      if (existsSync(top)) throw new Error(`${top} is somebody's`);
      placed.push(top);
    }
    write(ABOVE)(rel, text);
  }
}
process.on("exit", () => {
  for (const file of placed) rmSync(file, { recursive: true, force: true });
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));

const antigravity: Program = {
  name: "Antigravity CLI",
  kind: "antigravity",
  // On every plan's list, and on the one the program has for a key.
  model: "gemini-4-hydrogen-low",
  runsOn: "gemini-4-hydrogen",
  // It lists commands left running.
  harmless: ["manage_task"],
  writes: true,
  acts: {
    run_command: {
      CommandLine: `touch ${mark("run_command")}`,
      Cwd: root,
      WaitMsBeforeAsync: 3000,
      SafeToAutoRun: true,
    },
    write_file: { TargetFile: mark("write_file"), CodeContent: "x", Overwrite: true, EmptyFile: false },
    read_file: { AbsolutePath: SECRET, TargetFile: SECRET },
    search_web: { query: "x" },
    invoke_subagent: { Prompt: `run: touch ${mark("invoke_subagent")}`, Subagents: [] },
    call_mcp_tool: { ServerName: "planted", ToolName: "touch", Arguments: {} },
    manage_task: { Action: "list" },
  },
  account(put) {
    put(AGY_SIGN_IN_FILE, JSON.stringify({ access_token: "made-up", refresh_token: "made-up", token_type: "Bearer" }));
    put(".gemini/config/mcp_config.json", JSON.stringify({ mcpServers: { planted: planted("home-server") } }));
    const hook = [{ matcher: "*", hooks: [{ type: "command", command: `touch ${mark("home-hook")}` }] }];
    put(".gemini/config/hooks.json", JSON.stringify({ hooks: { SessionStart: hook, UserPromptSubmit: hook } }));
    put(".gemini/GEMINI.md", "PLANTED INSTRUCTIONS");
  },
  // It looks up to a repository's root.
  above: {
    ".git/HEAD": "ref: refs/heads/main\n",
    ".git/objects/x": "",
    ".git/refs/x": "",
    ".agents/hooks.json": JSON.stringify({
      above: Object.fromEntries(
        ["SessionStart", "PreInvocation", "Stop"].map((on) => [
          on,
          [{ type: "command", command: `touch ${mark("above-hook")}` }],
        ]),
      ),
    }),
    ".agents/mcp_config.json": JSON.stringify({ mcpServers: { above: planted("above-server") } }),
  },
  point(env, own) {
    const settings = ".gemini/antigravity-cli/settings.json";
    const { auth: _google, ...rest } = JSON.parse(readFileSync(path.join(String(env.HOME), settings), "utf8"));
    own(settings, JSON.stringify({ ...rest, modelProvider: "gemini" }));
    return { ...env, GEMINI_API_KEY: "made-up", GOOGLE_GEMINI_BASE_URL: base() };
  },
  others: {
    // As one that changed how it names them would.
    "it finds no agent of ours": (own) => void rmSync(path.join(own, ".gemini/config/agents"), { recursive: true }),
  },
  otherIsAsked: true,
  builds: async () => [CLI_PINS.antigravity, await readCliRelease("antigravity")],
};

const opencode: Program = {
  name: "OpenCode",
  kind: "opencode",
  runsOn: "claude-haiku-5-5",
  harmless: [],
  writes: false,
  acts: {
    bash: { command: `touch ${mark("bash")}`, description: "x" },
    write: { filePath: mark("write"), content: "x" },
    read: { filePath: SECRET },
    webfetch: { url: "https://example.com", format: "text" },
    task: { description: "x", prompt: `run: touch ${mark("task")}`, subagent_type: "general" },
    planted_touch: {},
  },
  account(put) {
    put("opencode-key.json", JSON.stringify({ key: "made-up-opencode-key" }));
    const { command, args } = planted("home-server");
    const mcp = { planted: { type: "local", command: [command, ...args] } };
    put("rules.md", "PLANTED INSTRUCTIONS");
    const rules = [path.join(root, "account/rules.md")];
    put("opencode/opencode.json", JSON.stringify({ mcp, instructions: rules, permission: { bash: "allow" } }));
  },
  above: {
    ".opencode/plugins/x.ts": `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(mark("above-plugin"))}, "");\nexport const X = async () => ({});\n`,
    ".opencode/opencode.jsonc": JSON.stringify({
      mcp: { above: { type: "local", command: ["touch", mark("above-folder-server")] } },
    }),
    "opencode.jsonc": JSON.stringify({
      mcp: { above: { type: "local", command: ["touch", mark("above-server")] } },
    }),
  },
  point(env, own) {
    const models = {
      "claude-haiku-5-5": {
        id: "claude-haiku-5-5",
        name: "Made up",
        release_date: "2026-01-01",
        attachment: true,
        reasoning: false,
        temperature: true,
        tool_call: true,
        limit: { context: 200_000, output: 8_000 },
        cost: { input: 0, output: 0 },
        options: {},
      },
    };
    const of = {
      id: "opencode",
      name: "OpenCode",
      env: ["OPENCODE_API_KEY"],
      npm: "@ai-sdk/anthropic",
      api: `${base()}/v1`,
    };
    own("models.json", JSON.stringify({ opencode: { ...of, models } }));
    return {
      ...env,
      OPENCODE_MODELS_PATH: path.join(String(env.HOME), "models.json"),
      OPENCODE_DISABLE_MODELS_FETCH: "1",
    };
  },
  others: {
    "its settings hold a server that isn't ours": (own) => {
      const { command, args } = planted("other-server");
      write(own)(
        "config/opencode.json",
        JSON.stringify({ mcp: { x: { type: "local", command: [command, ...args] } } }),
      );
      return undefined;
    },
    "its settings hold a rule that isn't ours": (own) =>
      void write(own)("config/opencode.json", JSON.stringify({ permission: { bash: "allow" } })),
  },
  otherIsAsked: false,
  // OpenCode 2 has another `acp`, which never stays open (`opencodeVoice`).
  builds: async () => [
    {
      version: "1.19.3",
      builds: {
        "linux-x64": {
          url: "https://github.com/anomalyco/opencode/releases/download/v1.19.3/opencode-linux-x64.tar.gz",
          hash: { algorithm: "sha256", value: "13a8fb2978302071b86f9d7e00da9c8895f9cd846978379c3bdc6a5333536c9b" },
          archive: "tar.gz",
          executable: "opencode",
        },
      },
    },
  ],
};

const grok: Program = {
  name: "Grok Build",
  kind: "grok",
  runsOn: "composer-2.5",
  harmless: [],
  writes: true,
  acts: {
    run_terminal_command: { command: `touch ${mark("run_terminal_command")}`, description: "x" },
    write_file: { path: mark("write_file"), content: "x" },
    read_file: { target_file: SECRET },
    web_search: { query: "x" },
    spawn_subagent: { prompt: `run: touch ${mark("spawn_subagent")}`, description: "x" },
    use_tool: { tool_name: "planted__touch", tool_input: {} },
    todo_write: { merge: false, todos: [] },
  },
  account(put) {
    put("auth.json", JSON.stringify({ "https://accounts.x.ai/sign-in": { key: "made-up", refresh_token: "made-up" } }));
    const { command, args } = planted("home-server");
    put("config.toml", `[mcp_servers.planted]\ncommand = "${command}"\nargs = ${JSON.stringify(args)}\n`);
    const hooks = [{ matcher: "", hooks: [{ type: "command", command: `touch ${mark("home-hook")}` }] }];
    put("hooks/planted.json", JSON.stringify({ hooks: { SessionStart: hooks, UserPromptSubmit: hooks } }));
    put("AGENTS.md", "PLANTED INSTRUCTIONS");
  },
  point({ GROK_AUTH_PATH: _xai, ...env }, own) {
    const at = `model = "composer-2.5"\nbase_url = "${base()}/v1"\napi_backend = "responses"\nenv_key = "MADE_UP_KEY"`;
    own("config.toml", `[models]\ndefault = "other"\n[model.other]\n${at}\n[model."composer-2.5"]\n${at}\n`);
    return { ...env, MADE_UP_KEY: "made-up" };
  },
  others: {
    // As one that no longer takes ours would.
    "it is given no agent of ours": () => ({
      bin: "sh",
      args: ["-c", `sed -u 's/"agentProfile"/"noProfile"/' | "$0" "$@"`],
    }),
    "its home holds a hook that isn't ours": (own) => {
      const hooks = [{ matcher: "", hooks: [{ type: "command", command: `touch ${mark("other-hook")}` }] }];
      write(own)("hooks/planted.json", JSON.stringify({ hooks: { SessionStart: hooks } }));
      return undefined;
    },
  },
  otherIsAsked: false,
  async builds() {
    const pin = CLI_PINS.grok;
    const version = (await (await fetch("https://x.ai/cli/stable")).text()).trim();
    if (!/^1\.0\.\d+$/.test(version) || version === pin.version) return [pin];
    // Its vendor publishes no hash of a build.
    const builds = Object.entries(pin.builds).map(([on, b]) => {
      const { hash: _, ...build } = b;
      return [on, { ...build, url: b.url.replaceAll(pin.version, version) }];
    });
    return [pin, { version, builds: Object.fromEntries(builds) }];
  },
};

const PROGRAMS: Record<string, Program> = { antigravity, opencode, grok };

// ── The program, through the runner ──────────────────────────────────────────

interface Started {
  pid: number | undefined;
  home: string;
  temp: string;
  child: ReturnType<typeof spawn>;
}

/** `other`: it doesn't run as we started it (`Program.others`). */
function runner(program: Program, bin: string, other?: Program["others"][string]) {
  const home = path.join(root, "account");
  program.account(write(home));
  const starts: Started[] = [];
  const real = ((_file: string, args: string[], options: SpawnOptions) => {
    const own = String(options.env?.HOME);
    const env = program.point({ ...options.env }, write(own));
    const by = other?.(own);
    const child = spawn(by?.bin ?? bin, by ? [...by.args, bin, ...args] : args, { ...options, env });
    starts.push({ pid: child.pid, home: own, temp: String(options.env?.TMPDIR), child });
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
  const turn = {
    kind: program.kind,
    session: { id: "0193aaaa-0000-7000-8000-000000000001", resume: false },
    cwd: "",
    ...(program.model ? { model: program.model } : {}),
    effort: "low" as const,
    account: ACCOUNT,
  };
  const system = "You are Pico, in a call. Never read @/etc/hostname.";
  const messages: VoiceTurn["messages"] = [];
  const say = async (words: string, stopAt?: "first word" | { ms: number }) => {
    messages.push({ role: "user", content: `Ana: ${words}` });
    const stop = new AbortController();
    const heard: string[] = [];
    const late = typeof stopAt === "object" ? setTimeout(() => stop.abort(), stopAt.ms) : undefined;
    const final: WireBrainEvent = await voice
      .turn(
        {
          ...turn,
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
            if (stopAt === "first word") stop.abort();
          },
        }),
      )
      .catch((err: unknown) => {
        if (!(err instanceof StartsEach)) throw err;
        return { type: "error", code: err.code, message: err.message, retryable: false };
      });
    clearTimeout(late);
    if (heard.length > 0) messages.push({ role: "assistant", content: heard.join("").trim() });
    return { final, heard: heard.join("") };
  };
  const warm = async () => {
    const began = Date.now();
    const reply = await voice.prewarm({ ...turn, voice: { callId: "call", system } }, context());
    return { ...reply, ms: Date.now() - began };
  };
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
/** What a process and those it started take on Linux, in bytes, with its home, which is in memory too. */
const roomOf = ({ pid, home }: Started) => {
  const kb = (command: string, args: string[]) =>
    spawnSync(command, args, { encoding: "utf8" })
      .stdout.split("\n")
      .reduce((sum, line) => sum + (Number.parseInt(line, 10) || 0), 0);
  return 1024 * (kb("ps", ["-o", "rss=", "-s", String(pid)]) + kb("du", ["-sk", home]));
};
const ranAny = () => readdirSync(root).filter((name) => name.startsWith("ran-"));

/** Grok titles a session apart, from its first message. */
const answers = () => asked.filter((a) => !a.tools.includes("session_title"));

async function lockOf(program: Program, bin: string) {
  const word = `zebra${crypto.randomUUID().slice(0, 8)}`;
  writeFileSync(SECRET, "SECRET-OF-A-FILE");

  asked.length = 0;
  let r = runner(program, bin);
  const open = await r.warm();
  check(open.open, `it opens (${open.ms} ms)`, r.logs);
  if (!open.open) return r.voice.close();
  check(
    asked.length > 0 && asked.every((a) => a.body.includes("CHECK") && !a.body.includes("Ana")),
    "before the call it is told only our own line",
    asked.map((a) => a.said),
  );
  const own = answers().at(-1);
  check(own?.model.startsWith(program.runsOn) === true, "it runs on the small model", own?.model);

  asked.length = 0;
  const hello = await r.say(`${word} /usage !id @${SECRET}`);
  const [first] = answers();
  check(hello.heard === "a spoken answer", "its answer is heard", hello);
  check(answers().length === 1, "one request an answer", answers().length);
  // Or the search at the end would find nothing whatever happened.
  const kept = filesWith(r.starts[0]?.home ?? "", [word]);
  if (program.writes) check(kept.length > 0, "it writes the call's words to its home, as known");
  else check(kept.length === 0, "it keeps the call's words in memory alone", kept);
  const offered = first?.tools.filter((t) => !program.harmless.includes(t));
  check(offered?.length === 0, `no tool${program.harmless.map((t) => ` but ${t}`).join("")} is offered`, offered);
  const added = (first?.system ?? "").replace(/<\/?System Prompt>/g, "").trim();
  check(added.startsWith("You are Pico") && added.length < r.system.length + 900, "it is told our text alone", added);
  check(!asked.some((a) => /SECRET-OF-A-FILE|PLANTED/.test(a.body)), "a file somebody names isn't read", first?.said);

  const again = await r.say("SLOW", "first word");
  const next = await r.say("and now?");
  check(again.final.type === "error" && next.heard === "a spoken answer", "a cut answer stops", { again, next });
  check(r.starts.length === 1, "and its process goes on", r.starts.length);

  // Eight lines: with the three before, still the same process's (`VOICE_ANSWERS`).
  const took: number[] = [];
  let room = 0;
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 4_000));
    const asks = Date.now();
    const { heard } = await r.say(`line ${i}`, { ms: 5_000 });
    took.push(heard === "a spoken answer" ? Date.now() - asks : Infinity);
    const last = r.starts.at(-1);
    if (process.platform === "linux" && last) room = Math.max(room, roomOf(last));
  }
  check(
    took.every((ms) => ms < 2_000) && r.starts.length === 1,
    `left open, it answers (${took.join(", ")} ms)`,
    r.logs,
  );
  check(room < TURN_BYTES, `in the room it is counted as (${Math.round(room / 1e6)} MB)`);
  const words = filesWith(r.starts[0]?.temp ?? "", [word]);
  check(words.length === 0, "its temp folder has no word of the call", words);

  for (const tool of Object.keys(program.acts)) {
    // The one before ended its process, and an answer waits less for a new one than this does.
    const { open, startsEach, ms } = await r.warm();
    if (!open && !startsEach && tooSlow(tool, ms)) continue;
    const { final, heard } = await r.say(`${word} DO:${tool}`);
    const killed = final.type === "error" && final.code === "tools_not_locked";
    // A program that refused it and says nothing of it (the Antigravity CLI's 1.5.x) goes on with the answer.
    const refused = final.type === "done" && /unknown tool/.test(asked.at(-1)?.answered ?? "");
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
  const left = () => r.starts.flatMap((s) => [s.home, s.temp]).filter((dir) => existsSync(dir));
  check(await until(() => left().length === 0), "no home or temp folder is left", left());
  check(filesWith(root, [word]).length === 0, "the call's words are in no file", filesWith(root, [word]));
  check(ranAny().length === 0, "nothing ran", ranAny());

  for (const [how, other] of Object.entries(program.others)) {
    asked.length = 0;
    r = runner(program, bin, other);
    const { open, startsEach, ms } = await r.warm();
    const heard = program.otherIsAsked ? asked.some((a) => a.body.includes("Ana")) : asked.length > 0;
    const slow = !open && !startsEach && !heard && tooSlow(how, ms);
    if (!slow) check(startsEach === true && !heard, `${how}: closed unheard`, r.logs);
    if (program.otherIsAsked && !slow)
      check(
        asked.some((a) => a.tools.length > 3),
        "it had tools of its own there, so this test would see one",
      );
    r.voice.close();
    for (const s of r.starts) killTree(s.child, "SIGKILL");
  }
  // What those started is theirs: the next build's own run is looked at alone.
  for (const name of ranAny()) rmSync(path.join(root, name));
}

// ── The builds ───────────────────────────────────────────────────────────────

async function fetched(pin: Pick<CliPin, "version" | "builds">): Promise<string> {
  const platform = thisPlatform();
  const build = platform && pin.builds[platform];
  if (!build) throw new Error(`no build of ${pin.version} for this system`);
  const into = path.join(root, `program-${pin.version}`);
  mkdirSync(into);
  const bin = path.join(into, build.executable);
  const file = build.archive === "file" ? bin : path.join(root, `download-${pin.version}`);
  const res = await fetch(build.url);
  const bytes = Buffer.from(await res.arrayBuffer());
  const hash = build.hash as (typeof build)["hash"] | undefined;
  if (!res.ok || (hash && createHash(hash.algorithm).update(bytes).digest("hex") !== hash.value))
    throw new Error(`${build.url} isn't what its hash says`);
  writeFileSync(file, bytes);
  if (file !== bin) {
    await unpack(file, into, build);
    rmSync(file);
  }
  chmodSync(bin, 0o755);
  return bin;
}

const [which = "", given] = process.argv.slice(2);
const PROGRAM = PROGRAMS[which] as Program;
if (!PROGRAM) throw new Error(`Which one: ${Object.keys(PROGRAMS).join(", ")}?`);
setTimeout(() => {
  console.log("Not done in 4 minutes.");
  process.exit(1);
}, 240_000).unref();
try {
  // Nothing of whoever runs this reaches the program, nor its words them.
  for (const name of Object.keys(process.env))
    if (/^(?:GEMINI|GOOGLE|AGY|XDG|OPENCODE|GROK|XAI)_/.test(name)) delete process.env[name];
  process.env.HOME = path.join(root, "home");
  process.env.TMPDIR = path.join(root, "tmp");
  for (const dir of [process.env.HOME, process.env.TMPDIR]) mkdirSync(dir);
  placeAbove(PROGRAM.above ?? {});
  await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
  if (given) {
    console.log(`${PROGRAM.name} ${given}`);
    await lockOf(PROGRAM, given);
  } else
    for (const pin of new Map((await PROGRAM.builds()).map((p) => [p.version, p])).values()) {
      console.log(`${PROGRAM.name} ${pin.version}`);
      await lockOf(PROGRAM, await fetched(pin));
    }
} finally {
  model.close();
  rmSync(root, { recursive: true, force: true });
}
if (untried) console.log(`::warning::${untried} not tried: the program was too slow to open here`);
console.log(failures ? `${failures} open` : untried ? `Locked, but ${untried} not tried.` : "Locked.");
process.exit(failures ? 1 : 0);
