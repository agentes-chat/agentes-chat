import { RealtimeConnection, realtimeUrl } from "@agenteschat/client";
import { answerWithin } from "@agenteschat/client/lib/errors";
import { lastCookie, readCookie } from "@/lib/auth";
import type { PushData } from "@/lib/push-payload";
import { placeAccounts, placeOfPush } from "@/lib/server";
import { serverOf } from "@/lib/server-choice";
import { createSocketFactory } from "@/lib/socket";
import { callsAt } from "./api";
import { JOIN_LIMIT_MS } from "./logic";
import { endRing } from "./rings";
import { callLeft, callNow, joinCall, onCallOver } from "./session";

/**
 * Joins the call of a ring answered over the lock screen, by its id, on the server and as the account its push names,
 * whichever the app itself is on. The call's own live connection goes with it: the app's screens, if any are up, may
 * be in another workspace. Throws what the person is told.
 */
export async function answerLocked(push: PushData): Promise<void> {
  const { orgId, callId } = push;
  const place = placeOfPush(push);
  if (!orgId || !callId || !place) throw new Error("no call of this phone's to join");
  endRing({ ringId: push.notificationId, callId, orgId });
  const here = callNow();
  if (here?.callId === callId && here.status !== "ended") return;
  const calls = callsAt(place);
  await callLeft();
  const call = await answerWithin(calls.get(orgId, callId), JOIN_LIMIT_MS);
  const join = await answerWithin(calls.token(orgId, callId), JOIN_LIMIT_MS);
  await readCookie(place);
  const realtime = new RealtimeConnection({
    url: realtimeUrl(serverOf(place), orgId),
    createSocket: createSocketFactory(() => lastCookie(place)),
    browserFrameSockets: false,
  });
  realtime.start();
  const meId = placeAccounts()[place]?.id ?? push.user ?? "";
  const { channelId, guest } = call;
  const joined = joinCall({ calls, orgId, callId, channelId, meId, join, guest, realtime });
  onCallOver(callId, () => realtime.stop());
  await joined;
}
