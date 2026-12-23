import { type CallView, useLiveCalls } from "@agenteschat/client";
import { Icon } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useCallState, useCalls } from "./CallProvider";
import { useCallName } from "./CallTile";
import { StripFaces } from "./ConversationCall";
import { useOpenCall } from "./conversation";

const present = (call: CallView) => call.participants.filter((p) => p.state === "in" || p.state === "joining");

/**
 * The sidebar's rows of the direct calls I am a guest in and out of now: their conversation is on no list of mine, so
 * this is the way back in while they go on. Nothing without one.
 */
export function GuestCalls() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const calls = useCalls();
  const name = useCallName();
  const openCall = useOpenCall();
  const here = useCallState((s) => (s.callId !== null || s.status === "connecting" ? s.channelId : null));
  const live = useLiveCalls(org.id, Boolean(calls?.available)).data;
  const rows = (live ?? []).filter((c) => c.guest && c.state === "live" && c.channelId !== here);
  if (!calls?.available || rows.length === 0) return null;
  return (
    <div className="sidebar__block" data-section="guest-calls">
      <div className="sidebar__group">
        {rows.map((call) => {
          const who = present(call).map((p) => name(p.kind, p.id));
          return (
            <button
              key={call.id}
              type="button"
              className="sidebar__item call-guestrow"
              aria-label={`${t("call.join")}: ${t("call.guestName")}`}
              title={[t("call.guestName"), who.join(", ")].filter(Boolean).join(": ")}
              onClick={() => {
                openCall(call.channelId);
                void calls.start(call.channelId);
              }}
            >
              <Icon name="call" size={16} className="call-guestrow__icon" />
              <span className="sidebar__item-label">{t("call.guestName")}</span>
              <StripFaces faces={present(call).map((p) => ({ key: `${p.kind}:${p.id}`, kind: p.kind, id: p.id }))} />
              <span className="call-guestrow__join">{t("call.join")}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
