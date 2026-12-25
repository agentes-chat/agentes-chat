import type { AppNotification, Approval } from "@agenteschat/client";
import { asOfNow } from "@agenteschat/client/lib/approval-card";

/**
 * What waits on you as the inbox's cards: which ones there are, and in what order they stand while you go through them.
 */

/** How many the strip at the top holds. Past them, what waits is read down the page, in its own filter. */
export const STRIP_MOST = 8;

/** One card: a notification, with the request it is about once that is known. */
export interface WaitingOne {
  key: string;
  n: AppNotification;
  approval?: Approval;
}

const requestKey = (id: string) => `approval:${id}`;

/**
 * The cards of what waits (`activitySections`), in its order. Requests that share a card in the conversation have one
 * notification, and each is a decision of its own: a card for every one still `mine` to decide. One decided or out of
 * time has none, whatever its notification still says; one somebody else decides has its card, which says whose it is.
 * `known`: the requests read so far. One not among them yet is a card that opens it, and keeps its place as it comes.
 */
export function waitingOnes(
  waiting: readonly AppNotification[],
  known: ReadonlyMap<string, Approval>,
  mine: readonly Approval[],
  now = Date.now(),
): WaitingOne[] {
  const ones = new Map<string, WaitingOne>();
  const add = (one: WaitingOne) => {
    if (!ones.has(one.key)) ones.set(one.key, one);
  };
  for (const n of waiting) {
    const id = n.kind === "approval" ? n.source.approvalId : undefined;
    const asked = id ? known.get(id) : undefined;
    if (!id) add({ key: n.id, n });
    else if (!asked) add({ key: requestKey(id), n });
    else {
      const together = mine.filter((a) => a.id === id || (a.messageId && a.messageId === asked.messageId));
      for (const approval of together) add({ key: requestKey(approval.id), n, approval });
      if (together.length === 0 && asOfNow(asked, now).status === "pending")
        add({ key: requestKey(id), n, approval: asked });
    }
  }
  return [...ones.values()];
}

/**
 * The cards in the order they stand while they are on screen. Each keeps its place among those already `drawn`: a request
 * that comes as the finger goes down for "Approve" must not take the place under it, so what came since stands after
 * them. One gone from what waits (`next`) stays where it is as long as `stays` gives it back.
 */
export function steadyCards(
  drawn: readonly WaitingOne[],
  next: readonly WaitingOne[],
  stays: (one: WaitingOne) => WaitingOne | null,
): WaitingOne[] {
  const left = new Map(next.map((one) => [one.key, one]));
  const kept: WaitingOne[] = [];
  for (const was of drawn) {
    const one = left.get(was.key) ?? stays(was);
    if (one) kept.push(one);
    left.delete(was.key);
  }
  return [...kept, ...left.values()];
}
