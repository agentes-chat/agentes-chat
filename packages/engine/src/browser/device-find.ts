import type { BrowserAnswer, BrowserPlan, PlanStep } from "@agenteschat/adapters/browser-device";
import type { Judge } from "../judge";
import type { ScreenElement, ScreenObservation } from "../screen/observation";
import { resolveTarget, type TargetCache, type TargetUse } from "../screen/targets";

/**
 * A plan whose step names a control in words the page doesn't use ("Save" on a page that says "Salvar"), or that
 * several share: the calibrated judge picks the one it means among the page's own (ADR 0335 §7) and the plan goes on
 * from there, with no turn of the agent's model in between. The page's checks on what the control does stay.
 */
const LINE = /^(e\d+) (\S+) ("(?:[^"\\]|\\.)*")(?: by ("(?:[^"\\]|\\.)*"))?/;
/** Kinds as the extension lists them, by the role an action needs. */
const ROLES: Record<string, string> = {
  text: "textbox",
  email: "textbox",
  tel: "textbox",
  url: "textbox",
  date: "textbox",
  time: "textbox",
  editor: "textbox",
  search: "searchbox",
  number: "spinbutton",
  select: "combobox",
};

export function listedControls(url: string, controls: string): ScreenObservation {
  const lines = controls.split("\n");
  const elements = lines.flatMap((line, index): ScreenElement[] => {
    const [, ref, kind, name, by] = LINE.exec(line) ?? [];
    if (!ref || !kind || !name) return [];
    try {
      const context = by ? [String(JSON.parse(by))] : [];
      // Without what a field holds: the judge needs only what it is.
      const own = `${kind} ${name}`;
      return [{ ref, role: ROLES[kind] ?? kind, name: String(JSON.parse(name)), line: own, context, index }];
    } catch {
      return [];
    }
  });
  return { url, lines: elements.map((e) => e.line), elements, at: Date.now() };
}

/** What it may be asked for: reading and moving to a control change nothing, and the page answers those itself. */
const USES: Record<string, TargetUse> = {
  click: "click",
  double_click: "click",
  press: "click",
  fill: "fill",
  select: "select",
};

const ASKS = 8;

interface Finder {
  judge: Judge;
  cache: TargetCache;
  orgId: string;
  agentId: string;
  runId: string;
}

/** Whether a plan has a step whose control could be found so. */
export const findable = ({ steps }: BrowserPlan) => steps.some(({ action, on }) => on && action in USES);

/** Sends a plan, and what is left of it again each time a control it names was found by meaning. */
export async function sendFinding(
  send: (plan: BrowserPlan) => Promise<BrowserAnswer>,
  plan: BrowserPlan,
  { judge, cache, ...who }: Finder,
): Promise<BrowserAnswer> {
  const said: string[] = [];
  let left: BrowserPlan = { ...plan, ask: true };
  /** Steps of `plan` that are over. */
  let before = 0;
  for (let asked = 0; ; asked++) {
    const answer = await send(left);
    const { miss, hold } = answer;
    const step = miss && left.steps[miss.step];
    if (!miss || !step) {
      const text = [...said, answer.text].filter(Boolean).join("\n");
      return { ...answer, text, ...(hold ? { hold: { ...hold, step: hold.step + before } } : {}) };
    }
    const use = USES[step.action];
    const target = typeof step.in === "string" ? `${step.on}, by “${step.in}”` : (step.on ?? "");
    const result =
      use && asked < ASKS
        ? await resolveTarget({
            ...who,
            judge,
            cache,
            target,
            use,
            observation: listedControls(miss.url, miss.controls),
            scope: `${who.orgId}:${who.agentId}:personal`,
          })
        : undefined;
    const found = result?.found ? result : undefined;
    const { on, in: _, ...rest } = step;
    const next: PlanStep = found ? { ...rest, action: step.action, ref: found.ref } : step;
    if (answer.text) said.push(answer.text);
    if (found?.element) said.push(`“${on}” is ${found.ref} ${found.element.line.slice(0, 160)}.`);
    before += miss.step;
    const { resume: _done, ...again } = left;
    // Nobody can tell: the page gets the time it has to show it, and its own words go back.
    left = {
      ...again,
      tab: miss.tab,
      steps: [next, ...left.steps.slice(miss.step + 1)],
      ask: next !== step,
    };
  }
}
