import { useAgents, useChannelCall, useInviteAgentToCall } from "@agenteschat/client";
import { callIdentity, parseCallIdentity, voiceBackDate } from "@agenteschat/client/lib/call-card";
import type { CallMember } from "@agenteschat/client/lib/call-store";
import { errorText } from "@agenteschat/client/lib/errors";
import { dateFormat } from "@agenteschat/client/lib/format";
import { Button, Menu, MenuItem } from "@agenteschat/ui";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { useCallState, useCalls } from "./CallProvider";
import { CallTile, useCallName } from "./CallTile";
import { CALL_ICONS } from "./icons";

/** "January 1": when voice comes back, in the reader's language. */
export function useVoiceBackOn(): string {
  const { i18n } = useTranslation();
  return useMemo(
    () =>
      dateFormat(i18n.language, { month: "long", day: "numeric", timeZone: "UTC" }).format(voiceBackDate(new Date())),
    [i18n.language],
  );
}

/** Who shows on the stage: the room's people and agents, then agents still waiting for a voice. */
export function useStageMembers(channelId: string): { members: CallMember[]; joining: CallMember[] } {
  const { org } = useOrg();
  const members = useCallState((s) => s.members);
  const call = useChannelCall(org.id, channelId);
  return useMemo(() => {
    const inRoom = new Set(members.map((m) => m.identity));
    const joining = (call?.participants ?? [])
      .filter((p) => p.kind === "agent" && p.state === "joining" && !inRoom.has(callIdentity("agent", p.id)))
      .map<CallMember>((p) => ({
        identity: callIdentity("agent", p.id),
        kind: "agent",
        id: p.id,
        speaking: false,
        micOn: false,
        cameraOn: false,
        screenOn: false,
        activity: null,
        voice: p.voice,
      }));
    return { members, joining };
  }, [members, call]);
}

/** The newest captions over the stage: who speaks, then what they say. */
export function CallCaptions() {
  const { t } = useTranslation();
  const name = useCallName();
  const captions = useCallState((s) => s.captions);
  const on = useCallState((s) => s.captionsOn);
  const me = useOrg().me.user.id;
  if (!on || captions.length === 0) return null;
  return (
    <section className="call-captions" aria-label={t("call.captions")} aria-live="polite">
      {captions.map((c) => {
        const who = parseCallIdentity(c.speaker);
        if (!who) return null;
        return (
          <p key={c.id} className="call-captions__line" data-final={c.final || undefined}>
            <b>{who.kind === "person" && who.id === me ? t("call.you") : name(who.kind, who.id)}</b> {c.text}
          </p>
        );
      })}
    </section>
  );
}

/** Invite an agent: agents of the workspace not in the call yet; the server checks who may call which. */
function InviteAgent({ callId, present }: { callId: string; present: Set<string> }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const agents = useAgents(org.id);
  const invite = useInviteAgentToCall(org.id, callId);
  const choices = (agents.data ?? []).filter((a) => a.listed !== false && !present.has(a.id));
  return (
    <Menu
      label={t("call.invite")}
      side="top"
      trigger={
        <Button size="sm" icon={CALL_ICONS.invite} loading={invite.isPending} disabled={invite.isPending}>
          {t("call.invite")}
        </Button>
      }
    >
      {choices.length === 0 ? (
        <MenuItem disabled>{t("call.inviteNone")}</MenuItem>
      ) : (
        choices.map((a) => (
          <MenuItem
            key={a.id}
            leading={<AgentAvatar agentId={a.id} name={a.name} size="xs" />}
            onSelect={() => invite.mutate(a.id, { onError: (error) => toast.show(errorText(t, error)) })}
          >
            {a.name}
          </MenuItem>
        ))
      )}
    </Menu>
  );
}

/** Mic, camera, screen, captions (with an agent in the call), invite, leave. */
export function CallControls({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  const calls = useCalls();
  const s = useCallState((x) => x);
  if (!calls || !s.callId) return null;
  const hasAgent = s.members.some((m) => m.kind === "agent");
  const connected = s.status === "connected";
  const present = new Set(s.members.filter((m) => m.kind === "agent").map((m) => m.id));
  const glyph = (label: string, icon: Parameters<typeof Button>[0]["icon"], pressed: boolean, onClick: () => void) => (
    <Button
      size="sm"
      variant="ghost"
      iconOnly
      icon={icon}
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={!connected}
      onClick={onClick}
    />
  );
  return (
    <div className="call-controls" role="toolbar" aria-label={t("call.stage")}>
      {glyph(
        s.micOn ? t("call.mute") : t("call.unmute"),
        s.micOn ? CALL_ICONS.micOn : CALL_ICONS.micOff,
        !s.micOn,
        calls.toggleMic,
      )}
      {glyph(
        s.cameraOn ? t("call.cameraOff") : t("call.cameraOn"),
        CALL_ICONS.cameraOn,
        s.cameraOn,
        calls.toggleCamera,
      )}
      {glyph(s.screenOn ? t("call.shareOff") : t("call.shareOn"), CALL_ICONS.screen, s.screenOn, calls.toggleScreen)}
      {hasAgent &&
        glyph(
          s.captionsOn ? t("call.captionsOff") : t("call.captionsOn"),
          CALL_ICONS.captions,
          s.captionsOn,
          calls.toggleCaptions,
        )}
      {!compact && <InviteAgent callId={s.callId} present={present} />}
      <Button size="sm" variant="danger" icon={CALL_ICONS.leave} onClick={() => calls.leave()}>
        {t("call.leave")}
      </Button>
    </div>
  );
}

/** The call open in its conversation: every tile, captions over them, the controls under them. */
export function CallStage({ channelId }: { channelId: string }) {
  const { t } = useTranslation();
  const { members, joining } = useStageMembers(channelId);
  const status = useCallState((s) => s.status);
  const me = useOrg().me.user.id;
  const back = useVoiceBackOn();
  const count = members.length + joining.length;
  return (
    <section className="call-stage" aria-label={t("call.stage")} data-count={Math.min(count, 9)}>
      {status !== "connected" && (
        <p className="call-stage__status" role="status">
          {status === "reconnecting" ? t("call.reconnecting") : t("call.connecting")}
        </p>
      )}
      <div className="call-stage__tiles">
        {members.map((m) => (
          <CallTile key={m.identity} member={m} me={m.kind === "person" && m.id === me} voiceBackOn={back} />
        ))}
        {joining.map((m) => (
          <CallTile key={m.identity} member={m} joining voiceBackOn={back} />
        ))}
      </div>
      <CallCaptions />
      <CallControls />
    </section>
  );
}
