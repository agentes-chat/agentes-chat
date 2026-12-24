import { type PubSub, urlsIn } from "@agenteschat/adapters";
import { publishChannelEvent } from "./events";
import { replyThreadOf } from "./runs";
import { redactCredentials, short, siteOf } from "./tool-detail";
import type { ToolContext } from "./tools/types";

/**
 * What an agent looks at on the web while it works (ADR 0109, addendum of 2026-12-24), for the people watching: a
 * search by its words and the sites it found, a page by its site and path, never its query string (it can carry a
 * token). `agent.web` says a call's whole list each time, so a lost event is made right by the next one.
 */
export type WebLook = { state: "open" | "done" | "failed" } & ({ query: string; found?: string[] } | { site: string });

/** The sites a search names, at most. */
const FOUND_SITES = 10;

/** A page as people see it while the agent opens it; null for what is no web address. */
export function pageLook(url: unknown, state: WebLook["state"]): WebLook | null {
  const site = siteOf(url);
  return site ? { site, state } : null;
}

/** The hosts of a search's results, each once. */
export function searchLook(query: unknown, state: WebLook["state"], urls: readonly string[] = []): WebLook | null {
  const words = typeof query === "string" ? short(redactCredentials(query)) : undefined;
  if (!words) return null;
  const hosts = urls.flatMap((u) => siteOf(u)?.split("/")[0] ?? []);
  const found = [...new Set(hosts)].slice(0, FOUND_SITES);
  return { query: words, state, ...(found.length > 0 ? { found } : {}) };
}

/**
 * A computer brain's own look at the web (Claude Code's WebSearch, Codex's search and the pages it opens), which never
 * goes through our tools: null for any other call.
 */
export function ownLook(
  call: {
    name: string;
    input?: unknown;
    result?: { content?: unknown; isError?: boolean } | null;
  },
  ended: boolean,
): WebLook | null {
  const input = (call.input && typeof call.input === "object" ? call.input : {}) as Record<string, unknown>;
  const state = !ended ? "open" : call.result?.isError ? "failed" : "done";
  if (call.name === "WebFetch") return pageLook(input.url, state);
  if (call.name !== "WebSearch") return null;
  const answer = call.result?.content;
  return searchLook(input.query, state, ended && typeof answer === "string" ? urlsIn(answer) : []);
}

/** Tells the people of the conversation what one of our web tools looks at, as it changes. */
export function lookTeller(pubsub: PubSub | undefined, ctx: ToolContext) {
  const { toolUseId } = ctx;
  return (looks: readonly (WebLook | null)[]) => {
    const shown = looks.filter((l) => l !== null);
    if (!pubsub || !toolUseId || ctx.background || shown.length === 0) return;
    void publishChannelEvent(pubsub, {
      type: "agent.web",
      channelId: ctx.channelId,
      threadId: replyThreadOf(ctx),
      runId: ctx.runId,
      agentId: ctx.agentId,
      toolUseId,
      looks: shown,
    }).catch(() => {});
  };
}
