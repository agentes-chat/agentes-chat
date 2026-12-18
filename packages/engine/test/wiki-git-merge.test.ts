import { describe, expect, test } from "bun:test";
import { mergeWikiText } from "../src/wiki-git-merge";
import { wikiGitPathOf } from "../src/wiki-git-sync";

describe("mergeWikiText", () => {
  test("combines edits on different lines", () => {
    expect(mergeWikiText("one\ntwo\nthree", "ONE\ntwo\nthree", "one\ntwo\nTHREE")).toBe("ONE\ntwo\nTHREE");
  });

  test("keeps identical concurrent edits once", () => {
    expect(mergeWikiText("one\ntwo", "one\nTWO", "one\nTWO")).toBe("one\nTWO");
  });

  test("reports overlapping edits without choosing a side", () => {
    expect(mergeWikiText("one\ntwo", "one\nlocal", "one\nremote")).toBeNull();
  });

  test("handles insertions at distinct boundaries", () => {
    expect(mergeWikiText("middle", "first\nmiddle", "middle\nlast")).toBe("first\nmiddle\nlast");
  });
});

describe("wikiGitPathOf", () => {
  test("maps a wiki page to a nested Markdown path", () => {
    expect(wikiGitPathOf({ folder: "processes/onboarding", title: "Primeira tarefa" })).toBe(
      "processes/onboarding/primeira-tarefa.md",
    );
  });
});
