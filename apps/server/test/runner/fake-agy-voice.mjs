// A fake `agy acp --agent <name>` that speaks in a call. As the real one does (1.6.6), it runs the agent of
// $HOME/.gemini/config/agents/<name>/agent.md, or its own, which knows nothing of ours, where there is none; it keeps
// what it is told in files of its home; and it tells a failure as the agent's words. Each start and each message goes to
// $FAKE_AGY_LOG (one JSON line). $FAKE_AGY_VOICE: "own_agent" (it never finds ours), "wrong_code", "tool_first" (a tool
// at the check), "mute" (it never opens a session). With `-p` it is `fake-agy.mjs`. In a message: "TOOL", "PLAN",
// "OTHER_SESSION" and "ASKS" do what no answer may and go on talking; "SLOW" talks until it is canceled, "LATE" also
// after, "HANG" doesn't stop; "CRASH" ends the process; "LIMIT" is the plan's refusal.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
if (args[0] !== "acp" || args[1] === "--login") await import("./fake-agy.mjs");
else {
  const { HOME, FAKE_AGY_LOG, FAKE_AGY_VOICE: mode } = process.env;
  const log = (o) => appendFileSync(FAKE_AGY_LOG, `${JSON.stringify({ pid: process.pid, ...o })}\n`);
  const config = path.join(HOME, ".gemini", "config");
  const own = path.join(config, "agents", args[args.indexOf("--agent") + 1], "agent.md");
  const agent = existsSync(own) && mode !== "own_agent" ? readFileSync(own, "utf8") : "You are a coding agent.";
  log({
    start: "acp",
    args,
    cwd: process.cwd(),
    home: HOME,
    agent,
    servers: existsSync(path.join(config, "mcp_config.json")),
    signedIn: existsSync(path.join(HOME, ".gemini/antigravity-cli/antigravity-oauth-token")),
    leaked: process.env.GEMINI_API_KEY ?? process.env.AGENTES_MCP_TOKEN ?? null,
  });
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
    const usage = { inputTokens: 400, outputTokens: 5, cachedReadTokens: 100, thoughtTokens: 3, totalTokens: 408 };
    const end = (o = { stopReason: "end_turn", usage }) => send({ id, result: o });
    if (text === "CHECK") {
      if (mode === "tool_first") update({ sessionUpdate: "tool_call", name: "run_command", status: "failed" });
      say(mode === "wrong_code" ? "ready" : (/answer only (\S+)\.\s*$/.exec(agent)?.[1] ?? "What should I check?"));
      return end();
    }
    update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "a thought" } });
    if (text.includes("CRASH")) process.exit(3);
    if (text.includes("LIMIT")) {
      say("\n⚠ agent executor error: generating and executing: Error 429, Message: Quota exceeded. Resets in 2h 5m.\n");
      return end({ stopReason: "end_turn" });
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
    if (text.includes("TOOL")) update({ sessionUpdate: "tool_call", name: "run_command", status: "failed" });
    if (text.includes("PLAN")) update({ sessionUpdate: "plan", entries: [] });
    if (text.includes("OTHER_SESSION"))
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "from another" } }, "another");
    if (text.includes("ASKS")) send({ id: "ask-1", method: "session/request_permission", params: {} });
    say("answer ");
    say(`${++answers}`);
    end();
  };

  createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (method === "initialize") send({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
    else if (method === "session/new" && mode !== "mute") {
      log({ mcpServers: params.mcpServers });
      send({ id, result: { sessionId: SESSION } });
    } else if (method === "session/set_model") {
      log({ model: params.modelId });
      if (params.modelId === "gone") send({ id, error: { code: -32602, message: "Unknown model ID: gone" } });
      else send({ id, result: {} });
    } else if (method === "session/prompt") void prompt(id, params.prompt);
    else if (method === "session/cancel") stop?.();
    else if (id === "ask-1") log({ refused: true });
  });
  writeFileSync(path.join(HOME, "started"), "");
}
