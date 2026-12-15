import { type ApiClient, keys, meQuery, type OrgSettings, useApi } from "@agenteschat/client";
import { makesAgents } from "@agenteschat/client/lib/permissions";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

/**
 * Whether the workspace guides people who join to create their first agent (ADR 0264, addendum of 2026-12-14). Off
 * unless an admin turned it on; a server that doesn't say (an older one) always did.
 */
export const guidesFirstAgent = (settings: Pick<OrgSettings, "memberCreationSteps"> | null | undefined) =>
  settings?.memberCreationSteps !== false;

/**
 * Where someone lands once they joined a workspace (an invitation accepted, a request approved): their own onboarding
 * (`/welcome/$orgId`, ADR 0264, addendum of 2026-11-26) when the workspace guides them to a first agent
 * (`guidesFirstAgent`), they may create agents there and have none of their own yet, else the workspace. A read that
 * fails lands in the workspace: joining never waits on it.
 */
export async function joinedLanding(qc: QueryClient, api: ApiClient, orgId: string): Promise<"welcome" | "workspace"> {
  try {
    // `me` as the join left it (read again by the caller): the new membership with its permissions.
    const me = await qc.fetchQuery(meQuery(api));
    if (!me || !makesAgents(me.organizations.find((o) => o.id === orgId))) return "workspace";
    const settings = await qc.fetchQuery({
      queryKey: keys.settings(orgId),
      queryFn: () => api.orgs.settings(orgId),
      staleTime: 30_000,
    });
    if (!guidesFirstAgent(settings)) return "workspace";
    const agents = await qc.fetchQuery({
      queryKey: keys.agents(orgId),
      queryFn: () => api.agents.list(orgId),
      staleTime: 30_000,
    });
    return agents.some((a) => !isRightHand(a) && a.ownerUserId === me.user.id) ? "workspace" : "welcome";
  } catch {
    return "workspace";
  }
}

/** Opens a workspace the person just joined, where `joinedLanding` says. */
export function useOpenJoined() {
  const qc = useQueryClient();
  const api = useApi();
  const navigate = useNavigate();
  return async (orgId: string) => {
    const landing = await joinedLanding(qc, api, orgId);
    if (landing === "welcome") await navigate({ to: "/welcome/$orgId", params: { orgId } });
    else await navigate({ to: "/org/$orgId", params: { orgId } });
  };
}
