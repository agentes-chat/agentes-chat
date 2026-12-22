import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { cleanup } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";
import { styleOf, windowSize, withStyles } from "./styles";

let undo: (() => void)[] = [];
afterEach(() => {
  cleanup();
  for (const u of undo) u();
  undo = [];
});

/** The page at `path` with the app's styles; `at` gives the window a size for what it reads. */
const go = async (path: string) => {
  undo.push(withStyles("apps/web/src/layout.css", "apps/web/src/over-pages.css", "apps/web/src/pages/issues.css"));
  await renderApp(`/org/${ORG_ID}/${path}`, { api: createFakeApi(seedState()) });
  await settle(8);
  return function at<T>(width: number, height: number, look: () => T) {
    const back = windowSize(width, height);
    try {
      return look();
    } finally {
      back();
    }
  };
};
const el = (selector: string) => document.querySelector(selector) as HTMLElement;
const scrolls = (e: Element, axis: "x" | "y") => /^(auto|scroll)$/.test(styleOf(e, `overflow-${axis}`));

test("a list beside what it opens: each column scrolls on its own; in a narrow window they stack, in a short one the page scrolls", async () => {
  const at = await go("settings");
  const split = el(".settings.page-split");
  const columns = [...split.children];
  expect(columns.length).toBeGreaterThan(1);
  const main = el(".shell__main");
  expect(main.hasAttribute("data-has-split")).toBe(true);
  const look = () => ({
    columns: columns.map((c) => scrolls(c, "y")),
    page: scrolls(main, "y"),
    stacked: styleOf(split, "flex-direction") === "column",
  });
  const each = (is: boolean) => columns.map(() => is);
  // The page scrolls too, for when what is above the columns leaves them under half of it.
  expect(at(1280, 900, look)).toEqual({ columns: each(true), page: true, stacked: false });
  expect(at(1280, 500, look)).toEqual({ columns: each(false), page: true, stacked: false });
  expect(at(800, 900, look)).toEqual({ columns: each(false), page: true, stacked: true });
  // Squeezed, a column keeps a height instead of closing up.
  expect(at(1280, 900, () => columns.map((c) => /^(|0|0px|auto)$/.test(styleOf(c, "min-height"))))).toEqual(
    each(false),
  );
});

test("the task board fills the window: sideways the board scrolls, up and down each column's cards; in a small window the page does", async () => {
  const at = await go("issues");
  const board = el(".issues-boardwrap");
  const cards = [...document.querySelectorAll(".issues-col:not(.is-folded) > .issues-col__cards")];
  expect(cards.length).toBeGreaterThan(1);
  // Under the page's head by the same rule as the list-and-detail pages.
  expect(board.closest(".page-split")).not.toBeNull();
  const look = () => ({
    board: scrolls(board, "x"),
    bar: styleOf(board, "scrollbar-width") !== "none",
    cards: cards.map((c) => scrolls(c, "y")),
  });
  const each = (is: boolean) => cards.map(() => is);
  expect(at(1280, 900, look)).toEqual({ board: true, bar: true, cards: each(true) });
  // The cards scroll only while their column is held to the board's height and lets them shrink in it.
  const held = at(1280, 900, () => [
    styleOf(el(".issues-board"), "height"),
    ...cards.flatMap((c) => [styleOf(c.parentElement as Element, "max-height"), styleOf(c, "min-height")]),
  ]);
  expect(held).toEqual(["100%", ...cards.flatMap(() => ["100%", "0"])]);
  for (const [width, height] of [
    [1280, 500],
    [800, 900],
    [390, 800],
  ] as const)
    expect(at(width, height, look)).toEqual({ board: true, bar: true, cards: each(false) });
});
