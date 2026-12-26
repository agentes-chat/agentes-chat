import {
  type ApiClient,
  type CatchUpOptions,
  catchUpWorkspace,
  keys,
  type Message,
  rememberWorkspace,
} from "@agenteschat/client";
import { pageHidden } from "@agenteschat/ui/sight";
import type { Query, QueryClient } from "@tanstack/react-query";

/** What else is on screen reads again this long after the first reads, at random: everyone's tabs came back at once. */
export const REST_AFTER_MS = [5_000, 30_000] as const;
/** So many of them at a time: opening a conversation meanwhile never waits behind them. */
export const REST_AT_ONCE = 3;

type Key = readonly unknown[];

const isMessageList = (k: Key) => k[2] === "channel" && (k[4] === "messages" || k[4] === "thread");
/** A card's own state, which a page of messages brings whole (`seedCards`), as its events do. */
const isCard = (k: Key) =>
  k[2] === "choices" ||
  k[2] === "polls" ||
  k[2] === "blocks" ||
  (k[2] === "artifacts" && k[3] === "one") ||
  (k[2] === "approvals" && k.length === 4);
/** What no live event changes, so a short gap hid no change of it: a tab that kept its socket reads none of it either. */
const UNHEARD = new Set<unknown>([
  "sidebar-items",
  "sidebar-order",
  "sidebar-tool-order",
  "credentials",
  "access",
  "usage",
  "mail",
  "databases",
]);
const isUnheard = (k: Key) => UNHEARD.has(k[2]) || (k[2] === "calls" && k[3] === "available");
/**
 * What may hold something a person must act on or answers right away: the inbox and what waits on them, missions to
 * decide, asks to talk to an agent, an agent asking for help on its screen, requests to join, a live call to join, the
 * open task's comments. The approvals come with the first-screen read; questions and cards with their messages.
 */
const waitsOnSomeone = (k: Key) =>
  (k[2] === "notifications" && (k[3] === "waiting" || k[3] === "list")) ||
  (k[2] === "missions" &&
    (k[3] === "list" || (k[3] === "part" && ["decisions", "reviews", "joinRequests"].includes(k[5] as string)))) ||
  k[2] === "talk-asks" ||
  (k[2] === "browser" && k.includes("handoff")) ||
  (k[2] === "invitations" && k[3] === "join-requests") ||
  (k[2] === "calls" && k[3] === "live" && k.length === 4) ||
  (k[2] === "issues" && k[3] === "activity");

/**
 * What this tab reads again once its socket is back (`RealtimeConnection.onCatchUp`), as `catchUpWorkspace` has it,
 * with what a browser tab needs besides:
 * - its panels and pages stay in sight, so they can't wait to be shown again: they read `REST_AFTER_MS` later, a few
 *   at a time. What the person opens meanwhile reads as it mounts, and isn't read twice;
 * - after a short gap the conversation's news come with its new subscription (`useChannelRealtime`), so its page reads
 *   whole with the rest, for what those news don't tell (an edit or a reaction further up);
 * - a hidden tab reads only what its title and the app's badge count, late too, and the rest once it shows again.
 */
export function createCatchUp(
  qc: QueryClient,
  api: ApiClient,
  orgId: string,
  {
    restAfterMs = REST_AFTER_MS,
    hidden = pageHidden,
  }: { restAfterMs?: readonly [number, number]; hidden?: () => boolean } = {},
) {
  rememberWorkspace(qc, api, orgId);
  /** Shown and still to read again. Not the cache's marks: an event's patch clears those without a read. */
  const due = new Set<Query>();
  /** A catch-up that waits for the tab to show, and whether anything cached may be old. */
  let owed: boolean | null = null;
  let backAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let reading = false;

  const counted = [keys.channels(orgId), keys.dms(orgId), keys.notificationCount(orgId)];
  const isCounted = (q: Query) =>
    counted.some((k) => k.length === q.queryKey.length && k.every((p, i) => p === q.queryKey[i]));

  const optionsFor = (full: boolean): Required<CatchUpOptions> => ({
    keep: ({ queryKey: k, state }) =>
      !(k[0] === "me" || (k[0] === "org" && k[1] === orgId)) ||
      // A version's bytes never change.
      (k[2] === "artifacts" && k[3] === "blob") ||
      (!full && (isUnheard(k) || (isCard(k) && state.dataUpdatedAt >= backAt))),
    now: ({ queryKey: k }, first) => waitsOnSomeone(k) || (first && (full || k[2] === "threads")),
    rest: (queries) => {
      for (const q of queries) due.add(q);
    },
  });

  const offCache = qc.getQueryCache().subscribe((e) => {
    if (due.size === 0) return;
    // Read by then (the person opened it, an event asked), or gone.
    const read = e.type === "updated" && e.action.type === "success" && (!e.action.manual || isCard(e.query.queryKey));
    if (read || e.type === "removed") due.delete(e.query);
  });

  /** The reactions a list just read says, over what was heard before the read left. */
  const takeReactions = (list: readonly Message[], since: number) => {
    for (const m of list) {
      const key = keys.reactions(orgId, m.id);
      const known = qc.getQueryState(key);
      if (known?.data !== undefined && known.dataUpdatedAt < since) qc.setQueryData(key, m.reactions ?? []);
    }
  };

  const readRest = async () => {
    timer = null;
    reading = true;
    for (;;) {
      const batch = [...due].filter((q) => !hidden() || isCounted(q)).slice(0, REST_AT_ONCE);
      if (batch.length === 0) break;
      for (const q of batch) due.delete(q);
      const since = Date.now();
      // Marked too: one closed meanwhile reads when it is shown next.
      await qc.invalidateQueries({ predicate: (q) => batch.includes(q) }, { cancelRefetch: false });
      for (const q of batch)
        if (isMessageList(q.queryKey) && q.state.status === "success") takeReactions(q.state.data as Message[], since);
    }
    reading = false;
  };
  const plan = () => {
    if (timer !== null || reading || due.size === 0) return;
    const [from, to] = restAfterMs;
    timer = setTimeout(() => void readRest(), from + Math.random() * (to - from));
  };

  const run = (full: boolean) => {
    due.clear();
    const options = optionsFor(full);
    if (hidden()) {
      owed = owed || full;
      void qc.invalidateQueries({ refetchType: "none", predicate: (q) => !options.keep(q) });
      for (const q of qc.getQueryCache().findAll({ type: "active", predicate: isCounted })) due.add(q);
    } else {
      owed = null;
      // Reactions heard live may be stale now: the refetched message lists carry them again.
      if (full) qc.removeQueries({ queryKey: ["org", orgId, "reactions"] });
      void catchUpWorkspace(qc, full, options);
    }
    plan();
  };

  return {
    /** The socket is open again: what is read from now on misses nothing. */
    back: () => {
      backAt = Date.now();
    },
    run,
    /** The tab shows again. */
    shown: () => {
      if (hidden()) return;
      if (owed === null) return plan();
      if (timer !== null) clearTimeout(timer);
      timer = null;
      run(owed);
    },
    stop: () => {
      if (timer !== null) clearTimeout(timer);
      due.clear();
      offCache();
    },
  };
}
