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
}

export const newLeg = (socket: StreamSocket, peer: Leg | null = null): Leg => ({
  socket,
  peer,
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
  const hold = to.full || to.socket.buffered() > (producer.held ? RELEASE_AT : HOLD_AT);
  if (hold === (producer.held !== null)) return;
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
  settle(from);
};

export const claimed = (leg: Leg): ClaimedStream => ({
  data: (data) => pass(leg, data),
  closed: () => end(leg),
});
