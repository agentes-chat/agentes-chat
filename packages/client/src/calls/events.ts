import type { QueryClient } from "@tanstack/react-query";
import { callKeys } from "./queries";
import { CALL_CHANNEL_EVENTS, CALL_RING_ENDED, CALL_RINGING, type CallRinging, CALLS_CHANGED } from "./types";

const CHANNEL = new Set<string>(CALL_CHANNEL_EVENTS);

/**
 * A call event from the realtime socket (ADR 0297): `call.started|updated|ended` on a conversation, and the org's
 * id-free `calls.changed`, ask the call lists again. True when it was one. The web and the phone call it with every
 * channel and org event, like `applyLiveEvent`; the call session reads its own room from the media server.
 */
export function applyCallEvent(qc: QueryClient, orgId: string, event: { type: string }): boolean {
  if (event.type === CALLS_CHANGED) {
    void qc.invalidateQueries({ queryKey: callKeys.live(orgId) });
    return true;
  }
  if (!CHANNEL.has(event.type)) return false;
  void qc.invalidateQueries({ queryKey: callKeys.live(orgId) });
  const callId = (event as { callId?: unknown }).callId;
  if (typeof callId === "string") void qc.invalidateQueries({ queryKey: callKeys.one(orgId, callId) });
  return true;
}

/** `call.ringing` for me: who calls, from where (null for any other event). */
export function callRingingOf(event: { type: string }): CallRinging | null {
  if (event.type !== CALL_RINGING) return null;
  const e = event as Partial<CallRinging>;
  const from = e.from;
  if (typeof e.callId !== "string" || typeof e.channelId !== "string") return null;
  if (!from || (from.kind !== "person" && from.kind !== "agent") || typeof from.id !== "string") return null;
  return { callId: e.callId, channelId: e.channelId, from: { kind: from.kind, id: from.id } };
}

/** `call.ring_ended`: the call that stopped ringing me (answered elsewhere, declined, or the caller gave up). */
export function callRingEndedOf(event: { type: string }): string | null {
  if (event.type !== CALL_RING_ENDED) return null;
  const callId = (event as { callId?: unknown }).callId;
  return typeof callId === "string" ? callId : null;
}
