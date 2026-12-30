import { useCallsTakeVisits, useChannelCall, useRemoveAgentFromCall } from "@agenteschat/client";
import { callVisits } from "@agenteschat/client/lib/call-seat";
import { errorText } from "@agenteschat/client/lib/errors";
import { formatTime } from "@agenteschat/client/lib/format";
import { Button, ScrollArea } from "@agenteschat/ui";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { useCallState } from "./CallProvider";
import { useCallName } from "./CallTile";

/** Who came into this agent's direct call, or is on the way, and from when they see and hear it (`callVisits`). */
export function useCallVisits(channelId: string | null): { id: string; words: string }[] {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const name = useCallName();
  return callVisits(useChannelCall(org.id, channelId), useCallsTakeVisits(org.id)).map(({ id, joinedAt }) => ({
    id,
    words: joinedAt
      ? t("call.visit.here", { name: name("agent", id), time: formatTime(i18n.language, joinedAt) })
      : t("call.visit.coming", { name: name("agent", id) }),
  }));
}

function CallVisit({ agentId, words }: { agentId: string; words: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const said = useId();
  const callId = useCallState((s) => s.callId) ?? "";
  const remove = useRemoveAgentFromCall(org.id, callId);
  return (
    <div className="ac-actline ac-actline--middle">
      <p id={said} role="status">
        {words}
      </p>
      <Button
        size="sm"
        aria-describedby={said}
        loading={remove.isPending}
        onClick={() => remove.mutate(agentId, { onError: (error) => toast.show(errorText(t, error)) })}
      >
        {t("call.tile.remove")}
      </Button>
    </div>
  );
}

/** One notice all the while an agent from outside this direct conversation is in its call: a line and Remove for each. */
export function CallVisits({ channelId }: { channelId: string }) {
  const visits = useCallVisits(channelId);
  if (visits.length === 0) return null;
  return (
    <div className="call-notice">
      <ScrollArea className="call-visits">
        {visits.map((v) => (
          <CallVisit key={v.id} agentId={v.id} words={v.words} />
        ))}
      </ScrollArea>
    </div>
  );
}
