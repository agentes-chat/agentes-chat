import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "./context";
import { keys } from "./keys";
import type { EmailDomain } from "./types";

/** How often a domain that waits for its records, or whose agents are moving, is read again while someone looks. */
const WATCHED_MS = 5000;

/** The workspace's own domain for its agents' email (ADR 0333); null without one. `watch`: its screen is open. */
export function useEmailDomain(orgId: string, { enabled = true, watch = false } = {}) {
  const api = useApi();
  return useQuery({
    queryKey: keys.emailDomain(orgId),
    queryFn: () => api.emailDomain?.get(orgId) ?? null,
    enabled: enabled && Boolean(api.emailDomain),
    refetchInterval: ({ state: { data } }) =>
      watch && data && (data.state === "pending" || data.moving > 0) ? WATCHED_MS : false,
  });
}

export function useEmailDomainMutations(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const domain = () => {
    if (!api.emailDomain) throw new Error("This server has no domains for agents' email");
    return api.emailDomain;
  };
  const onSuccess = (now: EmailDomain | null) => qc.setQueryData(keys.emailDomain(orgId), now);
  return {
    add: useMutation({ mutationFn: (name: string) => domain().add(orgId, name), onSuccess }),
    check: useMutation({ mutationFn: () => domain().check(orgId), onSuccess }),
    use: useMutation({ mutationFn: (inUse: boolean) => domain().use(orgId, inUse), onSuccess }),
    remove: useMutation({ mutationFn: () => domain().remove(orgId), onSuccess }),
  };
}
