import { useRef } from "react";

/**
 * How many times `value` changed since this part was first drawn. What a change animates, a list opening doesn't: 0
 * until something changes in front of the person, so a row costs no animated view and no style until then.
 */
export function useChanges(value: string | boolean): number {
  const seen = useRef({ value, changes: 0 });
  if (seen.current.value !== value) seen.current = { value, changes: seen.current.changes + 1 };
  return seen.current.changes;
}
