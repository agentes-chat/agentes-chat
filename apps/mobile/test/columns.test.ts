import { describe, expect, test } from "bun:test";
import {
  asksMore,
  type ColumnsNow,
  columnsOf,
  listInSight,
  pageAddress,
  routeAddress,
} from "../src/features/columns/logic";
import { readableSide } from "../src/ui/readable";
import { foldInside } from "../src/ui/window-shape";

/** A window with nothing at its sides and no fold dividing it. */
const window = { wide: true, left: 0, right: 0, fold: null };

describe("a large window in columns (ADR 0212)", () => {
  test("a phone's window shows one thing at a time, the iPhone Duo's outer screen too", () => {
    expect(columnsOf({ ...window, wide: false, width: 466 })).toEqual({ kind: "one" });
  });

  test("the iPhone Duo open upright gives the page the whole window: the list comes over it, the page still in sight", () => {
    const shape = columnsOf({ ...window, width: 669 });
    expect(shape.kind).toBe("over");
    if (shape.kind !== "over") return;
    expect(669 - shape.list).toBeGreaterThanOrEqual(96);
    expect(shape.list).toBeGreaterThanOrEqual(320);
  });

  test("on its side both fit, and so on a tablet: the list a phone's width at most, the page the rest", () => {
    expect(columnsOf({ ...window, width: 951 })).toEqual({ kind: "beside", list: 380, gap: 0 });
    expect(columnsOf({ ...window, width: 1366 })).toEqual({ kind: "beside", list: 380, gap: 0 });
    // Narrower, the list gives way before the page does.
    expect(columnsOf({ ...window, width: 820 })).toEqual({ kind: "beside", list: 328, gap: 0 });
  });

  test("what the system keeps at the window's sides is no room for either: the list's column goes under it", () => {
    expect(columnsOf({ ...window, width: 951, left: 72 })).toEqual({ kind: "beside", list: 72 + 352, gap: 0 });
    expect(columnsOf({ ...window, width: 951, right: 72 })).toEqual({ kind: "beside", list: 352, gap: 0 });
  });

  test("folded like a book, each side has its own half and nothing sits in the fold", () => {
    const fold = { x: 452, width: 48 };
    expect(columnsOf({ ...window, width: 951, fold })).toEqual({ kind: "beside", list: 452, gap: 48 });
    // A fold with no room for both beside it divides nothing: the columns stand as they do flat.
    expect(columnsOf({ ...window, width: 669, fold: { x: 310, width: 48 } }).kind).toBe("over");
    expect(foldInside(951, { x: 0, width: 48 })).toBe(false);
    expect(foldInside(951, { x: 903, width: 48 })).toBe(false);
  });

  const now = (over: Partial<ColumnsNow>): ColumnsNow => ({
    kind: "beside",
    page: { address: "/chat/c1", key: "k1" },
    above: [],
    whole: false,
    shown: true,
    over: false,
    ...over,
  });

  test("the list is in sight as it was left, always with nothing open, and never beside a picture shown whole", () => {
    expect(listInSight(now({}))).toBe(true);
    expect(listInSight(now({ shown: false }))).toBe(false);
    expect(listInSight(now({ kind: "over" }))).toBe(false);
    expect(listInSight(now({ kind: "over", over: true }))).toBe(true);
    for (const kind of ["beside", "over"] as const) {
      expect(listInSight(now({ kind, page: null, shown: false }))).toBe(true);
      expect(listInSight(now({ kind, whole: true, over: true }))).toBe(false);
    }
    expect(listInSight(now({ kind: "one", shown: false }))).toBe(true);
  });
});

describe("the page beside the list, by its address", () => {
  test("a route of the stack and the address that opened it are the same page, whatever says how it opened", () => {
    const chat = routeAddress({ name: "chat/[channelId]", params: { channelId: "c1", still: "1" } });
    expect(chat).toBe(pageAddress("/chat/c1"));
    expect(chat).toBe(pageAddress("/chat/c1?m=msg-9"));
    const thread = routeAddress({ name: "chat/[channelId]", params: { thread: "t1", channelId: "c1", end: "1" } });
    expect(thread).toBe(pageAddress("/chat/c1?thread=t1"));
    expect(thread).not.toBe(chat);
    expect(routeAddress({ name: "settings/index" })).toBe(pageAddress("/settings"));
  });

  test("an address that asks for a message goes there, though its page is the one open", () => {
    expect(asksMore("/chat/c1")).toBe(false);
    expect(asksMore("/chat/c1?thread=t1")).toBe(false);
    expect(asksMore("/chat/c1?thread=t1&m=msg-9")).toBe(true);
    expect(asksMore("/chat/c1?end=1")).toBe(true);
  });
});

test("a page's content keeps to a readable width, centred, on a large screen; a phone's has none to spare", () => {
  expect(readableSide(430)).toBe(0);
  expect(readableSide(1024)).toBe(152);
  expect(readableSide(1366)).toBe(323);
});
