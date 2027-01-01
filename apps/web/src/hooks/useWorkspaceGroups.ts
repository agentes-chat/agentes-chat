import type { ApiClient } from "@agenteschat/client";
import { type QueryClient, useQuery } from "@tanstack/react-query";
import { useApi } from "@/api/context";
import { desktopListsWorkspaces, thisMac } from "@/lib/desktop";
import { type WorkspaceGroup, workspaceGroups } from "@/lib/workspaces";

const accountsQuery = (api: ApiClient) => ({
  queryKey: ["me", "device-accounts"],
  queryFn: () => api.account.deviceAccounts(),
  staleTime: 30_000,
});
const othersQuery = {
  queryKey: ["desktop", "workspaces"],
  queryFn: () => thisMac.workspaces(),
  staleTime: 15_000,
};
/** Whether this page's server is the one the app runs on this computer: named so, never by its address. */
const placeQuery = {
  queryKey: ["desktop", "thisMac"],
  queryFn: () => thisMac.status(),
  staleTime: 60_000,
};

/**
 * The workspace menu's "Your workspaces" in groups. In the desktop app (ADR 0154): this server's workspaces with their
 * unread counts, and every other server's the app reads, by server. Anywhere (ADR 0183): the workspaces of every
 * account signed in on this browser, by account, each with its unread count once the browser's accounts answered. One
 * account outside the app is one group: this server's workspaces.
 */
export function useWorkspaceGroups(input: {
  orgs: { id: string; name: string; logo?: string | null; accent?: string | null }[];
  currentOrgId: string;
}): WorkspaceGroup[] {
  const on = desktopListsWorkspaces();
  const api = useApi();
  const unread = useQuery({
    queryKey: ["me", "unread"],
    queryFn: () => api.account.unread(),
    enabled: on,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
  // Asked while a menu that lists them is open: the hook lives in those menus.
  const accounts = useQuery({ ...accountsQuery(api), refetchInterval: 60_000 });
  const others = useQuery({ ...othersQuery, enabled: on, refetchInterval: 60_000 });
  const place = useQuery({ ...placeQuery, enabled: on });
  return workspaceGroups({
    here: window.location.origin,
    thisComputer: place.data?.local === true,
    desktop: on,
    orgs: input.orgs,
    currentOrgId: input.currentOrgId,
    unread: unread.data?.organizations ?? null,
    accounts: accounts.data ?? [],
    others: others.data ?? [],
  });
}

/**
 * The same groups read once, for a shortcut that needs them with no menu open. What doesn't answer is left out, so the
 * workspaces known without it still take turns. Without the unread counts, which it doesn't show.
 */
export async function readWorkspaceGroups(
  queries: QueryClient,
  api: ApiClient,
  input: Parameters<typeof useWorkspaceGroups>[0],
): Promise<WorkspaceGroup[]> {
  const on = desktopListsWorkspaces();
  const [accounts, others, place] = await Promise.all([
    queries.fetchQuery(accountsQuery(api)).catch(() => []),
    on ? queries.fetchQuery(othersQuery).catch(() => []) : [],
    on ? queries.fetchQuery(placeQuery).catch(() => null) : null,
  ]);
  return workspaceGroups({
    here: window.location.origin,
    thisComputer: place?.local === true,
    desktop: on,
    orgs: input.orgs,
    currentOrgId: input.currentOrgId,
    unread: null,
    accounts,
    others,
  });
}
