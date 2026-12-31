import type { Href } from "expo-router";
import { type Fold, foldInside } from "@/ui/window-shape";

/**
 * A large window in columns (ADR 0212): the app's places, which a phone shows whole, stand in a column on the left, and
 * what is opened from them, which a phone pushes over them, is the page beside it. Where there is no room for both (the
 * iPhone Duo open upright), the page has the whole window and the list comes over it from the left. Pure, so it is
 * tested without a phone.
 */

/** The column's narrowest and widest, a phone's own width, and its share of the window between the two. */
const LIST = { min: 320, max: 380, share: 0.4 } as const;
/** The page's least width with the list beside it: under this, the list comes over the page. */
const PAGE_MIN = 460;
/** The least either side keeps when the device folded like a book divides the window between them. */
const FOLDED = { list: 280, page: 320 } as const;
/** What stays of the page in sight beside a list over it, to tap on and go back to it. */
const LEAVES = 96;

export type ColumnsShape =
  /** A phone's window: one thing at a time. */
  | { kind: "one" }
  /** The page has the whole window, the list over it when it is asked for. */
  | { kind: "over"; list: number }
  /** Side by side, `gap` between them: a fold's, or none. */
  | { kind: "beside"; list: number; gap: number };

export type ColumnsKind = ColumnsShape["kind"];

/** The window as the columns read it: its size class, its width, its side insets and the fold that divides it now. */
export interface ColumnsWindow {
  wide: boolean;
  width: number;
  left: number;
  right: number;
  fold: Fold | null;
}

export function columnsOf({ wide, width, left, right, fold }: ColumnsWindow): ColumnsShape {
  if (!wide) return { kind: "one" };
  if (foldInside(width, fold)) {
    const page = width - fold.x - fold.width - right;
    if (fold.x - left >= FOLDED.list && page >= FOLDED.page) return { kind: "beside", list: fold.x, gap: fold.width };
  }
  const room = width - left - right;
  const list = Math.min(LIST.max, Math.max(LIST.min, Math.round(room * LIST.share)));
  if (room - list >= PAGE_MIN) return { kind: "beside", list: left + list, gap: 0 };
  return { kind: "over", list: Math.min(LIST.max, width - LEAVES) };
}

/** Where the page starts in the window with the list in sight. */
export const pageStart = (shape: ColumnsShape) => (shape.kind === "beside" ? shape.list + shape.gap : 0);

/** What takes the whole window while it is in front, with a way out of its own: no list beside it nor over it. */
const WHOLE: ReadonlySet<string> = new Set(["images", "slides-show/[id]", "usage-recap", "me/scan"]);
export const takesWindow = (route: string | undefined): boolean => route !== undefined && WHOLE.has(route);

/** What the columns hold now (`columns`, the store). */
export interface ColumnsNow {
  kind: ColumnsKind;
  /** The page right over the places, by its address (`routeAddress`) and its key in the stack; null: nothing open. */
  page: { address: string; key: string } | null;
  /** The screens opened over that page, by their keys. */
  above: readonly string[];
  /** The screen in front takes the whole window (a picture, a presentation): no list beside it nor over it. */
  whole: boolean;
  /** Side by side, whether the person keeps the list in sight: their own choice, kept on this phone. */
  shown: boolean;
  /** The list called over the page, where it has no room beside it. */
  over: boolean;
}

/** Whether the list is in sight: always with nothing open (it is all there is to pick from), else as it was left. */
export const listInSight = ({ kind, page, whole, shown, over }: ColumnsNow): boolean =>
  kind === "one" || (!whole && (page === null || (kind === "beside" ? shown : over)));

/** An address in words, whichever way it was given: a route's own name with its params in it. */
export function hrefWords(href: Href): string {
  if (typeof href === "string") return href;
  const params = new URLSearchParams();
  let path = href.pathname;
  for (const [name, value] of Object.entries(href.params ?? {})) {
    if (value === undefined || value === null) continue;
    const words = encodeURIComponent(String(value));
    if (path.includes(`[${name}]`)) path = path.replace(`[${name}]`, words);
    else params.append(name, String(value));
  }
  return params.size > 0 ? `${path}?${params}` : path;
}

/** The params of a page's address that say how it opens, never which page it is. */
const HOW = new Set(["still", "m", "end", "handoff"]);

/** An address without what only says how it opens (`HOW`), its params in order: two of one page are the same words. */
export function pageAddress(href: string): string {
  const [path = "", query = ""] = (href.split("#")[0] ?? "").split("?");
  const params = query
    .split("&")
    .filter((pair) => pair && !HOW.has(pair.split("=")[0] ?? ""))
    .sort();
  const clean = path.replace(/\/\([^/]*\)/g, "").replace(/\/index$/, "") || "/";
  return params.length > 0 ? `${clean}?${params.join("&")}` : clean;
}

/** Whether an address asks for more than its page: a message shown in it, its end, a request taken over. */
export const asksMore = (href: string): boolean =>
  (href.split("?")[1] ?? "").split("&").some((pair) => /^(m|end|handoff)=/.test(pair));

const steps = (path: string) => path.split("/").filter(Boolean);
/** Whether an address is one of a stack's own screens, by its routes' names (`chat/[channelId]`). */
export function isScreenOf(routeNames: readonly string[], href: string): boolean {
  const asked = steps(pageAddress(href).split("?")[0] ?? "");
  return routeNames.some((name) => {
    const route = steps(name.replace(/(^|\/)index$/, ""));
    return route.length === asked.length && route.every((step, i) => step.startsWith("[") || step === asked[i]);
  });
}

/** The address of a route of the main stack, as `pageAddress` writes it: `chat/[channelId]` is `/chat/<its id>`. */
export function routeAddress(route: { name: string; params?: object | undefined }): string {
  const params = { ...(route.params as Record<string, unknown> | undefined) };
  const path = route.name.replace(/\[(?:\.\.\.)?([^\]]+)\]/g, (_, name: string) => {
    const value = params[name];
    delete params[name];
    return Array.isArray(value) ? value.join("/") : String(value ?? "");
  });
  const query = Object.entries(params)
    .filter(([, value]) => typeof value === "string")
    .map(([name, value]) => `${name}=${value}`);
  return pageAddress(`/${path}${query.length > 0 ? `?${query.join("&")}` : ""}`);
}
