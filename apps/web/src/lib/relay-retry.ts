import { sessionStore } from "./storage";

const KEY = "agentes.signInLeft";
/** As long as the sign-in's state lives on the server. */
const FRESH_MS = 10 * 60_000;

/** A sign-in this tab left for at a server's own page: its address, its name, and the catalog entry it was. */
export interface SignInLeft {
  serverUrl: string;
  name: string;
  defId?: string;
}

/** Kept before leaving: if the person comes back without connecting, it may have refused our return address. */
export function rememberSignIn(left: SignInLeft) {
  sessionStore.set(KEY, JSON.stringify({ ...left, at: Date.now() }));
}

/**
 * The sign-in this tab left for and came back from unfinished, once (taken out as it is read); none once the server
 * said how it ended (`connected`, `connector_error` in the address) or after the state's 10 minutes.
 */
export function takeUnfinishedSignIn(search: string, now = Date.now()): SignInLeft | null {
  const raw = sessionStore.get(KEY);
  sessionStore.remove(KEY);
  const back = new URLSearchParams(search);
  if (!raw || back.has("connected") || back.has("connector_error")) return null;
  try {
    const left = JSON.parse(raw) as Partial<SignInLeft> & { at?: number };
    if (typeof left.serverUrl !== "string" || typeof left.name !== "string" || typeof left.at !== "number") return null;
    if (now - left.at > FRESH_MS) return null;
    return { serverUrl: left.serverUrl, name: left.name, ...(left.defId ? { defId: left.defId } : {}) };
  } catch {
    return null;
  }
}
