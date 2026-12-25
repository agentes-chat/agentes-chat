import { answerWithin } from "@agenteschat/client/lib/errors";
import { placeAccounts, placeOfPush } from "@/lib/server";
import { callsAt } from "./api";
import { type readRing, seatsAsked, sleep, whileItRings } from "./decline";
import { JOIN_LIMIT_MS } from "./logic";
import { isCapturing, liveRecordingOf } from "./recording";
import { endRing } from "./rings";
import { callLeft, callNow, joinCall } from "./session";

/**
 * Joins the call of a ring answered over the lock screen, by its id, on the server and as the account its push names,
 * whichever the app itself is on. No answer from the server is tried again while the ring lasts, until `left`: the person
 * left its screen, and `declineRing` tells the server. Throws what they are told.
 */
export async function answerLocked(
  push: ReturnType<typeof readRing>,
  left: () => boolean,
  wait = sleep,
): Promise<void> {
  const { orgId, callId } = push;
  const place = placeOfPush(push);
  if (!orgId || !callId || !place) throw new Error("no call of this phone's to join");
  endRing({ ringId: push.notificationId, callId, orgId });
  const here = callNow();
  if (here?.callId === callId && here.status !== "ended") return;
  const calls = callsAt(place);
  await callLeft();
  const found = await whileItRings(
    push.endsAt,
    async () => {
      if (left()) return null;
      const call = await answerWithin(calls.get(orgId, callId), JOIN_LIMIT_MS);
      if (left()) return null;
      const seat = calls.token(orgId, callId);
      seatsAsked.set(callId, seat);
      return { call, join: await answerWithin(seat, JOIN_LIMIT_MS) };
    },
    wait,
  );
  if (!found || left()) return;
  seatsAsked.delete(callId);
  const { call, join } = found;
  const meId = placeAccounts()[place]?.id ?? push.user ?? "";
  const { channelId, guest } = call;
  await joinCall({ place, calls, orgId, callId, channelId, meId, join, guest, from: "ring", micAllowed: true });
}

/** How often the call is asked whether it records: the app's own connection, which is told, is away under the lock. */
export const RECORDING_ASKED_MS = 10_000;

/** Tells since when this call records, or null, at once and as it goes on, until the returned stop. */
export function watchRecording(push: ReturnType<typeof readRing>, hear: (since: string | null) => void): () => void {
  const { orgId, callId } = push;
  const place = placeOfPush(push);
  if (!orgId || !callId || !place) return () => undefined;
  const calls = callsAt(place);
  let stopped = false;
  const ask = () =>
    void calls.get(orgId, callId).then(
      (call) => {
        const live = liveRecordingOf(call);
        if (!stopped) hear(isCapturing(live) ? live.startedAt : null);
      },
      () => undefined,
    );
  ask();
  const every = setInterval(ask, RECORDING_ASKED_MS);
  return () => {
    stopped = true;
    clearInterval(every);
  };
}
