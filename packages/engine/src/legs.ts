import { parseStreamControl, STREAM_CLOSE } from "@agenteschat/adapters";
import type { ClaimedStream, StreamSocket } from "./streams";

/**
 * Two sockets joined, the bytes of each passed to the other as they come (`newLeg`, `claimed`): a lent connection
 * (`egress-share.ts`) and one to an app an agent runs (`app-road.ts`).
 */

/**
 * Bytes queued toward one side before the connection ends as too slow: Bun drops what a socket is sent past 16 MiB
 * queued. A computer that hears `pause` never gets there.
 */
const BUFFERED_MAX = 16 * 1024 * 1024;
/**
 * Queued toward one side past `HOLD_AT`, or that side's computer saying it can't write what reaches it fast enough
 * (`pause`): the other computer is told to stop reading (`pause`) until it is back under `RELEASE_AT` (`resume`).
 * Bun's server socket can't stop reading, so the computer that produces the bytes does.
 */
const HOLD_AT = 2 * 1024 * 1024;
const RELEASE_AT = 512 * 1024;
/** What two joined sockets may take of this process, where it isn't only the above. */
export interface Pace {
  holdAt: number;
  releaseAt: number;
  /** Told each time bytes pass. */
  passed(bytes: number): void;
  /** Too many bytes passed lately: both sides stop reading until it says no. `held`: they already did. */
  tooFast(held: boolean): boolean;
}

/** Bytes a second at most, on average: a quarter of a second's may come at once, and half of that must go before more. */
export function createBudget(perSecond: number, now = () => performance.now()) {
  const burst = perSecond / 4;
  let used = 0;
  let at = now();
  const left = () => {
    const time = now();
    used = Math.max(0, used - ((time - at) / 1000) * perSecond);
    at = time;
    return used;
  };
  return {
    passed(bytes: number) {
      used = left() + bytes;
    },
    tooFast: (held: boolean) => left() > (held ? burst / 2 : burst),
  };
}

/** Bun says nothing when a socket drains: a held side is looked at this often. */
const HOLD_POLL_MS = 10;
const PAUSE = JSON.stringify({ type: "pause" });
const RESUME = JSON.stringify({ type: "resume" });

export const quietly = (fn: () => void) => {
  try {
    fn();
  } catch {
    // A socket that broke is cleaned up by its close.
  }
};

export interface Leg {
  socket: StreamSocket;
  peer: Leg | null;
  closed: boolean;
  /** Its computer said `pause`: what reaches it backs up on its side. */
  full: boolean;
  /** Its computer was told `pause`, until `resume`. */
  held: ReturnType<typeof setInterval> | null;
  pace: Pace | null;
}

export const newLeg = (socket: StreamSocket, peer: Leg | null = null, pace: Pace | null = null): Leg => ({
  socket,
  peer,
  pace,
  closed: false,
  full: false,
  held: null,
});

export const end = (leg: Leg, code: number = STREAM_CLOSE.normal, reason = "") => {
  if (leg.closed) return;
  leg.closed = true;
  clearInterval(leg.held ?? undefined);
  quietly(() => leg.socket.close(code, reason));
  if (leg.peer) end(leg.peer);
};

/** Tells `producer`'s computer to stop or go on reading, by what waits toward its peer. */
const settle = (producer: Leg) => {
  const to = producer.peer;
  if (producer.closed || !to) return;
  const held = producer.held !== null;
  const { holdAt, releaseAt } = producer.pace ?? { holdAt: HOLD_AT, releaseAt: RELEASE_AT };
  const hold = to.full || to.socket.buffered() > (held ? releaseAt : holdAt) || (producer.pace?.tooFast(held) ?? false);
  if (hold === held) return;
  quietly(() => producer.socket.send(hold ? PAUSE : RESUME));
  if (hold) producer.held = setInterval(() => settle(producer), HOLD_POLL_MS);
  else {
    clearInterval(producer.held ?? undefined);
    producer.held = null;
  }
};

const pass = (from: Leg, data: string | Uint8Array) => {
  const to = from.peer;
  if (!to || to.closed) return;
  if (typeof data === "string") {
    const control = parseStreamControl(data);
    if (control?.type !== "pause" && control?.type !== "resume") return;
    from.full = control.type === "pause";
    return settle(to);
  }
  if (to.socket.buffered() > BUFFERED_MAX) return end(from, STREAM_CLOSE.tooSlow, "too slow");
  quietly(() => to.socket.send(data));
  from.pace?.passed(data.byteLength);
  settle(from);
};

export const claimed = (leg: Leg): ClaimedStream => ({
  data: (data) => pass(leg, data),
  closed: () => end(leg),
});
