import type { Href } from "expo-router";
import { useSyncExternalStore } from "react";
import { readValueSync, STORED, writeValue } from "@/lib/storage";
import {
  type ColumnsKind,
  type ColumnsNow,
  hrefWords,
  isScreenOf,
  listInSight,
  pageAddress,
  readSizes,
} from "./logic";

let now: ColumnsNow = { kind: "one", page: null, above: [], whole: false, sizes: {} };
let read = false;
const listeners = new Set<() => void>();

function set(next: Partial<ColumnsNow>) {
  const keys = Object.keys(next) as (keyof ColumnsNow)[];
  if (keys.every((key) => Object.is(now[key], next[key]))) return;
  now = { ...now, ...next };
  for (const hear of [...listeners]) hear();
}

/** Where the finger last came down, on the list or on the page: what opens next is that side's. */
let finger: "list" | "page" = "page";
/** Who asked to be told as the finger comes down on the page (`onPage`). */
const pageHeard = new Set<() => void>();
/** The main stack, as far as whoever opens something from the list asks. */
interface MainStack {
  isFocused(): boolean;
  getState(): { routeNames: readonly string[] } | undefined;
}
let stack: MainStack | null = null;
/** Closes the page beside the list, sliding away (`Columns`). */
let closes: (() => void) | null = null;

/** What the window's columns are now (`Columns`), for what opens a page, draws a row or puts the list away. */
export const columns = {
  get: () => now,
  subscribe(hear: () => void) {
    listeners.add(hear);
    return () => void listeners.delete(hear);
  },
  /** The window's own, told by `Columns`. */
  window(kind: ColumnsKind) {
    if (!read) {
      read = true;
      set({ sizes: readSizes(readValueSync(STORED.listColumn)) });
    }
    set({ kind });
  },
  /** What the stack holds over the places, told by `Columns` before the frame that shows it. */
  opened({ page, above, whole }: Pick<ColumnsNow, "page" | "above" | "whole">) {
    const samePage = page?.key === now.page?.key && page?.address === now.page?.address;
    const sameAbove = above.length === now.above.length && above.every((key, i) => key === now.above[i]);
    set({ page: samePage ? now.page : page, above: sameAbove ? now.above : above, whole });
  },
  stands(on: MainStack, close: () => void) {
    stack = on;
    closes = close;
    return () => {
      if (stack === on) stack = null;
      if (closes === close) closes = null;
    };
  },
  inSight: () => listInSight(now),
  /** The list beside the page that wide from now on, in a window like this one; 0 puts it away. */
  resize(size: number) {
    if (now.kind === "one" || now.sizes[now.kind] === size) return;
    set({ sizes: { ...now.sizes, [now.kind]: size } });
    void writeValue(STORED.listColumn, JSON.stringify(now.sizes));
  },
  /** The page goes, and what stands over it: the window is the places' again. */
  close: () => closes?.(),
  touched(side: "list" | "page") {
    finger = side;
    if (side === "page") for (const hear of [...pageHeard]) hear();
  },
  /** Told as the finger comes down on the page: what was opened in the list for a moment (its menu, "New") is over. */
  onPage(hear: () => void) {
    pageHeard.add(hear);
    return () => void pageHeard.delete(hear);
  },
  /** Whether what opens now was asked for in the list, with a page beside it or under it to open in. */
  fromList: () => now.kind !== "one" && finger === "list",
  /**
   * Whether that address opens in the page's place: one of the stack's own screens, with nothing standing over it. A
   * sheet comes over the page, and closes before what it opens.
   */
  takes: (href: string) => stack?.isFocused() === true && isScreenOf(stack.getState()?.routeNames ?? [], href),
  /**
   * Whether the screen `key` is the page right over the places, which the list stands beside and nothing goes back
   * from. One the stack is only now bringing is, with nothing open yet or picked in the list.
   */
  isPage(key: string | undefined): boolean {
    if (now.kind === "one" || key === undefined) return false;
    if (now.page?.key === key) return true;
    return !now.above.includes(key) && (now.page === null || finger === "list");
  },
};

/** What of the columns a part reads: drawn again only as that changes. */
export function useColumns<T>(select: (now: ColumnsNow) => T): T {
  const get = () => select(now);
  return useSyncExternalStore(columns.subscribe, get, get);
}

/** Whether the list is in sight. */
export const useListInSight = () => useColumns(listInSight);

/** Whether the page open beside the list is what `href` opens: its row stays lit. Never on a phone. */
export const useOpenBeside = (href: Href | null): boolean =>
  useColumns((n) => n.page !== null && n.kind !== "one" && isAt(n.page.address, href));
const isAt = (address: string, href: Href | null) => href !== null && address === pageAddress(hrefWords(href));

/** The address of the page open beside the list; null with none, and on a phone. */
export const useOpenPage = (): string | null =>
  useColumns((n) => (n.kind === "one" ? null : (n.page?.address ?? null)));

/** The conversation open beside the list, by its channel. */
export const useOpenChat = (): string | null => /^\/chat\/([^/?]+)/.exec(useOpenPage() ?? "")?.[1] ?? null;
