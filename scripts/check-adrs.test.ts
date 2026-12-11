import { expect, test } from "bun:test";
import { type Adr, adrProblems } from "./check-adrs";

const adr = (file: string, title = "A decision"): Adr => ({ file, heading: `# ${file.slice(0, 4)}. ${title}` });
const row = (file: string, n = file.slice(0, 4)) => `| [${n}](${file}) | What it decides |`;
const index = (...rows: string[]) =>
  ["# Architecture decision records", "", "| # | Decision |", "| --- | --- |", ...rows, ""].join("\n");

test("one number and one row each passes", () => {
  const adrs = [adr("0001-one.md"), adr("0002-two.md")];
  expect(adrProblems(adrs, index(row("0001-one.md"), row("0002-two.md")))).toEqual([]);
});

test("two branches that took the same number: the number and the missing row are both named, with the next number", () => {
  // As main stood before ADR 0294: both merged as 0210, the second without its row.
  const adrs = [
    adr("0209-docker.md"),
    adr("0210-outbound-allow-lists.md"),
    adr("0210-agents-in-the-dynamic-island.md"),
  ];
  const problems = adrProblems(adrs, index(row("0209-docker.md"), row("0210-outbound-allow-lists.md")));
  expect(problems).toHaveLength(2);
  expect(problems[0]).toStartWith(
    "ADR 0210 is taken more than once (0210-outbound-allow-lists.md, 0210-agents-in-the-dynamic-island.md). The one that reached main later takes the next number no branch has taken (0211 here;",
  );
  expect(problems[1]).toBe(
    "docs/adr/0210-agents-in-the-dynamic-island.md has no row in docs/adr/README.md: add one in number order, saying what it decides.",
  );
});

test("a renamed file whose heading, row or link wasn't renamed with it", () => {
  const adrs: Adr[] = [{ file: "0003-three.md", heading: "# 0002. Three" }, adr("0004-four.md")];
  expect(
    adrProblems(
      adrs,
      index(row("0002-three.md"), row("0003-three.md", "0002"), row("0004-four.md"), row("0004-four.md")),
    ),
  ).toEqual([
    'docs/adr/0003-three.md starts with "# 0002. Three": its heading names its own number, "# 0003. <title>".',
    "docs/adr/0004-four.md has 2 rows in docs/adr/README.md: keep one.",
    "docs/adr/README.md links 0002-three.md, which isn't in docs/adr: link the file's name as it is now.",
    "docs/adr/README.md shows [0002] for 0003-three.md: show [0003].",
  ]);
});

test("a heading may set its number off with a dash, as ADR 0101's does", () => {
  const adrs: Adr[] = [{ file: "0101-network.md", heading: "# 0101 — Observed computer networking" }];
  expect(adrProblems(adrs, index(row("0101-network.md")))).toEqual([]);
});
