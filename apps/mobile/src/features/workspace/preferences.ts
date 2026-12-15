import { useSyncExternalStore } from "react";
import { readValueSync, STORED, writeValueSync } from "@/lib/storage";
import { type Preferences, parsePreferences } from "./layout";

let current = parsePreferences(readValueSync(STORED.mobileLayout));
const listeners = new Set<() => void>();
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
};
const snapshot = () => current;
export const usePreferences = () => useSyncExternalStore(subscribe, snapshot, snapshot);
export function updatePreferences(patch: Partial<Preferences>) {
  current = { ...current, ...patch };
  writeValueSync(STORED.mobileLayout, JSON.stringify(current));
  for (const fn of listeners) fn();
}
