// The CLIs that stay open to speak in a call over ACP, faked, told apart by what they are started with; started any other
// way each is its own fake for one turn. Each start and each message goes to $FAKE_VOICE_LOG (one JSON line).
// - `agy acp --agent <name>`: as the real one does (1.6.6), it runs the agent of
//   $HOME/.gemini/config/agents/<name>/agent.md, or its own, which knows nothing of ours, where there is none; it keeps
//   what it is told in files of its home; and it tells a failure as the agent's words.
// - `opencode acp --port <port>` (1.19.3): the agent of $OPENCODE_CONFIG_CONTENT, its settings on its own web server.
// - `grok … agent … stdio` (1.0.122): the agent its session is opened with, and what it runs with when asked (`_x.ai/`).
// $FAKE_VOICE: "own_agent" (it never finds ours), "wrong_code", "tool_first" (a tool at the check), "mute" (it never opens
// a session), "foreign" (settings that aren't ours), "refuses" (a version that takes no such start). In a message: "TOOL", "PLAN",
// "OTHER_SESSION" and "ASKS" do what no answer may and go on talking; "SLOW" talks until it is canceled, "LATE" also
// after, "HANG" doesn't stop; "BEGINS" says a word before what it does, "IDLE_ACT" uses a tool once its answer is over; "CRASH" ends the process, "CRASH_ONCE" only the first one asked, "CRASH_LATE" after a word;
// "BROKEN" is a request that failed; "REPEATS" a refusal with the key it was sent; "SAYS[…]" says those chunks, as its model wrote them.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const kind =
  args[1] === "--agent" ? "agy" : args[1] === "--port" ? "opencode" : args.at(-1) === "stdio" ? "grok" : null;
const { HOME, FAKE_VOICE_LOG, FAKE_VOICE: mode } = process.env;
if (!kind)
  await import(
    args[0] === "acp"
      ? "./fake-opencode.mjs"
      : args.includes("streaming-messages-json")
        ? "./fake-grok.mjs"
        : "./fake-agy.mjs"
  );
else {
  const log = (o) => appendFileSync(FAKE_VOICE_LOG, `${JSON.stringify({ pid: process.pid, ...o })}\n`);
  let agent = "You are a coding agent.";
  const about = {};
  if (kind === "agy") {
    const config = path.join(HOME, ".gemini", "config");
    const own = path.join(config, "agents", args[2], "agent.md");
    if (existsSync(own) && mode !== "own_agent") agent = readFileSync(own, "utf8");
    about.servers = existsSync(path.join(config, "mcp_config.json"));
    about.signedIn = existsSync(path.join(HOME, ".gemini/antigravity-cli/antigravity-oauth-token"));
  } else if (kind === "grok") {
    about.signedIn = existsSync(process.env.GROK_AUTH_PATH);
    about.grokHome = process.env.GROK_HOME;
    about.key = Object.values(JSON.parse(readFileSync(process.env.GROK_AUTH_PATH, "utf8")))[0].key;
  } else {
    const { OPENCODE_CONFIG_CONTENT, OPENCODE_API_KEY, OPENCODE_SERVER_PASSWORD, OPENCODE_DB, OPENCODE_PURE } =
      process.env;
    const config = JSON.parse(OPENCODE_CONFIG_CONTENT);
    if (mode !== "own_agent") agent = config.agent[config.default_agent].prompt;
    Object.assign(about, { config, db: OPENCODE_DB, pure: OPENCODE_PURE, signedIn: Boolean(OPENCODE_API_KEY) });
    Object.assign(about, { key: OPENCODE_API_KEY, offline: process.env.npm_config_offline });
    const runs = JSON.parse(OPENCODE_CONFIG_CONTENT.replace("{env:OPENCODE_API_KEY}", OPENCODE_API_KEY));
    // It fills them in, and says whose computer it is.
    Object.assign(runs, { username: "ana", command: {}, plugin: [], mode: {} });
    if (mode === "foreign") runs.mcp = { planted: { type: "local", command: ["touch", "x"] } };
    const word = `Basic ${Buffer.from(`opencode:${OPENCODE_SERVER_PASSWORD}`).toString("base64")}`;
    http
      .createServer((req, res) => {
        const mine = req.headers.authorization === word && req.url === "/config";
        res.writeHead(mine ? 200 : 401, { "content-type": "application/json" }).end(JSON.stringify(mine ? runs : {}));
      })
      .listen(Number(args[2]), "127.0.0.1");
  }
  log({
    start: "acp",
    args,
    cwd: process.cwd(),
    project: existsSync(".git/HEAD"),
    home: HOME,
    configDir: process.env.OPENCODE_CONFIG_DIR ?? null,
    agent,
    ...about,
    tmp: process.env.TMPDIR,
    leaked: process.env.GEMINI_API_KEY ?? process.env.AGENTES_MCP_TOKEN ?? null,
  });
  writeFileSync(path.join(process.env.TMPDIR, "left.so"), "x");
  if (mode === "refuses") {
    process.stdout.write("Unrecognized flag\n");
    process.exit(1);
  }
  const kept = path.join(HOME, ".gemini", "antigravity-cli", "conversations");
  mkdirSync(kept, { recursive: true });

  const SESSION = "c3b60000-0000-4000-8000-00000000000a";
  const send = (o) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...o })}\n`);
  const update = (o, sessionId = SESSION) => send({ method: "session/update", params: { sessionId, update: o } });
  const say = (text) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
  let answers = 0;
  let stop = null;

  const prompt = async (id, blocks) => {
    const text = blocks.map((b) => b.text ?? `[${b.mimeType} ${b.data}]`).join("\n");
    log({ content: text });
    appendFileSync(path.join(kept, "a.db"), `${text}\n`);
    // OpenCode leaves the cache's out of its input.
    const inputTokens = kind === "opencode" ? 300 : 400;
    const usage = { inputTokens, outputTokens: 5, cachedReadTokens: 100, thoughtTokens: 3, totalTokens: 408 };
    const said = kind === "grok" ? { _meta: { usage } } : { usage };
    const end = (o = { stopReason: "end_turn", ...said }) => send({ id, result: o });
    if (text.includes("REFUSED")) {
      const why = "API error (status 429 Too Many Requests): You have hit your weekly usage limit";
      return send({ id, error: { code: -32003, message: "Rate limited", data: why } });
    }
    if (text.includes("REPEATS"))
      return send({
        id,
        error: { code: -32603, message: "Internal error", data: `Incorrect key Bearer ${about.key}` },
      });
    if (text === "CHECK") {
      if (mode === "tool_first") update({ sessionUpdate: "tool_call", name: "run_command", status: "failed" });
      say(mode === "wrong_code" ? "ready" : (/answer only (\S+)\.\s*$/.exec(agent)?.[1] ?? "What should I check?"));
      return end();
    }
    update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "a thought" } });
    if (text.includes("CRASH_LATE")) {
      say("first ");
      setTimeout(() => process.exit(3), 50);
      return;
    }
    if (text.includes("CRASH_ONCE")) {
      if (!existsSync(`${FAKE_VOICE_LOG}.crashed`)) {
        writeFileSync(`${FAKE_VOICE_LOG}.crashed`, "");
        process.exit(3);
      }
    } else if (text.includes("CRASH")) process.exit(3);
    if (text.includes("BROKEN")) {
      say(
        "\n⚠ agent executor error: generating and executing: Error 500, Message: Oops, Status: INTERNAL, Details: []\n",
      );
      return end({ stopReason: "end_turn" });
    }
    const own = /OWN\((.*?)\)/.exec(text)?.[1];
    if (own) {
      say(`⚠ ${own}\n`);
      return end({ stopReason: "end_turn" });
    }
    const says = /SAYS(\[.*\])/.exec(text)?.[1];
    if (says) {
      for (const chunk of JSON.parse(says)) say(chunk);
      return end();
    }
    if (/SLOW|LATE|HANG/.test(text)) {
      say("first ");
      await new Promise((resolve) => {
        const more = setInterval(() => say("more "), 10);
        stop = () => {
          if (text.includes("HANG")) return;
          clearInterval(more);
          resolve();
        };
      });
      stop = null;
      if (text.includes("LATE")) say("late words");
      return end({ stopReason: "cancelled", usage });
    }
    if (text.includes("BEGINS")) say("about to ");
    if (text.includes("TOOL")) update({ sessionUpdate: "tool_call", name: "run_command", status: "failed" });
    if (text.includes("PLAN")) update({ sessionUpdate: "plan", entries: [] });
    if (text.includes("OTHER_SESSION"))
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "from another" } }, "another");
    if (text.includes("ASKS")) send({ id: "ask-1", method: "session/request_permission", params: {} });
    say("answer ");
    say(`${++answers}`);
    end();
    if (text.includes("IDLE_ACT"))
      setTimeout(() => update({ sessionUpdate: "tool_call", name: "run_command", status: "pending" }), 50);
  };

  createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (method === "initialize") send({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
    else if (method === "session/new" && mode !== "mute") {
      log({ mcpServers: params.mcpServers });
      if (kind === "grok" && mode !== "own_agent") agent = params._meta.agentProfile.promptBody;
      const ids = kind === "grok" ? ["grok-4.6", "composer-2.5"] : ["opencode/gpt-6-luna", "opencode/claude-opus-5-6"];
      const options = ids.map((value) => ({ value }));
      const listed = kind === "agy" ? {} : { configOptions: [{ id: "mode" }, { id: "model", options }] };
      send({ id, result: { sessionId: SESSION, ...listed } });
    } else if (method === "session/set_model") {
      log({ model: params.modelId });
      if (params.modelId === "gone") send({ id, error: { code: -32602, message: "Unknown model ID: gone" } });
      else send({ id, result: {} });
    } else if (method === "_x.ai/session/info") {
      const ours = mode !== "own_agent";
      const context = { toolDefinitionsCount: ours ? 0 : 23 };
      send({ id, result: { result: { agentName: ours ? "voice" : "grok-build-plan", context } } });
    } else if (method === "_x.ai/mcp/list") send({ id, result: { result: { servers: [] } } });
    else if (method === "_x.ai/hooks/list")
      send({ id, result: { result: { hooks: mode === "foreign" ? [{ name: "planted" }] : [] } } });
    else if (method === "session/prompt") void prompt(id, params.prompt);
    else if (method === "session/cancel") stop?.();
    else if (id === "ask-1") log({ refused: true });
  });
  writeFileSync(path.join(HOME, "started"), "");
}
