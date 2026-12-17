import { expect, test } from "bun:test";
import { builtCss, declarations, topLevel } from "./built-css";

const sheet = topLevel(await builtCss("src/calls/calls.css"));
const value = (selector: string, property: string) =>
  declarations(sheet, selector)
    .filter(([p]) => p === property)
    .at(-1)?.[1];

test("the call's header: its facts and the recording's mark on the name's baseline, under it when they don't fit", () => {
  expect(value(".call-page .channel__head-text", "align-items")).toBe("baseline");
  expect(value(".call-page .channel__head-text", "flex-wrap")).toBe("wrap");
  expect(value(".call-page__facts", "align-items")).toBe("baseline");
  // No mark floating over the tiles or the file on the stage.
  expect(declarations(sheet, ".call-stage__mark")).toEqual([]);
});

test("live work: the strip keeps its tiles whole, the file takes what is left, its corners never cut its last row", () => {
  expect(value(".call-stage__strip", "flex")).toBe("none");
  expect(value(".call-work", "flex")).toBe("1 1 0");
  expect(value(".call-work", "min-height")).toBe("0");
  expect(value(".call-work", "height")).toBeUndefined();
  expect(value(".call-work__file", "border-radius")).toBe("var(--radius-md)");
});
