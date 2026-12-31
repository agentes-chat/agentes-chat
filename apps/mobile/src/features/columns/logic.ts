import type { Href } from "expo-router";
import { type Fold, foldInside } from "@/ui/window-shape";

/**
 * A large window in columns (ADR 0212): the app's places, which a phone shows whole, and what is opened from them, which
 * a phone pushes over them, side by side for as long as something is open. A divider between the two is the person's to
 * drag: the list wider or narrower, put away, or the page closed. Pure, so it is tested without a phone.
 */

/** The list's column: the least its names read in, the most it takes, and its share until it is given a width. */
const LIST = { least: 264, usual: 380, most: 470, share: 0.42 } as const;
/** The page's least width for a list that is always a column: under this the window parts only as something opens. */
const PAGE_MIN = 460;
/** What a list made wider leaves the page, about a phone's own width. */
const PAGE_KEEPS = 368;
/** The least either side keeps when the device folded like a book divides the window between them. */
const FOLDED = { list: 280, page: 320 } as const;

/** How the two share the window, in its own points: the list's width as it comes, its least and most, and the fold. */
export interface Parted {
  /**
   * `beside`: room for both, always: with nothing open the list is a column already, and what the place has to show
   * stands where the page comes. `parts`: the place has the whole window until something is opened in it.
   */
  kind: "beside" | "parts";
  list: number;
  least: number;
  most: number;
  /** Between the two: a fold's, or none. */
  gap: number;
}
export type ColumnsShape = /** A phone's window: one thing at a time. */ { kind: "one" } | Parted;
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
    if (fold.x - left >= FOLDED.list && page >= FOLDED.page)
      return { kind: "beside", list: fold.x, least: fold.x, most: fold.x, gap: fold.width };
  }
  const room = width - left - right;
  const most = Math.max(LIST.least, Math.min(LIST.most, room - PAGE_KEEPS));
  const list = Math.max(LIST.least, Math.min(LIST.usual, most, Math.round(room * LIST.share)));
  const kind = room - list >= PAGE_MIN ? "beside" : "parts";
  return { kind, list: left + list, least: left + LIST.least, most: left + most, gap: 0 };
}

/** Whether the divider is the person's to drag: at a fold it stands there. */
export const drags = (shape: ColumnsShape): shape is Parted => shape.kind !== "one" && shape.least < shape.most;

/**
 * Where the page starts and how wide the list is, in a window that wide. `size`: the width given to the list beside a
 * page, null until then, 0 for a list put away: the page has the whole window, as one shown `whole` does. The page's
 * side is its own before there is one, for what opens next.
 */
export function standsOf(
  shape: ColumnsShape,
  width: number,
  { size, open, whole }: { size: number | null; open: boolean; whole: boolean },
): { start: number; list: number } {
  if (shape.kind === "one") return { start: 0, list: 0 };
  const away = size === 0 && drags(shape);
  const column = Math.max(shape.least, Math.min(shape.most, size || shape.list));
  return {
    start: whole || away ? 0 : column + shape.gap,
    list: shape.kind === "parts" && (!open || away) ? width : column,
  };
}

/** How wide the list is with the divider at `x`: a column at the least, and past its most only on its way to being all. */
export function listAt({ kind, least, most }: Parted, x: number): number {
  "worklet";
  return Math.max(least, kind === "beside" ? Math.min(most, x) : x);
}

/** Past the list's most, how much further the page goes before it closes, less than half of what is left. */
const EARLY = 40;

/** What letting go of the divider at `x` comes to: a list that wide, one put away (0) or the page closed (null). */
export function landsAt({ least, most }: Pick<Parted, "least" | "most">, width: number, x: number): number | null {
  "worklet";
  if (x > (most + width) / 2 - EARLY) return null;
  if (x < least / 2) return 0;
  return Math.max(least, Math.min(most, x));
}

/** What takes the whole window while it is in front, with a way out of its own: no list beside it. */
const WHOLE: ReadonlySet<string> = new Set(["images", "slides-show/[id]", "usage-recap", "me/scan"]);
export const takesWindow = (route: string | undefined): boolean => route !== undefined && WHOLE.has(route);
/** The same of an address: it opens over what is there, and takes no page's place. */
export const opensWhole = (href: string): boolean => isScreenOf([...WHOLE], href);

/** What the columns hold now (`columns`, the store). */
export interface ColumnsNow {
  kind: ColumnsKind;
  /** The page right over the places, by its address (`routeAddress`) and its key in the stack; null: nothing open. */
  page: { address: string; key: string } | null;
  /** The screens opened over that page, by their keys. */
  above: readonly string[];
  /** The screen in front takes the whole window (a picture, a presentation): no list beside it. */
  whole: boolean;
  /** The page on its way out, by its key: the places are coming back whole under it. */
  leaving: string | null;
  /** The divider is under a finger, or took the page away: the page goes with it, with no slide of the system's. */
  carried: boolean;
  /** How wide the person keeps the list beside a page, by how the window parts; kept on this phone. */
  sizes: ListSizes;
}
export type ListSizes = Readonly<Partial<Record<Parted["kind"], number>>>;

/** The width kept for the list in a window of that kind; null: none given yet. */
export const sizeIn = (sizes: ListSizes, kind: ColumnsKind): number | null =>
  kind === "one" ? null : (sizes[kind] ?? null);

/** Whether a page is open, and not on its way out. */
export const isOpen = ({ page, leaving }: Pick<ColumnsNow, "page" | "leaving">): boolean =>
  page !== null && page.key !== leaving;

/** Whether the list is in sight: always with nothing open, else unless it was put away or something is shown whole. */
export const listInSight = (now: ColumnsNow): boolean =>
  now.kind === "one" || (!now.whole && (!isOpen(now) || sizeIn(now.sizes, now.kind) !== 0));

/** The widths as this phone kept them; anything else it finds there is none. */
export function readSizes(kept: string | null): ListSizes {
  try {
    const { beside, parts } = JSON.parse(kept ?? "{}") as Record<string, unknown>;
    const size = (kind: string, of: unknown) => (typeof of === "number" && of >= 0 ? { [kind]: of } : {});
    return { ...size("beside", beside), ...size("parts", parts) };
  } catch {
    return {};
  }
}

/**
 * Whether a phone with that screen can ever hold two columns. An ordinary iPhone, much taller than it is wide, never
 * does: its stack is drawn with no view of ours around it. A Duo's two displays and a tablet are closer to a square, and
 * an Android phone may open into a large one.
 */
export const canPart = (os: string, { width, height }: { width: number; height: number }): boolean =>
  os !== "ios" || Math.max(width, height) < 1.7 * Math.min(width, height);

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
