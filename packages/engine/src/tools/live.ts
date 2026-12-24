import type { LiveInput } from "./types";

/** A call's input as it comes: each `write` is all there is of it so far. */
export function liveInput(input: Record<string, unknown>) {
  let now = { input, open: true };
  let wake: (() => void)[] = [];
  return {
    get input() {
      return now.input;
    },
    get open() {
      return now.open;
    },
    changed: () => new Promise<void>((resolve) => wake.push(resolve)),
    write(input: Record<string, unknown>, open: boolean) {
      now = { input, open };
      const woken = wake;
      wake = [];
      for (const go of woken) go();
    },
  } satisfies LiveInput & { write: unknown };
}
