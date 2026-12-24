import type { PlanStep } from "@agenteschat/adapters/browser-device";
import { and, desc, eq, inArray, schema, sql } from "@agenteschat/db";
import type { ToolContext } from "../tools/types";
import { sharedRequest } from "./device-parts";
import { isOpeningSql } from "./open-page";
import { PERSONAL_BROWSER } from "./types";

/**
 * `wait team` (ADR 0335 §7): an agent lets its colleagues on the same request finish their pieces before its next
 * line, so what it then does, or is shown, has all of them in it, and no turn of a model goes on it. The browser asks
 * here again and again once it gets to that line. Any number may wait for each other: each one's waits are counted,
 * and a colleague that came to as many of its own is there too.
 */
const { agentRuns, agentRunSteps: steps, messages } = schema;

/** One between two calls thinks for less than this. Longer, it has done its piece and is writing its answer. */
const THINKS_MS = 3_500;

type Run = Pick<ToolContext, "db" | "orgId" | "runId">;
type Shared = NonNullable<Awaited<ReturnType<typeof sharedRequest>>>;
type Colleague = Shared["team"][number];

const ALL = /^(?:for\s+)?(?:the\s+|my\s+|your\s+)?(?:team|everyone|everybody|others|colleagues)$/i;
const called = (name: string) => (c: Colleague) =>
  [c.name, c.name.split(" ")[0]].some((own) => own?.toLowerCase() === name.trim().toLowerCase());

/** The colleagues a line waits for. None: it waits for words on the page. */
function waitedFor({ action, text }: PlanStep, team: Colleague[]): Colleague[] | undefined {
  if (action !== "wait" || typeof text !== "string" || !team.length) return;
  if (ALL.test(text.trim())) return team;
  const names = text.replace(/^for\s+/i, "").split(/\s*,\s*|\s+(?:and|e|y)\s+/);
  const found = names.flatMap((name) => team.find(called(name)) ?? []);
  return found.length === names.length ? found : undefined;
}

/** The steps with those that wait for colleagues marked (`PlanStep.team`). */
export async function withWaits(run: Run, all: PlanStep[]): Promise<PlanStep[]> {
  if (!all.some((step) => step.action === "wait")) return all;
  const request = await sharedRequest(run);
  return all.map((step) => (request && waitedFor(step, request.team) ? { ...step, team: true } : step));
}

/** How often each call of this run waited, the last one first. */
const waitsOf = ({ db, orgId, runId }: Run) =>
  db
    .select({ id: steps.id, waits: sql<number>`coalesce((${steps.data} ->> 'waits')::int, 0)` })
    .from(steps)
    .where(
      and(
        eq(steps.orgId, orgId),
        eq(steps.runId, runId),
        eq(steps.kind, "tool_call"),
        sql`${steps.data} ->> 'name' = ${PERSONAL_BROWSER}`,
      ),
    )
    .orderBy(desc(steps.seq));

/** Whether this run waited for its colleagues in the call it is in, and in one before it. */
export async function waited(run: Run) {
  const [now, ...before] = await waitsOf(run);
  return { now: !!now?.waits, before: before.some(({ waits }) => waits > 0) };
}

/** Those of them still at their piece, for one that waits for the `nth` time. */
async function atWork({ db, orgId }: Run, { same }: Shared, who: Colleague[], nth: number) {
  // What its run opened with is no piece of its own: it may be about to begin.
  const call = sql`${steps.kind} = 'tool_call' and ${steps.data} ->> 'name' = ${PERSONAL_BROWSER} and not ${isOpeningSql}`;
  const answer = sql`${steps.kind} = 'tool_result'`;
  const runs = await db
    .select({
      agentId: agentRuns.agentId,
      waits: sql<number>`coalesce(max((${steps.data} ->> 'waits')::int) filter (where ${call}), 0)`,
      /** It has called the browser, got its answer, and has been silent since. */
      silent: sql<boolean>`coalesce(max(${steps.seq}) filter (where ${answer}) > max(${steps.seq}) filter (where ${call})
        and max(${steps.createdAt}) filter (where ${answer}) < now() - ${THINKS_MS} * interval '1 millisecond', false)`,
    })
    .from(agentRuns)
    .innerJoin(messages, and(eq(messages.orgId, orgId), eq(messages.id, agentRuns.triggerMessageId)))
    .leftJoin(
      steps,
      and(eq(steps.orgId, orgId), eq(steps.runId, agentRuns.id), inArray(steps.kind, ["tool_call", "tool_result"])),
    )
    .where(
      and(
        eq(agentRuns.orgId, orgId),
        inArray(
          agentRuns.agentId,
          who.map(({ id }) => id),
        ),
        // One that waits for a person goes on nobody knows when.
        inArray(agentRuns.status, ["queued", "running"]),
        same,
      ),
    )
    .groupBy(agentRuns.id);
  const busy = new Set(runs.flatMap((r) => (r.waits >= nth || r.silent ? [] : [r.agentId])));
  return who.filter(({ id }) => busy.has(id));
}

/**
 * One look at the colleagues that the step at this place of a call waits for: how it stands, in words, and if it is
 * over. `nth`: the how manieth wait of its run it is.
 */
export async function lookForColleagues(
  run: Run,
  all: PlanStep[],
  at: number,
): Promise<{ said: string; over: boolean; nth?: number }> {
  const { db, orgId } = run;
  const request = await sharedRequest(run);
  const step = all[at];
  const who = request && step && waitedFor(step, request.team);
  if (!who) return { said: "Nobody else is on this request.", over: true };
  const [now, ...before] = await waitsOf(run);
  const inThisCall = all.slice(0, at + 1).filter(({ team }) => team).length;
  const nth = Math.max(0, ...before.map(({ waits }) => waits)) + inThisCall;
  if (now && now.waits < nth)
    await db
      .update(steps)
      .set({ data: sql`jsonb_set(${steps.data}, '{waits}', ${`${nth}`}::jsonb)` })
      .where(and(eq(steps.orgId, orgId), eq(steps.id, now.id)));
  const left = await atWork(run, request, who, nth);
  const names = (left.length ? left : who).map(({ name }) => name).join(", ");
  if (left.length) return { said: `Still at their pieces: ${names}.`, over: false, nth };
  const said = who.length === request.team.length ? "Everyone's piece is in." : `In by now: ${names}.`;
  return { said, over: true, nth };
}
