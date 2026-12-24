import { readScript } from "@agenteschat/adapters/browser-script";
import { ACTS_P, PAGE_CRITERIA } from "../auto-model";
import type { Judge, JudgeAnswer, JudgeQuestion } from "../judge";
import { rowsAsked } from "./device-rows";
import { calledAs, type PageLine, pageLine, pageLines, placesIn, wordsOf } from "./page-lines";

/**
 * What a request itself says of the page it was sent from beside, done as its run opens (ADR 0335 §7): a setting it
 * names, as the key of "a jingle in C major", a number that is a field's own, and the folded part its piece is made in.
 * The calibrated judge tells them in about a tenth of a second, while the message is stored. The person sees the first
 * of what they asked for before a model could have read the page, and what the agent then reads is the page as it is to
 * be worked on: a key changes the names of a melody's rows. Only what the request leaves no doubt of.
 */
export interface Opening {
  /** The request asks for things to be done on the page. */
  acts: boolean;
  /** `set Key = C`, one a setting. */
  lines: string[];
  /** `click Notes @ Bass`: the folded part that an agent alone with the request opens. */
  open?: string;
  /** `set Snare, step {29-32} = on`: what it spells out of the rows in sight, for an agent alone with it. */
  sets?: string[];
}

const MOST = { request: 4_000, fields: 16, numbers: 12, parts: 40, lines: 8 };
/**
 * The person's message waits for this. The judge takes a tenth of a second, and on a busy server its answer has been
 * half a second late: an agent that starts without it spends four on what was already told.
 */
export const ASK_MS = 1_000;
const FOLDED = " collapsed";
/**
 * How sure a folded part has to be, and how much surer than anything else, unless the words it is asked for with say
 * the whole of its name: "the bass notes". `there`: how likely the piece also begins beside its button, asked apart.
 * Every part opened for nothing was under it, as a page's "Pads" for a harmony whose notes are in sight.
 */
const OPENS = { sure: 0.45, times: 2, there: 0.35 };

const TASK = "The person sent this request from beside a page, for it to be done there.";
/** `sure`: a number that is another thing's, or one to be added to what is there, was never above it. */
const ASKS = {
  setting: {
    sure: 0.9,
    task: `${TASK} Which of these do their own words ask this setting of the page to be? Go by what the request says, and not by what would suit it.`,
    none: "None: the request doesn't say, or it is about something else than this setting",
  },
  field: {
    sure: 0.96,
    task: `${TASK} Which of the numbers in it is what this field of the page is to hold, as it stands? Go by what the request says of this very field.`,
    none: "None: the request says no value for this field, or one that has to be worked out first",
  },
};
interface Field {
  as: keyof typeof ASKS;
  line: PageLine;
  now: string;
  /** What it may be given: as the judge reads it, and as it is written there. */
  values: { says: string; text: string }[];
}

const choice = (instructions: JudgeQuestion["instructions"], all: string[], none: string): JudgeQuestion => ({
  type: "choice",
  instructions,
  criteria: { ...Object.fromEntries(all.map((one, i) => [`o${i}`, one])), none },
});
/** The one it chose, by its place in `all`. `times`: how much surer than the next. */
function chosen(answer: JudgeAnswer | undefined, sure: number, times = 1): number | undefined {
  const [first, next] = Object.entries(answer?.probabilities ?? {}).sort(([, a], [, b]) => b - a);
  if (!first || first[0] === "none" || first[1] < Math.max(sure, times * (next?.[1] ?? 0))) return;
  return Number(first[0].slice(1));
}

/** A field for numbers takes them with a point. One whose sign may stand for thousands is left to the agent. */
function writtenIn(kind: string, number: string) {
  if (!["number", "range", "slider"].includes(kind)) return number;
  return /^\d+([.,]\d{1,2})?$/.test(number) ? number.replace(",", ".") : undefined;
}

function fieldsOf(page: string, request: string): Field[] {
  const numbers = [...request.matchAll(/\d+(?:[.,:]\d+)*/g)].slice(0, MOST.numbers).map(({ 0: number, index }) => {
    const around = request.slice(Math.max(0, index - 30), index + number.length + 30).replace(/\s+/g, " ");
    return { number, says: `${number}, as in “${around}”` };
  });
  const [settings, fields]: [Field[], Field[]] = [[], []];
  for (const line of pageLines(page).flatMap((text) => pageLine(text) ?? [])) {
    const { kind, holds } = line;
    const [, option = "", options] = /^ = "(.*)" \[(.*)\]$/.exec(holds) ?? [];
    if (kind === "select" && options) {
      const values = options.split(" | ").flatMap((text) => (text ? [{ says: text, text }] : []));
      settings.push({ as: "setting", line, now: option, values });
    }
    const [, now = ""] = /^ = "?([\d.,:%+ -]*)"?$/.exec(holds) ?? [];
    if (!["text", "number", "tel", "range", "slider"].includes(kind) || (holds && !now)) continue;
    const values = numbers.flatMap(({ number, says }) => {
      const text = writtenIn(kind, number);
      return text ? [{ says, text }] : [];
    });
    if (values.length) fields.push({ as: "field", line, now, values });
  }
  return [...settings.slice(0, MOST.fields), ...fields.slice(0, MOST.fields)];
}

/** A line of a script, when it reads back as that one step on that control. */
function sound(verb: "set" | "click", line: PageLine, text?: string): string | undefined {
  const said = `${verb} ${calledAs(line)}${text === undefined ? "" : ` = ${text}`}`;
  const { steps, bad } = readScript(said);
  const [step, another] = steps;
  const same = step?.action === verb && step.on === line.name && (step.in ?? "") === line.by && step.text === text;
  return same && !another && !bad && !/[{}]/.test(said) ? said : undefined;
}

/** The parts of a page that are folded, by the buttons that open them, and what it shows of its controls. */
export function foldedIn(lines: string[]) {
  const shut = lines.filter((line) => line.endsWith(FOLDED)).slice(0, MOST.parts);
  return { folded: shut.flatMap((line) => pageLine(line) ?? []), sight: lines.filter((line) => !shut.includes(line)) };
}
/**
 * Which one an agent has to open first. `mine`: its piece of a request that several got. Asked with what is in sight
 * in the state: without it a part is opened for what stands beside its button.
 */
export function whichToOpen(folded: PageLine[], mine?: { agent: string; piece: string }): JudgeQuestion {
  const page =
    "Parts of that page are folded, with these buttons to open them. `in_sight` is what the page shows of its controls now.";
  const task = mine
    ? `The request went to all of these agents at once, and each does their own piece of it on one page. ${page} Which folded part does this agent have to open before anything else, since what its piece is made with is in there and not in sight?`
    : `One agent does this whole request on a page. ${page} Which folded part does the agent have to open before anything else, since what the request is done with is in there and not in sight?`;
  const parts = folded.map(({ kind, name, by }) => `${kind} "${name}"${by ? ` by "${by}"` : ""}`);
  return choice(
    { task, ...mine },
    parts,
    "None: what it needs is in sight, or nothing says that it is in one of these",
  );
}
/**
 * `inSight`: the words place something in rows that the page shows, so only a part they name is opened as well.
 * `begins`: how likely the piece begins beside that button, by the judge's other answer.
 */
export function toOpen(
  folded: PageLine[],
  answer: JudgeAnswer | undefined,
  said: string,
  inSight: boolean,
  begins: (line: PageLine) => number = () => 1,
): string | undefined {
  const line = folded[chosen(answer, OPENS.sure) ?? -1];
  if (!line) return;
  const words = wordsOf(said);
  const named = wordsOf(calledAs(line)).every((word) => words.includes(word));
  const sure = !inSight && begins(line) >= OPENS.there && chosen(answer, OPENS.sure, OPENS.times) !== undefined;
  return named || sure ? sound("click", line) : undefined;
}

/** `alone`: no other agent got the same request. What each of several opens, and does in the rows, goes with its piece. */
export async function openingFor(
  judge: Judge | undefined,
  { orgId, request, page, alone }: { orgId: string; request: string; page: string; alone: boolean },
): Promise<Opening> {
  if (!judge || request.length > MOST.request) return { acts: false, lines: [] };
  const fields = fieldsOf(page, request);
  const { folded, sight } = foldedIn(placesIn(page));
  const ask = (state: Record<string, unknown>, questions: Record<string, JudgeQuestion>) =>
    judge
      .ask({ orgId, kind: "browser_opening", calibrated: true, timeoutMs: ASK_MS, state, questions })
      .catch(() => null);
  const questions = fields.map(({ as, line, now, values }, i) => {
    const { task, none } = ASKS[as];
    const says = values.map((value) => value.says);
    return [`f${i}`, choice({ task, [as]: calledAs(line), now: now || "empty" }, says, none)] as const;
  });
  const kind: JudgeQuestion = {
    type: "choice",
    instructions:
      "The person sent this from beside a page open in their browser, which they share with an agent that can use it. What does it ask for?",
    criteria: PAGE_CRITERIA,
  };
  const rows = alone ? rowsAsked(page, request) : undefined;
  const [said, inside, spelled] = await Promise.all([
    ask({ request }, { kind, ...Object.fromEntries(questions) }),
    alone && folded.length ? ask({ request, in_sight: sight }, { open: whichToOpen(folded) }) : null,
    rows && Object.keys(rows.questions).length ? ask({ request }, rows.questions) : null,
  ]);
  if ((said?.kind?.probabilities?.act ?? 0) < ACTS_P) return { acts: false, lines: [] };
  const lines = fields.flatMap(({ as, line, now, values }, i) => {
    const value = values[chosen(said?.[`f${i}`], ASKS[as].sure) ?? -1];
    return (value && value.text !== now && sound("set", line, value.text)) || [];
  });
  const sets = rows?.lines(spelled) ?? [];
  const open = toOpen(folded, inside?.open, request, sets.length > 0);
  return {
    acts: true,
    lines: lines.slice(0, MOST.lines),
    ...(open ? { open } : {}),
    ...(sets.length ? { sets } : {}),
  };
}
