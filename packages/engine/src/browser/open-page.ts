import type { ToolGateway } from "../tools/gateway";
import type { ToolContext } from "../tools/types";
import { cleanPages } from "./page-ref";
import { PERSONAL_BROWSER } from "./types";

/** A page that answers later than this is left for the agent to read: the run never waits long for it. */
const OPEN_PAGE_MS = 2_500;

/**
 * The page a request was sent from beside, as it is now (ADR 0335 §7): the agent's first turn is then what to do on it
 * and not a call to read it. A call of the agent's own tool through the Tool Gateway, so every check, the run's steps
 * and the mark of outside content are those of any read. Empty when there is no such page, or it didn't answer.
 */
export async function openPageNow(
  tools: Pick<ToolGateway, "invoke">,
  ctx: ToolContext,
  meta: Record<string, unknown> | null | undefined,
): Promise<string> {
  const [page, another] = cleanPages(meta?.pages);
  if (!page?.tab || another) return "";
  const late = AbortSignal.timeout(OPEN_PAGE_MS);
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, late]) : late;
  const call = { toolUseId: `page-${ctx.runId}`, name: PERSONAL_BROWSER, input: { action: "read", tab: page.tab } };
  const read = await tools.invoke({ ...ctx, signal }, call);
  if (read.type !== "result" || read.output.isError) return "";
  return `# The page beside the request (tab ${page.tab})\nRead just now with ${PERSONAL_BROWSER}: you have it, with its handles. Act on it straight away, never read it again first.\n${read.output.content}`;
}
