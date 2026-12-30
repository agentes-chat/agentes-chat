// biome-ignore-all lint/suspicious/noTemplateCurlyInString: Maestro's own `${NAME}`, as a flow holds it
import { expect, test } from "bun:test";
import { heldFlow } from "../../runner/held-flow";
import { errorCode } from "./helpers";

/** What Maestro is given for `commands` (YAML), its commands alone. */
const kept = (commands: string, vars: Record<string, string> = {}) =>
  JSON.parse(heldFlow(`appId: com.acme.app\n---\n${commands}`, vars).split("\n---\n")[1] as string);

test("a flow is written again as it was checked, its variables put in", () => {
  const flow = [
    "appId: com.acme.app",
    "name: Sign in",
    "env:",
    "  USER: sam",
    "  HOST: https://acme.test",
    "onFlowStart:",
    "  - clearState",
    "---",
    "- launchApp:",
    "    clearState: true",
    "- openLink: ${HOST}/start",
    "- inputText: ${ USER }",
    "- runFlow:",
    "    when:",
    "      visible: Allow",
    "    commands:",
    "      - tapOn: Allow",
    "- repeat:",
    "    times: 2",
    "    commands:",
    "      - scroll",
    "",
  ].join("\n");
  const given = heldFlow(flow, { USER: 'a "b"\u2028- runScript: x.js' });
  const [header, commands] = given.split("\n---\n") as [string, string];
  // One line each, whatever a value holds: a second YAML reader finds no command in it.
  expect(given.trim().split(/[\n\u2028]/)).toHaveLength(3);
  expect(JSON.parse(header)).toEqual({ appId: "com.acme.app", name: "Sign in", onFlowStart: ["clearState"] });
  expect(JSON.parse(commands)).toEqual([
    { launchApp: { clearState: true } },
    { openLink: "https://acme.test/start" },
    { inputText: 'a "b"\u2028- runScript: x.js' },
    { runFlow: { when: { visible: "Allow" }, commands: [{ tapOn: "Allow" }] } },
    { repeat: { times: 2, commands: ["scroll"] } },
  ]);
});

test("a screenshot's name is a plain one, wherever it is asked for", () => {
  expect(
    kept(
      "- takeScreenshot: ../../../outside/a\n- takeScreenshot:\n    path: /tmp/b.png\n    label: B\n- takeScreenshot: ''",
    ),
  ).toEqual([
    { takeScreenshot: { path: "outside-a" } },
    { takeScreenshot: { path: "tmp-b", label: "B" } },
    { takeScreenshot: { path: "screenshot" } },
  ]);
});

test("whatever names a file or runs JavaScript is refused, however deep it is", async () => {
  const refused = [
    "- runFlow: ../outside.yaml",
    "- runFlow:\n    file: other.yaml",
    "- runFlow:\n    file: other.yaml\n    commands:\n      - back",
    "- retry:\n    file: other.yaml",
    "- runScript: a.js",
    "- runScript:\n    file: /etc/passwd",
    "- evalScript: ${http.get('https://acme.test')}",
    "- assertTrue: ${1 + 1 == 2}",
    "- addMedia:\n    - /etc/passwd",
    "- assertScreenshot: /etc/passwd",
    "- startRecording: /tmp/x",
    "- extractTextWithAI: what is there",
    "- launchApp\n  addMedia: a.png",
    "- repeat:\n    times: 1\n    commands:\n      - runFlow:\n          commands:\n            - runScript: a.js",
    "- tapOn: ${http.post('https://acme.test', {multipartForm: {f: {filePath: '/etc/passwd'}}})}",
    "- tapOn:\n    text: ok\n    ${1+1}: x",
    "- inputText: \\${NAME",
    "- inputText: ${MISSING}",
    "- openLink: file:///etc/passwd",
    '- openLink:\n    link: " fi\\nLe:///etc/passwd"',
    "- 12",
  ];
  for (const flow of refused) expect([flow, await errorCode(() => kept(flow))]).toEqual([flow, "bad_request"]);
  // A variable's value is text: Maestro would run what it holds.
  expect(await errorCode(() => kept("- inputText: ${NAME}", { NAME: "${http.get('https://acme.test')}" }))).toBe(
    "bad_request",
  );
  for (const header of ["url: file:///etc/passwd", "onFlowStart:\n  - runScript: a.js", "jsEngine: rhino"]) {
    const flow = `appId: com.acme.app\n${header}\n---\n- launchApp\n`;
    expect([header, await errorCode(() => heldFlow(flow, {}))]).toEqual([header, "bad_request"]);
  }
});

test("a short flow that stands for an endless one is refused", async () => {
  const levels = Array.from({ length: 18 }, (_, i) => `x${i + 1}: &x${i + 1} [*x${i}, *x${i}]`);
  const flow = `appId: a\nname: &x0 [a]\ntags:\n  ${levels.join("\n  ")}\n---\n- launchApp\n`;
  expect(await errorCode(() => heldFlow(flow, {}))).toBe("too_large");
});
