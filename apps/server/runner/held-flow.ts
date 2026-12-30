import { RunnerError } from "./errors";
import { parseIosFlow, screenshotName } from "./ios-flow";

/**
 * A Maestro flow where the computer keeps agents' commands to their folders (ADR 0030 level 2). Maestro runs outside
 * them, as the runner does (it reaches the phone through adb or Xcode), and a flow can make it read and write files:
 * `runFlow` and `runScript` name one, `addMedia` and `assertScreenshot` too, and every `${…}` is JavaScript, whose
 * `http.post` sends any file. So a flow is let through command by command, from a list of what names none, with its
 * variables put in here, and Maestro is given what was checked, written again: two YAML readers may not agree on the
 * agent's own text.
 */

/** What acts on the phone alone. */
const COMMANDS: ReadonlySet<string> = new Set([
  "assertDarkMode",
  "assertLightMode",
  "assertNotVisible",
  "assertVisible",
  "back",
  "clearKeychain",
  "clearState",
  "copyTextFrom",
  "doubleTapOn",
  "eraseText",
  "extendedWaitUntil",
  "hideKeyboard",
  "inputRandomCityName",
  "inputRandomColorName",
  "inputRandomCountryName",
  "inputRandomEmail",
  "inputRandomNumber",
  "inputRandomPersonName",
  "inputRandomText",
  "inputText",
  "killApp",
  "launchApp",
  "longPressOn",
  "openLink",
  "pasteText",
  "pressKey",
  "repeat",
  "retry",
  "runFlow",
  "scroll",
  "scrollUntilVisible",
  "setAirplaneMode",
  "setClipboard",
  "setDarkMode",
  "setLocation",
  "setOrientation",
  "setPermissions",
  "stopApp",
  "swipe",
  "takeScreenshot",
  "tapOn",
  "toggleAirplaneMode",
  "toggleDarkMode",
  "travel",
  "waitForAnimationToEnd",
]);

/** What a command with commands inside it may say besides them. */
const NESTED: Record<string, readonly string[]> = {
  repeat: ["commands", "times", "while", "label", "optional"],
  retry: ["commands", "maxRetries", "label", "optional"],
  runFlow: ["commands", "when", "label", "optional"],
};

const HEADER = ["appId", "name", "tags", "onFlowStart", "onFlowComplete"];

/** An alias repeats what it names: a short text could stand for more than fits in memory. */
const VALUES_MAX = 50_000;
const DEPTH_MAX = 40;

type Fields = Record<string, unknown>;
const isFields = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);

const refused = (what: string) =>
  new RunnerError(
    "bad_request",
    `${what} This computer keeps agents' commands to their folders, so a flow here names no file and runs no JavaScript: write its commands in the flow itself.`,
  );

/** `flow` as Maestro may run it here, its `${NAME}`s replaced from its own `env` and `vars`. */
export function heldFlow(flow: string, vars: Record<string, string>): string {
  const { header, env: own, commands } = parseIosFlow(flow);
  const env = new Map(Object.entries({ ...own, ...vars }));
  let values = 0;
  const filled = (value: unknown, depth = 0): unknown => {
    if (++values > VALUES_MAX || depth > DEPTH_MAX) throw new RunnerError("too_large", "The flow is too long");
    if (typeof value === "string") {
      const text = value.replace(/\$\{\s*([A-Za-z_]\w*)\s*\}/g, (all, name) => env.get(name) ?? all);
      const script = /\$\{[^}]*\}?/.exec(text)?.[0];
      if (script) throw refused(`${script} isn't one of the flow's variables.`);
      return text;
    }
    if (Array.isArray(value)) return value.map((v) => filled(v, depth + 1));
    if (!isFields(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [filled(k), filled(v, depth + 1)]));
  };
  const { env: _, ...rest } = header ?? {};
  for (const key of Object.keys(rest)) if (!HEADER.includes(key)) throw refused(`A flow can't set ${key} here.`);
  const head = filled(rest) as Fields;
  for (const hook of ["onFlowStart", "onFlowComplete"]) if (hook in head) head[hook] = checked(head[hook]);
  return `${json(head)}\n---\n${json(checked(filled(commands)))}\n`;
}

/** A list of commands, each on the list, with those inside them. */
function checked(commands: unknown): unknown[] {
  if (!Array.isArray(commands)) throw new RunnerError("bad_request", "A flow's commands are a list.");
  return commands.map((command) => {
    if (typeof command === "string") {
      if (!COMMANDS.has(command)) throw refused(`A flow can't use ${command} here.`);
      return command;
    }
    if (!isFields(command))
      throw new RunnerError("bad_request", "A flow's command is a name, or a name and its value.");
    return Object.fromEntries(
      Object.entries(command).map(([name, value]) => {
        if (!COMMANDS.has(name)) throw refused(`A flow can't use ${name} here.`);
        return [name, checkedValue(name, value)];
      }),
    );
  });
}

function checkedValue(name: string, value: unknown): unknown {
  const nested = NESTED[name];
  if (nested) {
    // `runFlow: other.yaml`, and `file:` beside anything else.
    if (!isFields(value)) throw refused(`${name} takes its commands here, not a file.`);
    const other = Object.keys(value).find((k) => !nested.includes(k));
    if (other) throw refused(`${name} can't use ${other} here.`);
    return { ...value, commands: checked(value.commands) };
  }
  // Maestro writes the picture where its name says, from the folder it runs in.
  if (name === "takeScreenshot") {
    return isFields(value) ? { ...value, path: screenshotName(value) } : { path: screenshotName(value) };
  }
  if (name === "openLink") {
    const link = String(isFields(value) ? value.link : value);
    // As a browser reads it, without the spaces and line breaks it skips. A simulator's reads this computer's files.
    // biome-ignore lint/suspicious/noControlCharactersInRegex: those a link may hide in its scheme
    if (/^file:/i.test(link.replace(/[\u0000-\u0020]/g, ""))) throw refused("A flow can't open a file: link here.");
  }
  return value;
}

/** JSON, which YAML reads as it is, but for the line ends and marks only YAML gives a meaning. */
const json = (value: unknown) =>
  JSON.stringify(value).replace(
    /[\u007f-\u009f\u2028\u2029\ufeff]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
