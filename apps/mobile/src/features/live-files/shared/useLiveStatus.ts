import { useEffect, useState } from "react";
import { liveStatusWord } from "../logic";
import type { LiveDoc } from "./useLiveDoc";

/** How long a dropped connection waits before the file says so (a quick reconnect says nothing). */
const OFFLINE_AFTER_MS = 1200;

/**
 * Of how a live file stands, only what the person must know: "Read-only", or a dropped connection ("No connection",
 * "… changes kept on this phone") once it lasts. Saved and saving go without saying, as in the system's own document
 * apps.
 */
export function useLiveStatus(live: LiveDoc) {
  const word = liveStatusWord(live);
  const down = word === "offline" || word === "offlineKept";
  // A short drop never flashes the warning.
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!down) {
      setLate(false);
      return;
    }
    const id = setTimeout(() => setLate(true), OFFLINE_AFTER_MS);
    return () => clearTimeout(id);
  }, [down]);
  return word === "readOnly" || (down && late) ? word : null;
}
