import { answerWithin, sendRetries, sendWaits } from "@agenteschat/client/lib/errors";
import { type PushData, readPushData } from "@/lib/push-payload";
import { placeOfPush } from "@/lib/server";
import { callsAt } from "./api";
import { JOIN_LIMIT_MS } from "./logic";
import { endRing, ringStopsAt } from "./rings";

/** Between tries of a Decline the server didn't take. */
const AGAIN_MS = 2_000;

/** A ring's push from its data as it came, with when it ends. */
export function readRing(push: string | undefined): PushData & { endsAt?: string } {
  try {
    const raw = JSON.parse(push ?? "") as { endsAt?: unknown };
    return { ...readPushData(raw), ...(typeof raw.endsAt === "string" ? { endsAt: raw.endsAt } : {}) };
  } catch {
    return {};
  }
}

/**
 * Declines a ring with the app closed or behind: told to the server the push came from, as the account it was for,
 * tried again while the ring lasts there. A server that refuses is not asked again.
 */
export async function declineRing(push: string, wait = (ms: number) => new Promise((done) => setTimeout(done, ms))) {
  const { orgId, callId, notificationId: ringId, endsAt, ...whose } = readRing(push);
  const place = placeOfPush(whose);
  if (!orgId || !callId) return;
  endRing({ ringId, callId, orgId });
  if (!place) return;
  const calls = callsAt(place);
  const until = ringStopsAt(endsAt, Date.now());
  for (let tries = 0; tries === 0 || Date.now() < until; tries++) {
    try {
      // The try before may have been taken and only its answer lost: the call may be ringing anew by now.
      if (tries > 0 && (await answerWithin(calls.ringing(ringId), JOIN_LIMIT_MS)).over) return;
      return await answerWithin(calls.decline(orgId, callId), JOIN_LIMIT_MS);
    } catch (error) {
      if (!sendWaits(error) && !sendRetries(error)) return;
    }
    await wait(AGAIN_MS);
  }
}
