import type { PlanStep } from "@agenteschat/adapters/browser-device";
import { and, desc, eq, inArray, schema, sql } from "@agenteschat/db";
import type { ToolContext } from "../tools/types";
import { sharedRequest } from "./device-parts";
import { PERSONAL_BROWSER } from "./types";

/**
 * `wait team` (ADR 0335 §7): an agent lets its colleagues on the same request finish their pieces before its next
 * line, so what it then does, or is shown, has all of them in it, and no turn of a model goes on it. The browser asks
 * here once it gets to that line. Any number may wait for each other: each one's waits are counted, and a colleague
 * that came to as many of its own is there too.
 */
const { agentRuns, agentRunSteps: steps, messages } = schema;

/** Nobody is waited for longer than this. */
const MOST_MS = 12_000;
/** One between two calls thinks for less than this. Longer, it has done its piece and is writing its answer. */
const THINKS_MS = 3_500;
const LOOK_MS = 200;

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

/** Whether this run waited for its colleagues in a call before the one it is in. */
export const waitedBefore = async (run: Run) => (await waitsOf(run)).slice(1).some(({ waits }) => waits > 0);

/** Those of them still at their piece, for one that waits for the `nth` time. */
async function atWork({ db, orgId }: Run, { same }: Shared, who: Colleague[], nth: number) {
  const call = sql`${steps.kind} = 'tool_call' and ${steps.data} ->> 'name' = ${PERSONAL_BROWSER}`;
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

/** Waits for the colleagues the step at this place of a call's names, and says how that ended. */
export async function waitForColleagues(run: Run, all: PlanStep[], at: number, signal?: AbortSignal): Promise<string> {
  const { db, orgId } = run;
  const request = await sharedRequest(run);
  const step = all[at];
  const who = request && step && waitedFor(step, request.team);
  if (!who) return "Nobody else is on this request.";
  const [now, ...before] = await waitsOf(run);
  const inThisCall = all.slice(0, at + 1).filter(({ team }) => team).length;
  const nth = Math.max(0, ...before.map(({ waits }) => waits)) + inThisCall;
  if (now)
    await db
      .update(steps)
      .set({ data: sql`jsonb_set(${steps.data}, '{waits}', ${`${nth}`}::jsonb)` })
      .where(and(eq(steps.orgId, orgId), eq(steps.id, now.id)));
  const end = Date.now() + MOST_MS;
  let left = await atWork(run, request, who, nth);
  while (left.length && Date.now() < end && !signal?.aborted) {
    await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
    left = await atWork(run, request, who, nth);
  }
  const names = (left.length ? left : who).map(({ name }) => name).join(", ");
  if (left.length) return `Still at their pieces: ${names}.`;
  return who.length === request.team.length ? "Everyone's piece is in." : `In by now: ${names}.`;
}
