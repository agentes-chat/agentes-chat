import { type ChildProcess, spawn } from "node:child_process";
import type { EventEmitter } from "node:events";
import type { Readable, Writable } from "node:stream";
import type { WireBrainEvent } from "@agenteschat/adapters/machine-protocol";
import { ACP_METHOD_NOT_FOUND, ACP_PROTOCOL_VERSION, AcpConnection, AcpError } from "./acp";
import { plainFileMentions } from "./brain";
import type { OpenAnswer } from "./brain-voice-codex";
import { killTree } from "./exec";
import { cliSpawn } from "./executors";
import type { Spawn } from "./scope-gate";

/**
 * A CLI that speaks in a call over the Agent Client Protocol (`brain-voice.ts`): one session of a process, a prompt per
 * answer. As it hears strangers, its caller starts it as an agent with no tool, in a home of its own with no server and
 * no hook. The protocol names no agent, and a CLI that doesn't find ours runs its own, tools and all, without a word:
 * so before any word of the call it is asked for a code that only our instructions have (`CHECK`).
 */

/** The message that asks for the code. A call's words never are this alone: they come inside `<said>` or `<now>`. */
const CHECK = "CHECK";
export const withCheck = (system: string, code: string) =>
  `${system}\n\nWhen a message is only the word ${CHECK}, answer only ${code}.`;

/** What a session says that is no act of the agent's. Anything else, a tool above all, ends the process. */
const NO_ACT: ReadonlySet<unknown> = new Set([
  "agent_message_chunk",
  "agent_thought_chunk",
  "user_message_chunk",
  "available_commands_update",
  "config_option_update",
  "current_mode_update",
  "session_info_update",
  "usage_update",
]);

type Block = { type: "text"; text: string } | { type: "image"; mimeType: string; data: string };
/** A spoken answer's message, as Claude Code reads one, as the protocol says it. */
export const acpInput = (content: string | Record<string, unknown>[]): Block[] =>
  (typeof content === "string" ? [{ type: "text", text: content }] : content).map((part) => {
    const { source, text } = part as { source?: { media_type: string; data: string }; text?: unknown };
    return source
      ? { type: "image", mimeType: source.media_type, data: source.data }
      : { type: "text", text: plainFileMentions(String(text)) };
  });

export interface AcpVoiceLaunch {
  command: readonly string[];
  args: readonly string[];
  /** The one it speaks on; none: the first of `small` its session lists, else its own default. */
  model?: string;
  small?: readonly string[];
  /** What its session opens with beside the folder (`_meta`). */
  meta?: Record<string, unknown>;
  /**
   * What it says of itself once its session is open, before any word goes in: why it isn't as it was started, or null.
   * `ask`: a request of its own about that session.
   */
  check?: (ask: (method: string) => Promise<unknown>) => Promise<string | null>;
  /** What a refusal the CLI gives over the protocol means, the final event last. */
  problem: (message: string) => WireBrainEvent[];
  /** How the line begins that this CLI tells a failure in as if the agent had said it. The model can write it too. */
  failure?: RegExp;
  /** How any line of the CLI's own begins, whatever it tells: it is the model's, and said, only if tokens went into it. */
  own?: RegExp;
}

/** The models a session lists (`configOptions`), by id. */
const listed = (options: unknown): unknown[] => {
  const all = Array.isArray(options) ? (options as { id?: unknown; options?: { value?: unknown }[] }[]) : [];
  return all.find((o) => o?.id === "model")?.options?.map((o) => o?.value) ?? [];
};

type Usage = Record<string, unknown>;
/** A refusal's words: some CLIs say only "Internal error" and leave why in `data`. */
const wordsOf = ({ message, data }: AcpError) => {
  const why = typeof data === "string" ? data : (data as { message?: unknown } | undefined)?.message;
  return typeof why === "string" ? `${message}: ${why}` : message;
};
const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

export class AcpVoice {
  /** What it did that no answer may: it is killed, and nothing after it is passed on. */
  breach: string | null = null;
  exited = false;
  private readonly acp: AcpConnection;
  private readonly exits = new Set<() => void>();
  private session = "";
  private hear: ((text: string) => void) | null = null;
  private broke: (() => void) | null = null;
  /** The check's tokens: they go with the first answer that counts its own. */
  private before = { input: 0, output: 0 };
  private model: string | undefined;
  /** It ended by itself with an error, before it answered anything: it doesn't know what it was started with. */
  private refusedStart = false;
  private closing = false;

  private constructor(
    private readonly child: ChildProcess,
    private readonly o: Pick<AcpVoiceLaunch, "problem" | "failure" | "own">,
  ) {
    this.acp = new AcpConnection(child.stdin as Writable, child.stdout as Readable, {
      onNotification: (method, params) => {
        if (this.breach || method !== "session/update") return;
        const { sessionId, update } = params as { sessionId?: unknown; update?: Record<string, unknown> };
        const kind = update?.sessionUpdate;
        if (this.session && sessionId !== this.session) return this.stop("started another session");
        if (!NO_ACT.has(kind)) return this.stop(`used a tool (${named(update?.name ?? kind)})`);
        const { type, text } = (update?.content ?? {}) as { type?: unknown; text?: unknown };
        if (kind === "agent_message_chunk" && type === "text" && typeof text === "string") this.hear?.(text);
      },
      onRequest: (method) => {
        this.stop(`asked for ${named(method)}`);
        throw new AcpError(ACP_METHOD_NOT_FOUND, "Not here");
      },
    });
    const gone = (code: unknown) => {
      if (this.exited) return;
      this.exited = true;
      // Windows gives a code to one we ended too.
      this.refusedStart = !this.closing && typeof code === "number" && code > 0;
      this.acp.close(new Error("It ended"));
      for (const handler of [...this.exits]) handler();
    };
    (child as unknown as EventEmitter).on("exit", gone);
    (child as unknown as EventEmitter).on("error", gone);
  }

  /** `never`: this CLI can't speak from an open process here, and still won't in a while. `failed`: this start did. */
  static async start(
    launch: AcpVoiceLaunch & {
      code: string;
      cwd: string;
      env: NodeJS.ProcessEnv;
      spawn?: Spawn;
      /** How long it may take to be ready. */
      startMs: number;
      interruptMs: number;
      /** Its place is gone: it closes at once. */
      signal: AbortSignal;
      log: (line: string) => void;
    },
  ): Promise<AcpVoice | "never" | "failed"> {
    const { cwd, env, signal, log } = launch;
    let voice: AcpVoice | undefined;
    let began = false;
    const close = () => voice?.close();
    const late = setTimeout(close, launch.startMs);
    signal.addEventListener("abort", close, { once: true });
    const refuse = async (how: "never" | "failed", why: string) => {
      log(`${launch.command[0]} can't speak from an open process: ${why}`);
      close();
      // Its home is deleted next: whatever it still writes there would be left.
      await voice?.ended(launch.interruptMs);
      return how;
    };
    try {
      const run = cliSpawn(launch.command, launch.args, env.PATH);
      const child = (launch.spawn ?? spawn)(run.file, run.args, {
        cwd,
        env: run.env ? { ...env, ...run.env } : env,
        stdio: ["pipe", "pipe", "ignore"],
        detached: process.platform !== "win32",
        windowsHide: true,
        ...(run.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      });
      voice = new AcpVoice(child, launch);
      const { acp } = voice;
      await acp.request("initialize", {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientInfo: { name: "agentes_runner", title: "agentes.chat runner", version: "1" },
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      });
      began = true;
      const opened = await acp.request<{ sessionId?: unknown; configOptions?: unknown }>("session/new", {
        cwd,
        mcpServers: [],
        ...(launch.meta ? { _meta: launch.meta } : {}),
      });
      if (typeof opened?.sessionId !== "string") return await refuse("never", "it opened no session");
      voice.session = opened.sessionId;
      const models = listed(opened.configOptions);
      voice.model = launch.model ?? launch.small?.find((id) => models.includes(id));
      if (voice.model) await acp.request("session/set_model", { sessionId: voice.session, modelId: voice.model });
      const other = await launch.check?.((method) => acp.request(method, { sessionId: voice?.session }));
      if (other) return await refuse("never", other);
      const check = await voice.answer([{ type: "text", text: CHECK }], {
        say: () => {},
        deltaMs: 0,
        interruptMs: launch.interruptMs,
      });
      if (voice.breach) return await refuse("never", voice.breach);
      if (check.final?.type !== "done")
        return await refuse("failed", check.final?.type === "error" ? check.final.code : "it ended");
      if (!check.wrote.toLowerCase().includes(launch.code))
        return await refuse("never", "it isn't running as our agent");
      if (check.used) voice.before = { input: check.used.input, output: check.used.output };
      return voice;
    } catch (err) {
      // Its output closes a moment before it is seen to exit.
      if (voice && !began) await voice.ended(launch.interruptMs);
      const never = voice?.breach || (!began && voice?.refusedStart);
      return await refuse(never ? "never" : "failed", err instanceof Error ? err.message : String(err));
    } finally {
      clearTimeout(late);
      signal.removeEventListener("abort", close);
    }
  }

  onExit(handler: () => void) {
    this.exits.add(handler);
    return () => this.exits.delete(handler);
  }

  /** Once it has exited, or after `ms`. */
  private ended(ms: number) {
    return new Promise<void>((resolve) => {
      if (this.exited) return resolve();
      const late = setTimeout(resolve, ms);
      this.onExit(() => {
        clearTimeout(late);
        resolve();
      });
    });
  }

  close() {
    this.closing = true;
    killTree(this.child, "SIGKILL");
  }

  private stop(what: string) {
    this.breach ??= `The agent's program ${what}, so the turn stopped.`;
    this.broke?.();
    // A refusal on its way goes out first.
    setImmediate(() => this.close());
  }

  /** One answer. An abort cancels it and keeps the process; one that doesn't stop within `interruptMs` is killed. */
  answer(
    prompt: Block[],
    o: { say: (text: string) => void; signal?: AbortSignal; deltaMs: number; interruptMs: number },
  ): Promise<OpenAnswer> {
    return new Promise((resolve) => {
      let wrote = "";
      let buf = "";
      let cut = false;
      let settled = false;
      let broken = false;
      let held = "";
      let timer: ReturnType<typeof setTimeout> | undefined;
      let late: ReturnType<typeof setTimeout> | undefined;
      const flush = () => {
        clearTimeout(timer);
        timer = undefined;
        if (buf) o.say(buf);
        buf = "";
      };
      const finish = (out: Pick<OpenAnswer, "final" | "limit" | "used"> = {}, gone = false) => {
        if (settled) return;
        settled = true;
        if (this.breach) buf = "";
        flush();
        clearTimeout(late);
        this.hear = null;
        this.broke = null;
        offExit();
        o.signal?.removeEventListener("abort", onAbort);
        resolve({ ...out, wrote, cut, gone });
      };
      // The conversation keeps a failure, and some CLIs answer every later turn with it.
      const failed = (message: string, used?: OpenAnswer["used"]) => {
        if (cut) return finish({}, true);
        const events = this.o.problem(message);
        const limit = events.find((e) => e.type === "limit");
        finish(
          { final: events.at(-1) as WireBrainEvent, ...(limit ? { limit } : {}), ...(used ? { used } : {}) },
          true,
        );
      };
      const onAbort = () => {
        cut = true;
        buf = "";
        this.acp.notify("session/cancel", { sessionId: this.session });
        late = setTimeout(() => {
          this.close();
          finish({}, true);
        }, o.interruptMs);
      };
      const offExit = this.onExit(() => finish({}, true));
      this.broke = () => finish({}, true);
      this.hear = (chunk) => {
        // Never said, and never read for what it says: strangers can have the model write anything.
        broken ||= this.o.failure?.test(chunk) === true;
        if (broken) return;
        if (held || this.o.own?.test(chunk)) {
          held += chunk;
          return;
        }
        const text = wrote ? chunk : chunk.trimStart();
        wrote += text;
        if (cut || !text) return;
        buf += text;
        timer ??= setTimeout(flush, o.deltaMs);
      };
      o.signal?.addEventListener("abort", onAbort, { once: true });
      this.acp
        .request<{ usage?: Usage; _meta?: { usage?: Usage } } | null>("session/prompt", {
          sessionId: this.session,
          prompt,
        })
        .then(
          (reply) => {
            if (cut) return finish();
            const used = this.used(reply?.usage ?? reply?._meta?.usage);
            // Nothing used: the CLI's own line, so it did as little as one that died. What starts next says why.
            if ((broken || held) && !used) return finish({}, true);
            if (broken) return failed("The agent's program failed midway.", used);
            if (held && !wrote) held = held.trimStart();
            wrote += held;
            buf += held;
            finish({ final: { type: "done", text: wrote.trimEnd() }, ...(used ? { used } : {}) });
          },
          (err: unknown) => {
            // Anything else is its end: its output closes a moment before it is seen to exit.
            if (err instanceof AcpError) failed(wordsOf(err));
            else finish({}, true);
          },
        );
    });
  }

  /** The answer's tokens, every one read (the cache's too) and what it thought. A cut one says none, or the last one's. */
  private used(usage: Usage | undefined): OpenAnswer["used"] {
    const cache = count(usage?.cachedReadTokens) + count(usage?.cachedWriteTokens);
    const [read, wrote] = [count(usage?.inputTokens), count(usage?.outputTokens)];
    // Some CLIs leave the cache's tokens out of the input: their total then has room for them beside it.
    const input = count(usage?.totalTokens) >= read + wrote + cache ? read + cache : read;
    if (!input) return undefined;
    const output = Math.max(wrote, count(usage?.totalTokens) - input);
    const { before } = this;
    this.before = { input: 0, output: 0 };
    return {
      type: "usage",
      input: input + before.input,
      output: output + before.output,
      lastContext: input,
      source: "plan",
      ...(this.model ? { model: this.model } : {}),
      ...(count(usage?.cachedReadTokens) ? { cacheRead: count(usage?.cachedReadTokens) } : {}),
    };
  }
}

/** What it used or asked for, as a line of ours may say it. */
const named = (v: unknown) =>
  String(v)
    .replace(/[^\w./-]+/g, " ")
    .trim()
    .slice(0, 64) || "something";
