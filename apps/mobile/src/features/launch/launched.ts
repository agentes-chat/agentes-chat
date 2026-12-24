import { useSyncExternalStore } from "react";
import { noteLaunched } from "@/lib/after-launch";
import { markInView, markLaunchedAt } from "@/lib/perf";

/**
 * Whether the launch splash has left. Screens under it wait for this before they take the keyboard: an
 * input focused on mount raised the keyboard over the splash, before its screen was in view.
 */
let launched = false;
/**
 * Whether the opening's own first frame is up. The signed-in app is drawn from then on (`AppLayout`): drawn together,
 * the home held that frame back, and the launch image stood still for as long.
 */
let shown = false;
/** Whether the app is in view: the splash began to lift off it (`LaunchSplash`) or left. */
let revealed = false;
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};

export function markShown(): void {
  if (shown) return;
  shown = true;
  changed();
}

export function markRevealed(): void {
  if (revealed) return;
  // The cold start ends here (`coldStartMs`): the app is in view, the splash's exit animation left out of it.
  markInView();
  revealed = true;
  changed();
}

export function markLaunched(): void {
  if (launched) return;
  markLaunchedAt();
  launched = true;
  revealed = true;
  changed();
  // What waited for the app to be in view starts now (`afterLaunch`).
  noteLaunched();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useShown = (): boolean => useSyncExternalStore(subscribe, () => shown);
export const useLaunched = (): boolean => useSyncExternalStore(subscribe, () => launched);
export const useRevealed = (): boolean => useSyncExternalStore(subscribe, () => revealed);
