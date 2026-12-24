import { createContext, type ReactNode, useContext } from "react";

/**
 * A tray (ADR 0337): one sheet, whose pages take each other's place. What opens from inside it is its next page, with
 * a way back before its title, never a second sheet over it. Its head stands still over what scrolls, and is told from
 * inside the page (`SheetTitle`), so a page names itself wherever it is shown.
 */

/** What leads a page: what it is about, whose or what it is, and what can be done from there. */
export interface TrayHead {
  title?: string | undefined;
  /** A quieter line under it. */
  subtitle?: string | undefined;
  /** A face, a logo or a small picture before it, 44 tall at most. */
  leading?: ReactNode;
  /** Who it is from, at a name's size: the page leads with a title of its own under it (a request, an email). */
  from?: boolean | undefined;
  /** Why, behind an ⓘ ("About <title>"). */
  hint?: string | undefined;
  /** Round buttons at the end, before the ×. */
  trailing?: ReactNode;
  /** What stays with the head under the title: the search field over the list it filters. */
  under?: ReactNode;
  /** What a screen reader says for the title and its line, when it is more than their words. */
  label?: string | undefined;
  /** The ×, instead of closing the tray. */
  onClose?: (() => void) | undefined;
  /** The ‹, instead of the tray's own page before. */
  onBack?: (() => void) | undefined;
}

/** Where a page says something the sheet draws for it (its head, its foot), and the sheet hears it. */
export interface Slot<T> {
  get: () => T | null;
  /** As its owner has it now, or nothing: only the owner that said it last takes it away. */
  set: (owner: string, value: T | null) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createSlot<T>(): Slot<T> {
  let now: { owner: string; value: T } | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => now?.value ?? null,
    set(owner, value) {
      if (value === null && now?.owner !== owner) return;
      now = value === null ? null : { owner, value };
      for (const l of listeners) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** What a page has the sheet pin for it: its head over what scrolls, its last word (one or two buttons) under it. */
export interface TraySlots {
  head: Slot<TrayHead>;
  foot: Slot<ReactNode>;
}

const createSlots = (): TraySlots => ({ head: createSlot(), foot: createSlot() });

/** A page over the first one. */
export interface TrayPage {
  key: string;
  content: ReactNode;
  slots: TraySlots;
}

export interface Tray {
  /** The first page's. */
  slots: TraySlots;
  /** The pages over the first, the one in view last. */
  pages: () => readonly TrayPage[];
  /** `gone`: once, when that page is left, whichever way. */
  push: (content: ReactNode, gone?: () => void) => void;
  /** The page before. False on the first one: there is nothing to go back to. */
  back: () => boolean;
  /** The first page again (the sheet starts over, or is gone from the screen). */
  clear: () => void;
  subscribe: (listener: () => void) => () => void;
}

let made = 0;

export function createTray(): Tray {
  let pages: readonly TrayPage[] = [];
  const leaves = new Map<string, () => void>();
  const listeners = new Set<() => void>();
  const keep = (next: readonly TrayPage[]) => {
    const left = pages.slice(next.length);
    pages = next;
    for (const l of listeners) l();
    for (const page of left.reverse()) {
      const gone = leaves.get(page.key);
      leaves.delete(page.key);
      gone?.();
    }
  };
  return {
    slots: createSlots(),
    pages: () => pages,
    push(content, gone) {
      const key = `page-${++made}`;
      if (gone) leaves.set(key, gone);
      keep([...pages, { key, content, slots: createSlots() }]);
    },
    back() {
      if (pages.length === 0) return false;
      keep(pages.slice(0, -1));
      return true;
    },
    clear() {
      if (pages.length > 0) keep([]);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The trays on the screen, the one in front last. */
const up: { tray: Tray; leaving: () => boolean }[] = [];

/** A tray is up. Returns what takes it off. `leaving`: it was told to close, and takes no more pages. */
export function trayUp(tray: Tray, leaving: () => boolean): () => void {
  const one = { tray, leaving };
  up.push(one);
  return () => {
    const at = up.indexOf(one);
    if (at >= 0) up.splice(at, 1);
  };
}

/** The tray in front, for what opens from anywhere (a choice, a menu of actions) to be its next page. */
export const trayInFront = (): Tray | null => up.findLast((one) => !one.leaving())?.tray ?? null;

/** The page's own slots: none outside a sheet, where a head and a foot are drawn where they are written. */
export const TraySlotsContext = createContext<TraySlots | null>(null);

/** The ways out of the sheet something stands in, its × and its ‹, and on to its next page. */
export interface SheetWay {
  close?: (() => void) | undefined;
  back?: (() => void) | undefined;
  /** `gone`: once, when that page is left, whichever way. */
  push?: ((content: ReactNode, gone?: () => void) => void) | undefined;
}

export const SheetWayContext = createContext<SheetWay>({});

export const useSheetWay = (): SheetWay => useContext(SheetWayContext);
