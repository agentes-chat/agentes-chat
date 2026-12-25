import { useEffect, useState } from "react";

const ESC_AGAIN_MS = 2000;

/**
 * Esc that stops work only on its second press in two seconds. `press` arms on the first and answers true on the
 * second; `key` is what would stop (a run), so a press meant for one never stops the next.
 */
export function useEscAgain(key: string | undefined) {
  const [at, setAt] = useState<string>();
  useEffect(() => {
    if (!at) return;
    const timer = setTimeout(() => setAt(undefined), ESC_AGAIN_MS);
    return () => clearTimeout(timer);
  }, [at]);
  const armed = key !== undefined && at === key;
  return {
    armed,
    press: () => {
      setAt(armed ? undefined : key);
      return armed;
    },
  };
}
