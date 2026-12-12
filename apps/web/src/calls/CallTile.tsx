import type { CallMember } from "@agenteschat/client/lib/call-store";
import { type AgentState, Icon, playAgentReaction } from "@agenteschat/ui";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar, PersonAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useCallState, useCalls } from "./CallProvider";
import { CALL_ICONS } from "./icons";

/** A participant's name as the workspace knows it. */
export function useCallName() {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  return (kind: "person" | "agent", id: string) =>
    (kind === "agent" ? dir.anyAgent(id)?.name : dir.memberById.get(id)?.name) ?? "";
}

const FACE_STATE: Record<NonNullable<CallMember["activity"]>, AgentState> = {
  listening: "idle",
  addressed: "idle",
  thinking: "thinking",
  speaking: "writing",
};

export interface CallTileProps {
  member: CallMember;
  /** This device's own tile. */
  me?: boolean;
  /** Waiting for a free voice: "{name} will join in a moment". */
  joining?: boolean;
  size?: "stage" | "small";
  /** First of next month, said in the muted mark's tooltip. */
  voiceBackOn?: string;
}

/** One person or agent in the call: camera or face, name, an agent's state, and the marks (muted, voice paused). */
export function CallTile({ member, me = false, joining = false, size = "stage", voiceBackOn = "" }: CallTileProps) {
  const { t } = useTranslation();
  const calls = useCalls();
  const name = useCallName()(member.kind, member.id);
  const face = useCallState((s) => s.faces[member.identity]);
  const video = useRef<HTMLVideoElement>(null);
  const showVideo = member.kind === "person" && (member.screenOn || member.cameraOn);
  const source = member.screenOn ? "screen" : "camera";
  useEffect(() => {
    const el = video.current;
    if (!showVideo || !el || !calls) return;
    return calls.attachVideo(member.identity, source, el);
  }, [calls, member.identity, showVideo, source]);
  const reactionKey = `call:${member.identity}`;
  const nod = face?.nodKey ?? 0;
  useEffect(() => {
    if (nod > 0) playAgentReaction(reactionKey, "up");
  }, [nod, reactionKey]);
  const speaking = member.speaking || member.activity === "speaking";
  const agentState: AgentState = joining ? "waiting" : member.activity ? FACE_STATE[member.activity] : "idle";
  const chip = joining
    ? null
    : member.activity === "thinking"
      ? t("call.chip.thinking")
      : member.activity === "speaking"
        ? t("call.chip.speaking")
        : member.kind === "agent"
          ? t("call.chip.listening")
          : null;
  const avatarSize = size === "stage" ? "xl" : "lg";
  return (
    <div
      className="call-tile"
      data-size={size}
      data-speaking={speaking || undefined}
      data-joining={joining || undefined}
      data-kind={member.kind}
    >
      <div className="call-tile__view">
        {showVideo ? (
          <video ref={video} className="call-tile__video" autoPlay playsInline muted={me} />
        ) : member.kind === "agent" ? (
          <AgentAvatar
            agentId={member.id}
            name={name}
            size={avatarSize}
            state={agentState}
            reactionKey={reactionKey}
            expression={face && face.happyUntil > Date.now() ? "happy" : undefined}
          />
        ) : (
          <PersonAvatar id={member.id} name={name} size={avatarSize} />
        )}
      </div>
      <div className="call-tile__foot ac-iconline">
        <span className="call-tile__name">{me ? t("call.you") : name}</span>
        {chip && <span className="call-tile__chip">{chip}</span>}
        {member.kind === "person" && !member.micOn && (
          <span className="call-tile__mark" role="img" aria-label={t("call.micOff")} title={t("call.micOff")}>
            <Icon name={CALL_ICONS.micOff} size={16} />
          </span>
        )}
        {member.voice === "capped" && (
          <span
            className="call-tile__mark"
            data-capped
            role="img"
            aria-label={t("call.capped", { name, date: voiceBackOn })}
            title={t("call.capped", { name, date: voiceBackOn })}
          >
            <Icon name={CALL_ICONS.capped} size={16} />
          </span>
        )}
      </div>
      {joining && <p className="call-tile__joining">{t("call.joiningSoon", { name })}</p>}
      {member.screenOn && (
        <p className="call-tile__sharing">{t("call.sharing", { name: me ? t("call.you") : name })}</p>
      )}
    </div>
  );
}
