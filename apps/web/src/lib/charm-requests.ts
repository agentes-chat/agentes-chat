import { useGadgetPairRequest, type WaitingItem } from "@agenteschat/client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { isGoneCode } from "@/pages/ConnectPage";

/**
 * A Charm's request to connect that waits on me (ADR 0295): the code it shows, as the confirm route takes it, from the
 * waiting row's line (`C7Z·ZHN`).
 */
export interface CharmRequest {
  id: string;
  code: string;
}

export const charmRequestsOf = (items: WaitingItem[] | undefined): CharmRequest[] =>
  (items ?? [])
    .filter((item) => item.kind === "gadget_pair_request")
    .map((item) => ({ id: item.id, code: item.question.replace(/[^A-Za-z0-9]/g, "").toUpperCase() }))
    .filter((request) => request.code.length > 0);

/**
 * The first request waiting on me that still stands, apart from those in `skip` (closed or left by the person). Each is
 * looked up before it shows: one whose code ran out, was answered elsewhere or gave way to a newer code on its Charm is
 * passed over without a word (looking it up settles its waiting row on the server), so an old request never opens a
 * window, nor keeps one open after a reload.
 */
export function useStandingCharmRequest(items: WaitingItem[] | undefined, skip: ReadonlySet<string>) {
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const next = charmRequestsOf(items).find((r) => !skip.has(r.id) && !gone.has(r.id)) ?? null;
  const details = useGadgetPairRequest(next?.code ?? "");
  const goneNow = next !== null && details.isError && isGoneCode(details.error);
  useEffect(() => {
    if (goneNow && next) setGone((prev) => new Set(prev).add(next.id));
  }, [goneNow, next]);
  return next && details.data ? next : null;
}

// "Connect a Charm" open answers a request itself, in its own window: the one that opens anywhere waits until it closes.
let openFlows = 0;
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** While the calling component is mounted, Connect a Charm is open. */
export function useCharmFlowOpen() {
  useEffect(() => {
    openFlows += 1;
    changed();
    return () => {
      openFlows -= 1;
      changed();
    };
  }, []);
}

/** Whether Connect a Charm is open somewhere in this tab. */
export const useCharmFlowIsOpen = () =>
  useSyncExternalStore(
    subscribe,
    () => openFlows > 0,
    () => false,
  );
