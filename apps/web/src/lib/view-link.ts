import { takeFragmentParam } from "./fragment";
import { STORAGE_KEYS, sessionStore } from "./storage";

let held: string | null = null;

/**
 * The token of an outside chat's link (`/v#t=…`, ADR 0187 §12): taken out of the address the first time, then the
 * same answer on every read until `forgetViewLinkToken`, from memory or, after a reload, from this tab's storage.
 * A read must never depend on the address still holding it: the router's history hears the address change, and the
 * update it starts can throw away the render that read it, so the page renders again with the address already clean.
 * `main.tsx` takes it before the router starts.
 */
export function viewLinkToken(): string | null {
  const fresh = takeFragmentParam("t");
  if (fresh) {
    held = fresh;
    sessionStore.set(STORAGE_KEYS.viewLink, fresh);
  }
  return held ?? sessionStore.get(STORAGE_KEYS.viewLink);
}

/** The server answered the token: a reload goes on with the session it gave, or with nothing. */
export function forgetViewLinkToken() {
  held = null;
  sessionStore.remove(STORAGE_KEYS.viewLink);
}
