import { expect, test } from "bun:test";
import type { RunnerFrame } from "@agenteschat/adapters/machine-protocol";
import { ClaudeStreamParser } from "../../runner/brain";
import { CUT_WHILE_WRITTEN, McpBridge, writtenLines } from "../../runner/mcp";

const PROCESS = "0193aaaa-0000-7000-8000-000000000042";
const RUN = "0193aaaa-0000-7000-8000-000000000077";
const token = "local-token-0001";
const TOOL = "personal_browser";

/** A brain process whose model writes calls, and the server it is connected to. */
async function setup({ live = true, secret = "" } = {}) {
  const sent: RunnerFrame[] = [];
  const info = {
    token,
    missionId: "",
    running: true,
    runId: RUN,
    serverToken: `agr_${"t".repeat(24)}`,
    ...(secret ? { redact: (text: string) => text.replaceAll(secret, "[hidden]") } : {}),
  };
  const bridge = new McpBridge({ socketPath: "unused", task: (id) => (id === PROCESS ? info : null) });
  bridge.attach((f) => {
    if (f.type !== "mcp.list") return void sent.push(structuredClone(f));
    const tool = { name: TOOL, description: "", inputSchema: {}, ...(live ? { _meta: { "agentes/live": "do" } } : {}) };
    bridge.tools({ type: "mcp.tools", callId: f.callId, ok: true, tools: [tool] });
  });
  await bridge.handle({ taskId: PROCESS, token, tool: "", args: {}, kind: "list" });
  const parser = new ClaudeStreamParser();
  parser.onWriting = (call) => bridge.writing(PROCESS, call);
  const event = (event: object) => parser.push(JSON.stringify({ type: "stream_event", event }));
  /** The model writes this much of its call's input. */
  const write = (json: string) =>
    event({ type: "content_block_delta", delta: { type: "input_json_delta", partial_json: json } });
  const begin = (id: string) =>
    event({ type: "content_block_start", content_block: { type: "tool_use", id, name: `mcp__agentes__${TOOL}` } });
  /** Claude Code makes the call, once it has all of it. */
  const ask = (id: string, script: string) =>
    bridge.handle({ taskId: PROCESS, token, tool: TOOL, args: { do: script }, toolUseId: id });
  const answer = (n: number, text: string) => {
    const calls = sent.filter((f) => f.type === "mcp.call");
    bridge.result({ type: "mcp.result", callId: calls[n]?.callId ?? "", ok: true, text });
  };
  return { sent, event, write, begin, ask, answer };
}
const scripts = (sent: RunnerFrame[]) =>
  sent.map((f) => (f.type === "mcp.call" || f.type === "mcp.more" ? [f.type, f.args.do, f.open === true] : f.type));

test("a call goes to the server with its first line, the rest follows, and Claude Code's own ask gets its answer", async () => {
  const { sent, event, write, begin, ask, answer } = await setup();
  begin("t1");
  write('{"do": "# Dru');
  expect(sent).toEqual([]);
  write("ms\\nclick Kick, step 1");
  // The two characters of a line's end, apart.
  write("\\");
  write("nclick Kick, step 5");
  write("\\ncli");
  write('ck \\"Snare\\""}');
  event({ type: "content_block_stop" });
  const script = '# Drums\nclick Kick, step 1\nclick Kick, step 5\nclick "Snare"';
  expect(scripts(sent)).toEqual([
    ["mcp.call", "# Drums\n", true],
    ["mcp.more", "# Drums\nclick Kick, step 1\n", true],
    ["mcp.more", "# Drums\nclick Kick, step 1\nclick Kick, step 5\n", true],
    ["mcp.more", script, false],
  ]);
  const asked = ask("t1", script);
  answer(0, "Beat on");
  expect(await asked).toEqual({ ok: true, text: "Beat on" });
  expect(sent).toHaveLength(4);
});

test("a message cut midway ends its call at the lines it had, and the next one hears what they did instead of running", async () => {
  const { sent, event, write, begin, ask, answer } = await setup();
  begin("t1");
  write('{"do": "click Kick, step 1\\nclick Kick, st');
  // The connection to the model dropped, and Claude Code asks it again.
  event({ type: "message_start", message: { id: "m2" } });
  begin("t2");
  write('{"do": "click Kick, step 1\\n"}');
  event({ type: "content_block_stop" });
  expect(scripts(sent)).toEqual([
    ["mcp.call", "click Kick, step 1\n", true],
    ["mcp.more", "click Kick, step 1\n", false],
  ]);
  const asked = ask("t2", "click Kick, step 1\n");
  answer(0, "Clicked “Kick, step 1”.");
  expect(await asked).toEqual({ ok: false, error: `${CUT_WHILE_WRITTEN}\nClicked “Kick, step 1”.` });
  expect(sent).toHaveLength(2);
  // From there on, as usual.
  const third = ask("t3", "click Kick, step 5");
  answer(1, "Clicked “Kick, step 5”.");
  expect(await third).toEqual({ ok: true, text: "Clicked “Kick, step 5”." });
});

test("a server that doesn't say it can start early gets the call whole, once", async () => {
  const { sent, event, write, begin, ask, answer } = await setup({ live: false });
  begin("t1");
  write('{"do": "click Save\\nclick Send"}');
  event({ type: "content_block_stop" });
  expect(sent).toEqual([]);
  const asked = ask("t1", "click Save\nclick Send");
  answer(0, "Sent");
  expect(await asked).toEqual({ ok: true, text: "Sent" });
  expect(scripts(sent)).toEqual([["mcp.call", "click Save\nclick Send", false]]);
});

test("a second call of the tool in one message waits for the first", async () => {
  const { sent, event, write, begin, ask, answer } = await setup();
  begin("t1");
  write('{"do": "click One\\n"}');
  event({ type: "content_block_stop" });
  begin("t2");
  write('{"do": "click Two\\nclick Three"}');
  event({ type: "content_block_stop" });
  const first = ask("t1", "click One\n");
  answer(0, "One");
  await first;
  const second = ask("t2", "click Two\nclick Three");
  answer(1, "Two");
  expect(await second).toEqual({ ok: true, text: "Two" });
  expect(scripts(sent)).toEqual([
    ["mcp.call", "click One\n", true],
    ["mcp.more", "click One\n", false],
    ["mcp.call", "click Two\nclick Three", false],
  ]);
});

test("a secret of several lines never leaves in pieces: its text waits for its end, and is hidden", async () => {
  const { sent, event, write, begin } = await setup({ secret: "line one\nline two" });
  begin("t1");
  write('{"do": "click Notes\\nset Key = \\"\\"\\"\\nline one\\nline tw');
  write('o\\n\\"\\"\\"\\nclick Save"}');
  event({ type: "content_block_stop" });
  expect(scripts(sent)).toEqual([
    ["mcp.call", "click Notes\n", true],
    ["mcp.more", 'click Notes\nset Key = """\n[hidden]\n"""\n', true],
    ["mcp.more", 'click Notes\nset Key = """\n[hidden]\n"""\nclick Save', false],
  ]);
});

test("the whole lines of a text still being written, whatever character it stopped in", () => {
  const json = JSON.stringify({ why: "é\n", do: 'set Título = "Olá"\n# 🎄\nfim' });
  const whole = 'set Título = "Olá"\n# 🎄\n';
  for (let at = 0; at <= json.length; at++) expect(whole).toStartWith(writtenLines(json.slice(0, at), "do"));
  expect(writtenLines(json, "do")).toBe(whole);
  expect(writtenLines('{"do": "a\\nb\\u00e', "do")).toBe("a\n");
  expect(writtenLines('{"do": 3', "do")).toBe("");
});
