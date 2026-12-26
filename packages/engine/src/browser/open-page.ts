import { schema, sql } from "@agenteschat/db";
import type { ToolGateway } from "../tools/gateway";
import type { ToolContext } from "../tools/types";
import { playLine } from "./device-band";
import { cleanPages } from "./page-ref";
import { PERSONAL_BROWSER } from "./types";

/** A page that answers later than this is left for the agent to read: the run never waits long for it. */
const OPEN_PAGE_MS = 2_500;
/** What each thing done on it first may take. */
const LINE_MS = 300;
const OPENING = "page-";
const openingOf = (runId: string) => `${OPENING}${runId}`;
/** Whether a run opened with this call: the server's, and not one the agent made. */
export const isOpening = (runId: string, toolUseId: string | null | undefined) =>
  !!toolUseId?.startsWith(openingOf(runId));
const { data, runId } = schema.agentRunSteps;
/** The same of a step of any run, in SQL. */
export const isOpeningSql = sql<boolean>`starts_with(coalesce(${data} ->> 'toolUseId', ''), concat(${OPENING}::text, ${runId}))`;

/**
 * The page a request was sent from beside, as it is now (ADR 0341 §7): the agent's first turn is then what to do on it
 * and not a call to read it. A call of the agent's own tool through the Tool Gateway, so every check, the run's steps
 * and the mark of outside content are those of any read. What the request itself says of the page is done first
 * (`meta.first`, by `openingFor`), unless the agent `asks` before whatever it does. Empty when there is no such page,
 * or it didn't answer.
 */
export async function openPageNow(
  tools: Pick<ToolGateway, "invoke">,
  ctx: ToolContext,
  meta: Record<string, unknown> | null | undefined,
  asks = false,
): Promise<string> {
  const [on, another] = cleanPages(meta?.pages);
  if (!on?.tab || another) return "";
  const { tab } = on;
  const first = !asks && Array.isArray(meta?.first) ? meta.first.filter((line) => typeof line === "string") : [];
  const late = AbortSignal.timeout(OPEN_PAGE_MS + first.length * LINE_MS);
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, late]) : late;
  const run = async (toolUseId: string, lines: string[]) => {
    // What changes the page ends with how it is then, and may be answered with its last clicks still being done.
    const input = { do: [`tab ${tab}`, ...(lines.length ? lines : ["read"])].join("\n") };
    const answer = await tools.invoke({ ...ctx, signal }, { toolUseId, name: PERSONAL_BROWSER, input });
    return answer.type === "result" && !answer.output.isError ? answer.output.content : "";
  };
  const opening = openingOf(ctx.runId);
  const done = first.length ? await run(opening, first) : "";
  const read = done || (await run(first.length ? `${opening}-read` : opening, []));
  if (!read) return "";
  const how = done
    ? "What the request itself spells out is done there for you, with what is said to be still being done: never do it again. This is how it is now"
    : "Read just now";
  const page = `# The page beside the request (tab ${tab})\n${how}: you have it, with its handles. Act on it straight away, never read it again first.\n${read}`;
  return [page, playLine(read, ctx.agentId, meta)].filter(Boolean).join("\n\n");
}
