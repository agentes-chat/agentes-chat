import { dmsQuery, keys, newClientId, postMessageMutation, useApi } from "@agenteschat/client";
import { MutationObserver, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { router } from "@/ui/navigation";
import { chatHref } from "../links/logic";
import type { AskEnd, AskSent } from "./AskGlass";
import { useMeId, useOrgId } from "./hooks";

/**
 * Says something to an agent in its direct conversation with this person, made on first use, from wherever they are
 * (`useAskGlass`): once it is there it answers what became of it and the way there. It fails only where there is no
 * conversation to say it in: a message refused, or one that waits for the internet, stands in the conversation with its
 * reason and its retry.
 */
export function useSayToAgent() {
  const api = useApi();
  const orgId = useOrgId();
  const meId = useMeId();
  const qc = useQueryClient();
  return useCallback(
    async (agentId: string, body: string): Promise<AskSent> => {
      const known = qc
        .getQueryData(dmsQuery(api, orgId).queryKey)
        ?.find((d) => d.with.type === "agent" && d.with.id === agentId);
      const { channelId } = known ?? (await api.dms.open(orgId, { agentId }));
      if (!known) void qc.invalidateQueries({ queryKey: keys.dms(orgId) });
      let how: AskEnd = "sent";
      await new MutationObserver(
        qc,
        postMessageMutation(api, qc, orgId, channelId, {
          me: { id: meId ?? "" },
          mentioned: () => [agentId],
          onFailed: (_error, { waits }) => {
            how = waits ? "waits" : "refused";
          },
        }),
      )
        .mutate({ body, clientId: newClientId() })
        .catch(() => {});
      return { how, open: () => router.push(chatHref(channelId)) };
    },
    [api, orgId, meId, qc],
  );
}
