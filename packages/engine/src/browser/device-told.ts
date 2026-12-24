import type { PlanStep } from "@agenteschat/adapters/browser-device";
import { readScript } from "@agenteschat/adapters/browser-script";
import { and, desc, eq, inArray, schema, sql } from "@agenteschat/db";
import type { ToolContext } from "../tools/types";
import { sharedRequest } from "./device-parts";
import { PERSONAL_BROWSER } from "./types";

/**
 * What agents of one request tell each other by name (ADR 0335 §7), as in `say Bia: the G4 at step 25 covers mine`. A
 * colleague hears it with the answer to its next call. One about to end has no next call: it hears it as it ends. And
 * whoever speaks to one that ended already is told so, since nobody else will do what it asks.
 */
const { agentRuns, agentRunSteps: steps, agents, messages } = schema;

type Run = Pick<ToolContext, "db" | "orgId" | "runId">;

const wordsIn = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
/** Whether words said are for whoever has this name: “Bia: …”, “Bia, …”, “Bia e Nina: …”. */
function isFor(name: string, said: string) {
  const [lead = ""] = /^[^:]{1,60}:/.exec(said) ?? /^[^,.!?]{1,40}[,.!?]/.exec(said) ?? [];
  const [first] = wordsIn(name);
  return !!first && wordsIn(lead).includes(first);
}
const saidIn = (all: PlanStep[]) =>
  all.flatMap(({ action, text }) => (action === "say" && typeof text === "string" ? [text] : []));

const ofBrowser = sql`${steps.data} ->> 'name' = ${PERSONAL_BROWSER}`;

/** What colleagues told this agent that no answer of its calls has, each once. "": nothing. */
export async function toldMeanwhile(run: Run): Promise<string> {
  const { db, orgId, runId } = run;
  const request = await sharedRequest(run);
  if (!request) return "";
  const own = and(eq(steps.orgId, orgId), eq(steps.runId, runId), ofBrowser);
  const [last] = await db
    .select({ id: steps.id, name: agents.name })
    .from(steps)
    .innerJoin(agentRuns, and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, steps.runId)))
    .innerJoin(agents, and(eq(agents.orgId, orgId), eq(agents.id, agentRuns.agentId)))
    .where(and(own, eq(steps.kind, "tool_call")))
    .orderBy(desc(steps.seq))
    .limit(1);
  // One that did nothing on the page has nothing there to put right.
  if (!last) return "";
  const script = sql<string>`${steps.data} -> 'input' ->> 'do'`;
  const theirs = await db
    .select({ name: agents.name, script })
    .from(steps)
    .innerJoin(agentRuns, and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, steps.runId)))
    .innerJoin(agents, and(eq(agents.orgId, orgId), eq(agents.id, agentRuns.agentId)))
    .innerJoin(messages, and(eq(messages.orgId, orgId), eq(messages.id, agentRuns.triggerMessageId)))
    .where(
      and(
        eq(steps.orgId, orgId),
        eq(steps.kind, "tool_call"),
        ofBrowser,
        sql`${script} like '%say %'`,
        inArray(
          agentRuns.agentId,
          request.team.map(({ id }) => id),
        ),
        request.same,
      ),
    )
    .orderBy(steps.id);
  const told = theirs.flatMap(({ name, script }) =>
    saidIn(readScript(script).steps).flatMap((words) => (isFor(last.name, words) ? [{ name, words }] : [])),
  );
  if (!told.length) return "";
  const heard = await db
    .select({ text: sql<string>`concat(${steps.data} ->> 'content', ${steps.data} ->> 'told')` })
    .from(steps)
    .where(own);
  const news = told.filter(({ words }) => !heard.some(({ text }) => text.includes(words)));
  if (!news.length) return "";
  const said = news.map(({ name, words }) => `- ${name}: “${words}”`).join("\n");
  // Kept on its last call, so it isn't told twice.
  await db
    .update(steps)
    .set({ data: sql`${steps.data} || jsonb_build_object('told', concat(${steps.data} ->> 'told', ${said}::text))` })
    .where(and(eq(steps.orgId, orgId), eq(steps.id, last.id)));
  return said;
}

/** The colleagues these steps tell something whose work on this request is over. */
export async function pastHearing(run: Run, all: PlanStep[]): Promise<string[]> {
  const { db, orgId } = run;
  const said = saidIn(all);
  const request = said.length ? await sharedRequest(run) : undefined;
  const told = request?.team.filter(({ name }) => said.some((words) => isFor(name, words))) ?? [];
  if (!request || !told.length) return [];
  const working = await db
    .select({ agentId: agentRuns.agentId })
    .from(agentRuns)
    .innerJoin(messages, and(eq(messages.orgId, orgId), eq(messages.id, agentRuns.triggerMessageId)))
    .where(
      and(
        eq(agentRuns.orgId, orgId),
        inArray(
          agentRuns.agentId,
          told.map(({ id }) => id),
        ),
        inArray(agentRuns.status, ["queued", "running", "waiting_approval", "waiting_input"]),
        request.same,
      ),
    );
  return told.filter(({ id }) => !working.some(({ agentId }) => agentId === id)).map(({ name }) => name);
}
