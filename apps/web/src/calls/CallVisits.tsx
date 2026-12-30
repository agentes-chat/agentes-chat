import { useCallsTakeVisits, useChannelCall, useRemoveAgentFromCall } from "@agenteschat/client";
import { callVisits } from "@agenteschat/client/lib/call-seat";
import { errorText } from "@agenteschat/client/lib/errors";
import { formatTime, joinSentences } from "@agenteschat/client/lib/format";
import { Button, ScrollArea } from "@agenteschat/ui";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { useCallState } from "./CallProvider";
import { useCallName } from "./CallTile";

type Visit = { id: string; who: string; words: string };

/**
 * Who came into this agent's direct call, or is on the way (`callVisits`): `who` and since when, `words` with what they
 * see and hear too.
 */
export function useCallVisits(channelId: string | null): Visit[] {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const name = useCallName();
  return callVisits(useChannelCall(org.id, channelId), useCallsTakeVisits(org.id)).map(({ id, joinedAt }) => {
    const who = joinedAt
      ? t("call.visit.here", { name: name("agent", id), time: formatTime(i18n.language, joinedAt) })
      : t("call.visit.coming", { name: name("agent", id) });
    return { id, who, words: joinSentences(t, who, t("call.visit.hears")) };
  });
}

/**
 * The same words for a screen reader, one that changed alone. There all through a call an agent may come into: a status
 * that comes with its first words is often not read.
 */
export function VisitsSaid({ channelId, visits }: { channelId: string | null; visits: Visit[] }) {
  const { org } = useOrg();
  const direct = useChannelCall(org.id, channelId)?.kind === "dm";
  const takes = useCallsTakeVisits(org.id);
  if (!direct || !takes) return null;
  return (
    <span className="ac-visually-hidden" role="status" aria-atomic={false}>
      {visits.map((v) => (
        <span key={v.id}>{v.words}</span>
      ))}
    </span>
  );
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
      <p id={said}>{words}</p>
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
  return (
    <>
      {visits.length > 0 && (
        <div className="call-notice">
          <ScrollArea className="call-visits">
            {visits.map((v) => (
              <CallVisit key={v.id} agentId={v.id} words={v.words} />
            ))}
          </ScrollArea>
        </div>
      )}
      <VisitsSaid channelId={channelId} visits={visits} />
    </>
  );
}
