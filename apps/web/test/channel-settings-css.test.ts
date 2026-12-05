import { expect, test } from "bun:test";
import { builtCss, declarations, topLevel } from "./built-css";

// What applies at every width: on a phone the nav is a strip of links as wide as their words.
const css = topLevel(await builtCss());
const value = (selector: string, property: string) =>
  declarations(css, selector).findLast(([p]) => p === property)?.[1];

test("a channel's settings nav: every row as wide as it with the links' own hover plate; nothing red at its foot", () => {
  expect(value(".channel-settings__nav .settings__link", "width")).toBe("100%");
  // Nothing here takes the links' hover plate or their current section's key away.
  expect(value(".channel-settings__nav .settings__link", "background")).toBeUndefined();
  expect(value(".settings__link:hover", "background")).toContain("color-mix");
  // Leave, archive and delete are the head's ⋯ now: no rows of their own at the nav's foot.
  expect(declarations(css, ".channel-settings__danger")).toEqual([]);
  expect(declarations(css, ".channel-settings__nav .channel-settings__act")).toEqual([]);
});
