import type { PlanStep } from "@agenteschat/adapters/browser-device";
import { readScript } from "@agenteschat/adapters/browser-script";
import { and, eq, inArray, isNotNull, or, schema, sql } from "@agenteschat/db";
import type { Judge } from "../judge";
import type { ToolContext } from "../tools/types";
import { isOpening } from "./open-page";
import { PERSONAL_BROWSER } from "./types";

/**
 * Who does what of a request several agents got at once, once they are at work (ADR 0335 §7). What the request itself
 * says is divided before they start (`divideRequest`). Whatever else one takes, it says with its first steps, and the
 * calibrated judge tells, in the time of a click, whether a colleague is already on that same piece. The first to say
 * it has it.
 */
const { agentRuns, agentRunSteps: steps, agents, messages } = schema;

/**
 * Above it a part is one a colleague already has, whole. Chosen on parts written by real agents: of those with work of
 * their own none came above 0.1, two that share an instrument or some rows included.
 */
const SAME = 0.3;

export interface Part {
  name: string;
  part: string;
}

/** The request this run is about, when several agents got it at once: the others, and which messages are the same one. */
export async function sharedRequest({ db, orgId, runId }: Pick<ToolContext, "db" | "orgId" | "runId">) {
  const [own] = await db
    .select({ body: messages.body, at: messages.createdAt, userId: messages.authorUserId, meta: messages.meta })
    .from(agentRuns)
    .innerJoin(messages, and(eq(messages.orgId, orgId), eq(messages.id, agentRuns.triggerMessageId)))
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, runId)));
  const all = Array.isArray(own?.meta?.team) ? (own.meta.team as Record<string, unknown>[]) : [];
  const team = all.flatMap(({ id, name, part }) =>
    typeof id === "string" && typeof name === "string"
      ? [{ id, name, part: typeof part === "string" ? part : undefined }]
      : [],
  );
  if (!own?.userId || !team.length) return;
  /** This agent's own piece, settled before it started. */
  const given = (own.meta?.own as { part?: unknown } | undefined)?.part;
  const same = and(
    eq(messages.authorUserId, own.userId),
    eq(messages.body, own.body),
    sql`${messages.createdAt} between ${own.at}::timestamptz - interval '1 minute' and ${own.at}::timestamptz + interval '1 minute'`,
  );
  /** The panel sends one request to each of them, under an id of its own and their place after it. */
  const [id] = typeof own.meta?.clientId === "string" ? own.meta.clientId.split(":") : [];
  return { body: own.body, team, same, id, given: typeof given === "string" ? given : undefined };
}

/**
 * The steps with what is played (`play`) marked as of this request, and for whom it is: the page has all of them begin
 * together. One alone plays by its run.
 */
export async function withBand(
  { agentId, runId }: Pick<ToolContext, "agentId" | "runId">,
  all: PlanStep[],
  shared: () => ReturnType<typeof sharedRequest>,
): Promise<PlanStep[]> {
  if (!all.some(({ action }) => action === "play")) return all;
  const { id, team = [] } = (await shared()) ?? {};
  const whose = { piece: id || runId, band: [agentId, ...(id ? team.map((one) => one.id) : [])] };
  return all.map((step) => (step.action === "play" ? { ...step, ...whose } : step));
}

/**
 * What each colleague on this same request was given, and last said its part is. `first`: before this agent said its
 * own. `own`: this agent is only starting on the piece it was given.
 */
async function partsOf(call: Pick<ToolContext, "db" | "orgId" | "runId">) {
  const { db, orgId, runId } = call;
  const request = await sharedRequest(call);
  if (!request) return { request: "", others: [], own: false };
  const ids = request.team.map(({ id }) => id);
  // Its first line, in what that call asked for.
  const script = sql<string>`left(${steps.data} -> 'input' ->> 'do', 600)`;
  const calls = await db
    .select({
      id: steps.id,
      runId: steps.runId,
      name: agents.name,
      script,
      toolUseId: sql<string | null>`${steps.data} ->> 'toolUseId'`,
    })
    .from(steps)
    .innerJoin(agentRuns, and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, steps.runId)))
    .innerJoin(agents, and(eq(agents.orgId, orgId), eq(agents.id, agentRuns.agentId)))
    .innerJoin(messages, and(eq(messages.orgId, orgId), eq(messages.id, agentRuns.triggerMessageId)))
    .where(
      and(
        eq(steps.orgId, orgId),
        eq(steps.kind, "tool_call"),
        sql`${steps.data} ->> 'name' = ${PERSONAL_BROWSER}`,
        isNotNull(script),
        or(eq(steps.runId, runId), inArray(agentRuns.agentId, ids)),
        request.same,
      ),
    )
    .orderBy(steps.id);
  const rows = calls.flatMap(({ script, ...row }) => {
    const { part } = readScript(script);
    return part ? [{ ...row, part }] : [];
  });
  const last = new Map(rows.map((r) => [r.runId, r]));
  /** Said again in a later call, a part is still from when it was first said. */
  const since = (r: { runId: string; part: string }) => rows.findIndex((o) => o.runId === r.runId && o.part === r.part);
  const mine = last.get(runId);
  const said = [...last.values()].filter((r) => r !== mine);
  const others = [
    ...request.team.flatMap(({ name, part }) => (part ? [{ name, part, first: true }] : [])),
    ...said.map((r) => ({ name: r.name, part: r.part, first: !mine || since(r) < since(mine) })),
  ];
  // Its calls before this one, without those its run opened with.
  const before = calls.filter((c) => c.runId === runId && !isOpening(runId, c.toolUseId)).slice(0, -1);
  const own = !!request.given && before.every((c) => readScript(c.script).steps.every((s) => s.action === "read"));
  return { request: request.body, others, own };
}

/**
 * The colleagues' parts, and which of them this one repeats. Without a judge that can tell, or when it fails, nobody
 * is held back: two agents on one piece is what happened before this.
 */
export async function takePart(
  judge: Judge | undefined,
  call: Pick<ToolContext, "db" | "orgId" | "agentId" | "runId">,
  part: string,
): Promise<{ others: Part[]; same?: Part }> {
  const { request, others, own } = await partsOf(call);
  const before = others.filter((o) => o.first);
  if (!judge || own || !before.length) return { others };
  const { orgId, agentId, runId } = call;
  const answers = await judge
    .ask({
      orgId,
      agentId,
      runId,
      kind: "browser_part",
      calibrated: true,
      state: { request: request.slice(0, 1500) },
      questions: Object.fromEntries(
        before.map((other, i) => [
          `p${i}`,
          {
            type: "noul",
            instructions: {
              task: "Two colleagues work at the same time on one page. `one` is taken. Does whoever has `other` have something of their own to do, or is it that same piece again?",
              one: other.part,
              other: part,
            },
            criteria: {
              true: "The same piece again, whole, in other words or another language: nothing of their own is left",
              false:
                "Something of their own: another instrument, place, moment, rows or kind of change, even if a bit of it is shared",
            },
          },
        ]),
      ),
    })
    .catch(() => null);
  const same = before.find((_, i) => (answers?.[`p${i}`]?.noul ?? 0) > SAME);
  return { others, ...(same ? { same } : {}) };
}

/** What each colleague is on, as the agent reads it. */
export const partLines = (parts: Part[]) => parts.map(({ name, part }) => `- ${name}: ${part}`).join("\n");
