import { useSyncExternalStore } from "react";

/**
 * The call page on the phone, of which there is one at most: whatever asks for a call while it is up (a link, a
 * notification, the bar, a ring) shows that call in it. Kept outside React, and light: the router reads it at each move.
 */

export type CallPageParams = { callId: string; answer?: string };

/** A page asked for that isn't there after this long never came: the next one asked for opens. */
const COMES_MS = 2_000;

let page: { show: (params: CallPageParams) => void } | null = null;
/**
 * Asked for, and not drawn yet: it opens on the last call asked for. `at` is null from before the app had screens to
 * open it on, however long these take (`callPageStarts`).
 */
let coming: { params: CallPageParams; at: number | null } | null = null;
/** It is wholly over the pages: not on its way up or down. */
let covers = false;
const listeners = new Set<() => void>();
const set = (up: typeof page, next: typeof coming) => {
  page = up;
  coming = next;
  covers &&= up !== null;
  for (const l of listeners) l();
};
const comes = () => (coming && (coming.at === null || Date.now() - coming.at < COMES_MS) ? coming : null);
/** From now on it has `COMES_MS` to come. Never came: whoever waits for it hears so. */
const awaits = (params: CallPageParams) => {
  set(page, { params, at: Date.now() });
  setTimeout(() => set(page, comes()), COMES_MS);
};

/** The call page is up, and shows another call when told. The function returned says it is gone. */
export function holdCallPage(show: (params: CallPageParams) => void): () => void {
  const mine = { show };
  const asked = comes();
  set(mine, null);
  if (asked) show(asked.params);
  return () => {
    if (page === mine) set(null, coming);
  };
}

/** The page is on its way out: the next call asked for opens one of its own. */
export const callPageCloses = () => set(null, null);

/** The page has come up whole. */
export function callPageCovers() {
  covers = page !== null;
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const isUp = () => page !== null || comes() !== null;
export const useCallPageUp = () => useSyncExternalStore(subscribe, isUp);
const isOver = () => covers;
export const useCallPageCovers = () => useSyncExternalStore(subscribe, isOver);

/**
 * Whether `href` is a call's, shown in the page that is up or on its way: the app's own, or the link the system opens it
 * with. Not taken, it opens the page. `starting`: the app is signed in and has no screens yet, where a screen opened
 * would bring a second app over the first. The link it starts with is drawn with them, any other call waits for them.
 */
export function callPageTakes(href: unknown, starting = false): boolean {
  const link = typeof href === "string" ? href : "";
  const id = /^(?:\/|[\w.-]+:\/\/\/?)call\/([^/?#]+)/.exec(link)?.[1];
  // Something else was asked for since: a page still on its way may never come.
  if (!id) {
    if (coming?.at !== null) coming = null;
    return false;
  }
  const params = { callId: decodeURIComponent(id), ...(/[?&]answer=1(?:&|$)/.test(link) ? { answer: "1" } : {}) };
  if (page) {
    page.show(params);
    return true;
  }
  const before = comes();
  if (starting || before?.at === null) set(null, { params, at: null });
  else awaits(params);
  return starting || before !== null;
}

/**
 * The app's screens are up, one of them a call's (`here`) or none: the call asked for before them that they don't bring,
 * to open now.
 */
export function callPageStarts(here: boolean): string | null {
  const asked = coming;
  if (asked?.at !== null) return null;
  if (here) {
    awaits(asked.params);
    return null;
  }
  set(page, null);
  const { callId, answer } = asked.params;
  return `/call/${encodeURIComponent(callId)}${answer ? "?answer=1" : ""}`;
}
