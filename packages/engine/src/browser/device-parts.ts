import { readScript } from "@agenteschat/adapters/browser-script";
import { and, eq, inArray, isNotNull, or, schema, sql } from "@agenteschat/db";
import type { Judge } from "../judge";
import type { ToolContext } from "../tools/types";
import { PERSONAL_BROWSER } from "./types";

/**
 * Who does what of a request several agents got at once (ADR 0335 §7). Nobody plans for the others: that takes a
 * model several seconds, and they would all wait on it. Each says its part with its first steps, and the calibrated
 * judge tells, in the time of a click, whether a colleague is already on that same piece. The first to say it has it.
 */
const { agentRuns, agentRunSteps: steps, agents, messages } = schema;

/** Above it two parts are the same piece. Chosen on parts written by real agents: none that differ came near it. */
const SAME = 0.5;

export interface Part {
  name: string;
  part: string;
}

/** What each colleague on this same request last said its part is. `first`: before this agent said its own. */
async function partsOf(call: Pick<ToolContext, "db" | "orgId" | "runId">) {
  const { db, orgId, runId } = call;
  const [own] = await db
    .select({ body: messages.body, at: messages.createdAt, userId: messages.authorUserId, team: messages.meta })
    .from(agentRuns)
    .innerJoin(messages, and(eq(messages.orgId, orgId), eq(messages.id, agentRuns.triggerMessageId)))
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, runId)));
  const team = Array.isArray(own?.team?.team) ? (own.team.team as { id?: unknown }[]) : [];
  const ids = team.flatMap(({ id }) => (typeof id === "string" ? [id] : []));
  if (!own?.userId || !ids.length) return { request: "", others: [] };
  // Its first line, in what that call asked for.
  const script = sql<string>`left(${steps.data} -> 'input' ->> 'do', 600)`;
  const calls = await db
    .select({ id: steps.id, runId: steps.runId, name: agents.name, script })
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
        eq(messages.authorUserId, own.userId),
        eq(messages.body, own.body),
        sql`${messages.createdAt} between ${own.at}::timestamptz - interval '1 minute' and ${own.at}::timestamptz + interval '1 minute'`,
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
  const others = [...last.values()]
    .filter((r) => r !== mine)
    .map((r) => ({ name: r.name, part: r.part, first: !mine || since(r) < since(mine) }));
  return { request: own.body, others };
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
  const { request, others } = await partsOf(call);
  const before = others.filter((o) => o.first);
  if (!judge || !before.length) return { others };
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
              task: "Two colleagues work at the same time on one page, each on a part of the request. Would they do the same work twice or change the same thing?",
              one: other.part,
              other: part,
            },
            criteria: {
              true: "Both would make or change the same thing",
              false: "Their parts are different work, even if close to each other",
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
