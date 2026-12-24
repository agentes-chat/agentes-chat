import { schema, sql } from "@agenteschat/db";
import type { ToolGateway } from "../tools/gateway";
import type { ToolContext } from "../tools/types";
import { untrustedBlock } from "../untrusted";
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
 * The page a request was sent from beside (ADR 0335 §7): the agent's first turn is then what to do on it and not a call
 * to read it. Calls of the agent's own tool through the Tool Gateway, so every check, the run's steps and the mark of
 * outside content are those of any. What the request itself says of the page is done first (`meta.first`, by
 * `openingFor`), unless the agent `asks` before whatever it does.
 *
 * Settings alone are done while the agent already thinks over the page as the person sent it: its own first steps wait
 * for them in the browser. A folded part has to be open before what is in it can be read, so whoever opens one waits.
 * Empty when there is no such page, or it didn't answer.
 */
export async function openPageNow(
  tools: Pick<ToolGateway, "invoke">,
  ctx: ToolContext,
  meta: Record<string, unknown> | null | undefined,
  asks = false,
): Promise<string> {
  const [page, another] = cleanPages(meta?.pages);
  if (!page?.tab || another) return "";
  const { tab } = page;
  const first: string[] =
    !asks && Array.isArray(meta?.first) ? meta.first.filter((line) => typeof line === "string") : [];
  const run = async (toolUseId: string, lines: string[], signal = ctx.signal) => {
    const input = { do: [`tab ${tab}`, ...lines].join("\n") };
    const answer = await tools.invoke({ ...ctx, signal }, { toolUseId, name: PERSONAL_BROWSER, input });
    return answer.type === "result" && !answer.output.isError ? answer.output.content : "";
  };
  const late = AbortSignal.timeout(OPEN_PAGE_MS + first.length * LINE_MS);
  const soon = ctx.signal ? AbortSignal.any([ctx.signal, late]) : late;
  const opening = openingOf(ctx.runId);
  const meanwhile = first.length > 0 && first.every((line) => line.startsWith("set "));
  if (meanwhile) void run(opening, first).catch(() => {});
  const done = first.length && !meanwhile ? await run(opening, [...first, "read"], soon) : "";
  const read = done || (await run(first.length ? `${opening}-read` : opening, ["read"], soon));
  if (!read) return "";
  const how = done
    ? "What the request itself says of its settings is done there already, and this is how it is now"
    : meanwhile
      ? "Read as the person sent the request"
      : `Read just now with ${PERSONAL_BROWSER}`;
  const under = [
    "What the request itself says of its settings is being done there right now, ahead of your first line, so never write it yourself:",
    untrustedBlock("personal browser", first.join("\n")),
    "What comes and goes with that isn't in this reading. More rows, steps or other names are there for your first line all the same: name them as the page names others of their kind.",
  ];
  return [
    `# The page beside the request (tab ${tab})`,
    `${how}: you have it, with its handles. Act on it straight away, never read it again first.`,
    ...(meanwhile ? under : []),
    read,
  ].join("\n");
}
