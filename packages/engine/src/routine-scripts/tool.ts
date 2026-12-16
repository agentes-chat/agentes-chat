import { and, count, eq, schema, sql } from "@agenteschat/db";
import { routineBriefOfRun } from "../background";
import { cutText } from "../format";
import type { Judge } from "../judge";
import type { RoutineBrief } from "../routine-brief";
import type { ToolGateway } from "../tools/gateway";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "../tools/types";
import { handedOver, scriptableBrief, scriptableRoutine, scriptHost } from "./run";
import { checkScript, runScript, SCRIPT_LIMITS, ScriptError, type ScriptRun } from "./sandbox";
import {
  latestScript,
  liveScript,
  PROMOTE_AFTER,
  type RoutineScriptRow,
  SENT_BACK_HOLD,
  saveScript,
  sentBackLately,
} from "./store";

/**
 * `propose_routine_script` (ADR 0317 §3): a routine's agent writes the routine's work as a script from one of its own
 * firings. The script runs at once as a trial, its reads real and its message held back; one that works is saved in
 * shadow with the trial's state as its start. Three tries a run.
 */

const { routines, agentRunSteps } = schema;

export const PROPOSE_SCRIPT_TOOL = "propose_routine_script";
export const TRIES_PER_RUN = 3;

const IDENT = /^[A-Za-z_$][\w$]*$/;

/**
 * The reads a script's code names: `tools.name`, `tools["name"]`, and names taken out of `tools` (`const { a, b } =
 * tools`, `({ tools: { a } })`). A name only reached another way is missing from its tools: calling it fails with why.
 */
export function namedTools(code: string): string[] {
  const names = new Set<string>();
  for (const m of code.matchAll(/\btools\s*(?:\?\.|\.)\s*([A-Za-z_$][\w$]*)/g)) if (m[1]) names.add(m[1]);
  for (const m of code.matchAll(/\btools\s*\[\s*(["'`])([A-Za-z0-9_-]{1,64})\1\s*\]/g)) if (m[2]) names.add(m[2]);
  const taken = [
    ...code.matchAll(/\{([^{}]*)\}\s*=\s*(?:await\s+)?tools\b/g),
    ...code.matchAll(/\btools\s*:\s*\{([^{}]*)\}/g),
  ];
  for (const m of taken) {
    for (const part of (m[1] ?? "").split(",")) {
      const key =
        part
          .split(/[:=]/)[0]
          ?.trim()
          .replace(/^\.\.\./, "") ?? "";
      const quoted = /^(["'])([A-Za-z0-9_-]{1,64})\1$/.exec(key);
      if (quoted?.[2]) names.add(quoted[2]);
      else if (IDENT.test(key)) names.add(key);
    }
  }
  return [...names].sort();
}

interface ScriptRoutine {
  brief: RoutineBrief;
  routineId: string;
  /** Its live script, if any. */
  live: RoutineScriptRow | null;
}

/** The routine a run may write a script for: a scheduled routine's own firing (scheduled or run by hand). */
async function routineOfScript(ctx: ToolContext): Promise<ScriptRoutine | null> {
  if (!ctx.background || !ctx.runId || ctx.confidential) return null;
  const brief = await routineBriefOfRun(ctx.db, { orgId: ctx.orgId, triggerMessageId: ctx.triggerMessageId });
  if (!brief || !scriptableBrief(brief, ["schedule", "manual"])) return null;
  const [routine] = await ctx.db
    .select()
    .from(routines)
    .where(and(eq(routines.orgId, ctx.orgId), eq(routines.id, brief.routineId)));
  if (!routine || !scriptableRoutine(routine, ctx.agentId)) return null;
  return { brief, routineId: routine.id, live: await liveScript(ctx.db, ctx.orgId, routine.id) };
}

/**
 * Why this firing may not write the routine's script, or null when it may: it may when the routine has none, or when
 * its active script handed this very firing over or failed it. While one proves itself in shadow or is rechecked, the
 * agent's own firing is the measure, and a routine a person sent back stays the agent's for `SENT_BACK_HOLD`. Either
 * way the tool isn't even listed (and its long description costs nothing there).
 */
async function refusal(ctx: ToolContext, routine: ScriptRoutine): Promise<string | null> {
  if (!routine.live)
    return sentBackLately(await latestScript(ctx.db, ctx.orgId, routine.routineId), new Date())
      ? `A person sent this routine back to you less than ${SENT_BACK_HOLD / 86_400_000} days ago: it stays yours, so do this firing as always and write no script.`
      : null;
  if (routine.live.status === "active" && (await handedOver(ctx.db, ctx.orgId, ctx.runId)) !== null) return null;
  return "This routine's script is proving itself against your firings: do this one yourself, as always, and write no other now.";
}

/** Calls of this tool in this run so far, the current one included (the gateway records a call before it runs). */
async function triesIn(ctx: ToolContext) {
  const [row] = await ctx.db
    .select({ n: count() })
    .from(agentRunSteps)
    .where(
      and(
        eq(agentRunSteps.orgId, ctx.orgId),
        eq(agentRunSteps.runId, ctx.runId),
        eq(agentRunSteps.kind, "tool_call"),
        sql`${agentRunSteps.data}->>'name' = ${PROPOSE_SCRIPT_TOOL}`,
      ),
    );
  return Number(row?.n ?? 0);
}

/** What the trial's calls and logs were, for the agent. */
function trail(calls: string[], logs: string[]) {
  const counted = new Map<string, number>();
  for (const c of calls) counted.set(c, (counted.get(c) ?? 0) + 1);
  const callLine = counted.size
    ? `Calls: ${[...counted].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join(", ")}.`
    : "No calls.";
  return logs.length ? `${callLine}\nLogs:\n${logs.map((l) => `  ${l}`).join("\n")}` : callLine;
}

/** How the trial ended, in a line. */
function endingLine(ended: ScriptRun["ending"]) {
  if (ended.kind === "report") return `It would have posted:\n${cutText(ended.message, 2000)}`;
  if (ended.kind === "silent") return `It stayed silent${ended.note ? `: ${cutText(ended.note, 500)}` : "."}`;
  return `It handed the firing to you: ${ended.reason}`;
}

/** Its description, made when the source is (it reads the sandbox's limits, which load with it). */
const description =
  () => `Write this routine's work as a script that does its scheduled firings without you, when the work is mechanical: the same reads every time and a clear rule for what is news. Call it once this firing's work is done. The script is a JavaScript module whose default export does one firing:

export default async function ({ tools, state, report, silent, escalate, ai, now, dueAt, lastRunAt }) {
  const { issues } = (await tools.list_issues({ state: "open" })).json();
  const seen = new Set(state.seen ?? []);
  const fresh = issues.filter((i) => !seen.has(i.id));
  state.seen = issues.map((i) => i.id);
  if (fresh.length === 0) return silent(issues.length + " open, none new");
  return report("New issues:\\n" + fresh.map((i) => "- " + i.title).join("\\n"));
}

- tools.<name>(args): your reads only (never a write), by their listed names; each answers { text, data, json() } and throws when the tool fails.
- state: an object you change in place, kept between firings that end well. It starts as this trial leaves it.
- End with report(message) (posted as-is where the routine reports, as your hand_off would), silent(note) (nothing new: the note is the record) or escalate(reason, facts) (this firing needs you: you run with them).
- ai.choose(question, choices, facts): one fixed choice from a small judge, for what a rule can't decide.
- console.log lines come back here. No network, timers or imports; ${SCRIPT_LIMITS.cpuMs / 1000} s of CPU and ${SCRIPT_LIMITS.calls} calls a firing.
It runs once now as a trial, its reads real and its message held back. If it works it runs beside you on the next ${PROMOTE_AFTER} scheduled firings and takes over once it agreed with you each time; a disagreement or a failure sends the routine back to you. ${TRIES_PER_RUN} tries a run. summary: what it does, in a sentence for the people who read the routine, in their language.`;

export function createRoutineScriptToolSource(deps: {
  tools: () => ToolGateway | undefined;
  judge?: Judge;
}): ToolSource {
  const tool: ToolDefinition = {
    name: PROPOSE_SCRIPT_TOOL,
    description: description(),
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", minLength: 1, maxLength: SCRIPT_LIMITS.codeChars },
        summary: { type: "string", minLength: 1, maxLength: SCRIPT_LIMITS.summaryChars },
      },
      required: ["code", "summary"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: "Propose a script for this routine", detail: String(input.summary ?? "") }),
    async execute(input, ctx): Promise<ToolOutput> {
      const code = String(input.code ?? "");
      const summary = String(input.summary ?? "").trim();
      const routine = await routineOfScript(ctx);
      if (!routine)
        return {
          content:
            "Only a routine on a schedule, reporting in a conversation, gets a script, and only from its own run.",
          isError: true,
        };
      if (routine.live?.sourceRunId === ctx.runId)
        return { content: "This run already saved the routine's script: finish this firing now.", isError: true };
      const refused = await refusal(ctx, routine);
      if (refused) return { content: refused, isError: true };
      const tries = await triesIn(ctx);
      if (tries > TRIES_PER_RUN)
        return {
          content: `That was the last of this run's ${TRIES_PER_RUN} tries: finish now. A later firing may write one again.`,
          isError: true,
        };
      const left = TRIES_PER_RUN - tries;
      const again = left > 0 ? ` Fix it and call ${PROPOSE_SCRIPT_TOOL} again (${left} left in this run).` : "";
      if (!summary) return { content: "Say in `summary` what it does, for the people.", isError: true };
      try {
        await checkScript(code);
      } catch (error) {
        const why = error instanceof ScriptError ? error.message : String(error);
        return { content: `The script doesn't load: ${why}.${again}`, isError: true, data: { script: "invalid" } };
      }
      const gateway = deps.tools();
      if (!gateway) return { content: "Scripts can't run on this server right now.", isError: true };
      const names = namedTools(code);
      const { host, sealed, missing } = await scriptHost({ tools: gateway, judge: deps.judge }, ctx, names);
      if (missing.length > 0)
        return {
          content: `These aren't reads you may use here: ${missing.join(", ")}. A script only reads, with your tools by their listed names; anything else is yours (escalate).${again}`,
          isError: true,
          data: { script: "tools" },
        };
      let ran: ScriptRun;
      try {
        ran = await runScript(code, {
          state: {},
          times: { now: new Date().toISOString(), dueAt: routine.brief.dueAt, lastRunAt: null },
          host,
        });
      } catch (error) {
        if (sealed())
          return {
            content:
              "A result it read is confidential: a routine whose reads are confidential stays yours. Finish this firing as usual.",
            isError: true,
          };
        const e = error instanceof ScriptError ? error : new ScriptError("script.threw", String(error));
        return {
          content: `The trial failed (${e.code}): ${e.message}\n${trail(e.calls, e.logs)}${again}`,
          isError: true,
          data: { script: e.code },
        };
      }
      if (ctx.confidential)
        return { content: "A result it read is confidential: this routine stays yours.", isError: true };
      const saved = await saveScript(ctx.db, {
        orgId: ctx.orgId,
        routineId: routine.routineId,
        agentId: ctx.agentId,
        code,
        summary,
        tools: names,
        state: ran.state,
        sourceRunId: ctx.runId,
      });
      return {
        content: [
          `Trial: ${endingLine(ran.ending)}`,
          trail(ran.calls, ran.logs),
          `Saved. It runs beside you on the next ${PROMOTE_AFTER} scheduled firings with its message held back, and does them without you once it agreed with you each time. Nothing of it reaches you meanwhile: do those firings as always. Finish this one now.`,
        ].join("\n\n"),
        data: { routineScript: { id: saved.id, ending: ran.ending.kind, calls: ran.calls.length, ms: ran.ms } },
      };
    },
  };
  return {
    name: PROPOSE_SCRIPT_TOOL,
    tools: async (ctx) => {
      const routine = await routineOfScript(ctx).catch(() => null);
      return routine && (await refusal(ctx, routine).catch(() => "unknown")) === null ? [tool] : [];
    },
  };
}
