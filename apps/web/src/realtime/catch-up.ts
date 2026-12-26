import {
  type ApiClient,
  type CatchUpOptions,
  type ComputerSetup,
  catchUpWorkspace,
  isMessageList,
  keys,
  type Message,
  rememberWorkspace,
} from "@agenteschat/client";
import { askNow } from "@agenteschat/client/lib/ask-now";
import { serverBusy } from "@agenteschat/client/lib/busy-retry";
import { pageHidden } from "@agenteschat/ui/sight";
import type { Query, QueryClient } from "@tanstack/react-query";

/** What else is on screen reads again this long after the first reads, at random: everyone's tabs came back at once. */
export const REST_AFTER_MS = [5_000, 30_000] as const;
/** So many of them at a time: opening a conversation meanwhile never waits behind them. */
export const REST_AT_ONCE = 3;
/** The person came back to this tab, or its network did, this short a time before: a moment of its own, not everyone's. */
const OWN_MOMENT_MS = 60_000;

type Key = readonly unknown[];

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
 * open task's comments, a computer still being set up. The approvals come with the first-screen read; questions and
 * cards with their messages.
 */
const waitsOnSomeone = ({ queryKey: k, state }: Query) =>
  (k[2] === "notifications" && (k[3] === "waiting" || k[3] === "list")) ||
  (k[2] === "missions" &&
    (k[3] === "list" || (k[3] === "part" && ["decisions", "reviews", "joinRequests"].includes(k[5] as string)))) ||
  k[2] === "talk-asks" ||
  (k[2] === "browser" && k.includes("handoff")) ||
  (k[2] === "invitations" && k[3] === "join-requests") ||
  (k[2] === "calls" && k[3] === "live" && k.length === 4) ||
  (k[2] === "issues" && k[3] === "activity") ||
  (k[2] === "computer-setup" && (state.data as ComputerSetup | undefined)?.state !== "ready");

/**
 * What this tab reads again once its socket is back (`RealtimeConnection.onCatchUp`), as `catchUpWorkspace` has it,
 * with what a browser tab needs besides:
 * - its panels and pages stay in sight, so they can't wait to be shown again: they read `REST_AFTER_MS` later, a few
 *   at a time, or right after the first reads at a moment of the tab's own (`OWN_MOMENT_MS`), which nobody shares. What
 *   the person opens meanwhile reads as it mounts, and isn't read twice;
 * - after a short gap the conversation's news come with its new subscription (`useChannelRealtime`), so its page reads
 *   whole with the rest, for what is further up than they reach;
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
  let shownAt = Number.NEGATIVE_INFINITY;
  /** What was being read as the socket came back: it may have left before what it should tell. */
  let early = new WeakSet<Query>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** The reading of the rest under way. */
  let reading: symbol | null = null;
  /** The message lists that reading just got whole. */
  let came = new WeakSet<Query>();

  const counted = [keys.channels(orgId), keys.dms(orgId), keys.notificationCount(orgId)];
  const isCounted = (q: Query) =>
    counted.some((k) => k.length === q.queryKey.length && k.every((p, i) => p === q.queryKey[i]));

  const optionsFor = (full: boolean): Required<CatchUpOptions> => ({
    keep: ({ queryKey: k, state }) =>
      !(k[0] === "me" || (k[0] === "org" && k[1] === orgId)) ||
      // A version's bytes never change.
      (k[2] === "artifacts" && k[3] === "blob") ||
      (!full && (isUnheard(k) || (isCard(k) && state.dataUpdatedAt >= backAt))),
    now: (q, first) => waitsOnSomeone(q) || (first && (full || q.queryKey[0] === "me" || q.queryKey[2] === "threads")),
    rest: (queries) => {
      for (const q of queries) due.add(q);
    },
  });

  const offCache = qc.getQueryCache().subscribe((e) => {
    const success = e.type === "updated" && e.action.type === "success" ? e.action : null;
    if (success && !success.manual) came.add(e.query);
    // Read by then (the person opened it, an event asked), or gone.
    if (e.type === "removed" || (success && (!success.manual || isCard(e.query.queryKey)))) due.delete(e.query);
  });

  /** The reactions a list just read says, over what was heard before the read left. */
  const takeReactions = (list: readonly Message[], since: number) => {
    for (const m of list) {
      const key = keys.reactions(orgId, m.id);
      const known = qc.getQueryState(key);
      if (known?.data !== undefined && known.dataUpdatedAt < since) qc.setQueryData(key, m.reactions ?? []);
    }
  };

  /** Ends the wait for the rest, or its reading after what was already asked. */
  const halt = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    reading = null;
  };
  const readRest = async () => {
    halt();
    const mine = Symbol();
    reading = mine;
    while (reading === mine) {
      const batch = [...due].filter((q) => !hidden() || isCounted(q)).slice(0, REST_AT_ONCE);
      if (batch.length === 0) return halt();
      for (const q of batch) due.delete(q);
      // One joined on its way left before what was heard since: its reactions are older.
      const lists = batch.filter((q) => isMessageList(q.queryKey) && q.state.fetchStatus === "idle");
      came = new WeakSet();
      const since = Date.now();
      // Marked too: one closed meanwhile reads when it is shown next.
      await qc.invalidateQueries({ predicate: (q) => batch.includes(q) }, { cancelRefetch: false });
      // Not one whose read was cancelled (the conversation left, a message pinned): it holds what it had.
      for (const q of lists) if (came.has(q)) takeReactions(q.state.data as Message[], since);
    }
  };
  /** The rest, once: from now on, or after `first` at a moment of the tab's own, unless those take longer than the wait. */
  const plan = (first: Promise<unknown> = Promise.resolve()) => {
    halt();
    if (due.size === 0) return;
    const own = !hidden() && Date.now() - shownAt < OWN_MOMENT_MS;
    const [from, to] = restAfterMs;
    const wait = setTimeout(() => void readRest(), own ? from : from + Math.random() * (to - from));
    timer = wait;
    if (own) void first.then(() => timer === wait && void readRest());
  };

  /**
   * Reads on their way that this catch-up can't join: they left before the socket was back, or only wait for their next
   * try, up to half a minute away. One with nothing to show yet is asked now; the others end, and read in their turn.
   */
  const endOldReads = (keep: (q: Query) => boolean) => {
    const old = qc.getQueryCache().findAll({
      type: "active",
      fetchStatus: "fetching",
      predicate: (q) =>
        (q.state.fetchFailureCount > 0 && !serverBusy(q.state.fetchFailureReason)) || (early.has(q) && !keep(q)),
    });
    early = new WeakSet();
    const blank = old.filter((q) => q.state.data === undefined);
    void qc.cancelQueries({ predicate: (q) => old.includes(q) && !blank.includes(q) && !keep(q) });
    void askNow(qc, ...blank.map((q) => q.queryKey));
  };

  const run = (full: boolean) => {
    const options = optionsFor(full);
    if (hidden()) {
      owed = owed || full;
      void qc.invalidateQueries({ refetchType: "none", predicate: (q) => !options.keep(q) });
      for (const q of qc.getQueryCache().findAll({ type: "active", predicate: isCounted })) due.add(q);
      return plan();
    }
    owed = null;
    // Reactions heard live may be stale now: the refetched message lists carry them again.
    if (full) qc.removeQueries({ queryKey: ["org", orgId, "reactions"] });
    endOldReads(options.keep);
    // What an earlier gap still owes stays due: a short gap after a long one reads less, and must not drop it.
    plan(catchUpWorkspace(qc, full, options));
  };

  return {
    /** The socket is open again: what is read from now on misses nothing. */
    back: () => {
      backAt = Date.now();
      early = new WeakSet(qc.getQueryCache().findAll({ fetchStatus: "fetching" }));
    },
    run,
    /** The tab shows again, or its network is back. */
    shown: () => {
      if (hidden()) return;
      shownAt = Date.now();
      if (owed !== null) run(owed);
      else if (reading === null) plan();
    },
    stop: () => {
      halt();
      due.clear();
      offCache();
    },
  };
}
