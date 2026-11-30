import { threadAnchor } from "@agenteschat/client/lib/threads";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { agentPanelSearch, threadInConversationSearch } from "@/lib/open-param";
import { prefetchThread, threadInConversation } from "@/lib/prefetch";
import { ThreadPage } from "@/pages/ThreadPage";

/**
 * A thread's link. A channel's or a DM's thread opens in its conversation, at its root, in the panel beside it (Back
 * goes to where the link was); a mission's, a task's and a file's keep this page (ADR 0029).
 * `?expanded=true` keeps this page when opened with the panel's full-screen button.
 * `?reply=true` focuses the composer; `?m=<message>` opens at that card
 * (Aprovações → "Esperando você em missões"); `?agent=` is the agent's page in its panel.
 */
export const Route = createFileRoute("/org/$orgId/threads/$threadId")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { reply?: boolean; m?: string; expanded?: true } & ReturnType<typeof agentPanelSearch> => ({
    ...agentPanelSearch(search),
    ...(search.reply === true || search.reply === "true" ? { reply: true } : {}),
    ...(typeof search.m === "string" && search.m ? { m: search.m } : {}),
    ...(search.expanded === true || search.expanded === "true" ? { expanded: true as const } : {}),
  }),
  loaderDeps: ({ search: { reply, m, expanded } }) => ({ reply, m, expanded }),
  loader: async ({ context: { queryClient, api }, params: { orgId, threadId }, deps }) => {
    if (deps.expanded) return prefetchThread(queryClient, api, orgId, threadId);
    const thread = await threadInConversation(queryClient, api, orgId, threadId);
    if (!thread) return;
    throw redirect({
      to: "/org/$orgId/c/$channelId",
      params: { orgId, channelId: thread.channelId },
      search: threadInConversationSearch(threadId, threadAnchor(thread), { focus: deps.m, reply: deps.reply }),
      replace: true,
    });
  },
  component: function Thread() {
    const { reply, m } = Route.useSearch();
    return <ThreadPage threadId={Route.useParams().threadId} reply={reply} focusMessageId={m} />;
  },
});
