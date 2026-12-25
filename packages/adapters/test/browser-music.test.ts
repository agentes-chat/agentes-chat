import { expect, test } from "bun:test";
import { isMusic, keyboardIn, keyboardLine, noteName, noteOf, readBars, readTempo } from "../src/browser-music";

/** The bars as their notes, each with its beat and how long it lasts. */
function bars(text: string, beats?: number) {
  const line = readBars(text, beats);
  if (typeof line === "string") throw new Error(line);
  const beat = (n: number) => Math.round(n * 1000) / 1000;
  return line.bars.map((bar) =>
    bar.map(({ keys, at, long }) => `${keys.map(noteName).join("+")} @${beat(at)} ${beat(long)}`).join(", "),
  );
}

test("a note is a key of a piano, however its accidental is written", () => {
  expect(["C4", "A0", "C8", "F#4", "Gb4", "e♭3", "Cb4", "D"].map(noteOf)).toEqual([60, 21, 108, 66, 66, 51, 59, 62]);
  expect(["H4", "C44", "Dó", "", "60"].map(noteOf)).toEqual(Array(5).fill(undefined));
  expect([60, 66, 21, 23].map(noteName)).toEqual(["C4", "F#4", "A0", "B0"]);
});

test("notes follow each other in their bar, alone, together or as silence", () => {
  expect(bars("1: E5 E5 E5:2 | E5 G5 C5:1.5 D5:.5 | - C4+E4+G4 -:1.5 C4:1/2")).toEqual([
    "E5 @0 1, E5 @1 1, E5 @2 2",
    "E5 @0 1, G5 @1 1, C5 @2 1.5, D5 @3.5 0.5",
    "C4+E4+G4 @1 1, C4 @3.5 0.5",
  ]);
  expect(bars("| [C4 E4 G4]:2 (D4,F4):2 |")).toEqual(["C4+E4+G4 @0 2, D4+F4 @2 2"]);
});

test("a line says the bar it begins at, and one drawn twice between two bars is no bar", () => {
  const from = (text: string) => {
    const line = readBars(text);
    return typeof line === "string" ? line : [line.from, line.bars.length];
  };
  expect(from("5: C4 | D4 || E4 |")).toEqual([5, 3]);
  expect(from("bars 9-12: C4 | - | | E4")).toEqual([9, 4]);
  expect(from("C4 D4")).toEqual([undefined, 1]);
});

test("a slip in counting stays in its own bar", () => {
  expect(bars("C4 D4 | C4 D4 E4 F4 G4:4 | C4")).toEqual([
    "C4 @0 1, D4 @1 1",
    "C4 @0 0.5, D4 @0.5 0.5, E4 @1 0.5, F4 @1.5 0.5, G4 @2 2",
    "C4 @0 1",
  ]);
  expect(bars("C4 D4 E4 F4", 3)).toEqual(["C4 @0 0.75, D4 @0.75 0.75, E4 @1.5 0.75, F4 @2.25 0.75"]);
});

test("what can't be read is told by the word that stands in the way", () => {
  expect(readBars("1: C4 H4 | D4")).toStartWith("“H4” isn't a note.");
  expect(readBars("1: C4:x")).toStartWith("“C4:x” isn't a note.");
  expect(readBars("1: C4:0")).toStartWith("“C4:0” isn't a note.");
  expect(typeof readBars("1: |")).toBe("string");
});

test("music is told from the name of a button", () => {
  for (const text of ["1: C4 D4", "C4", "C4 E4 - G4:2", "C4 | D", "bar 3: C4 H4", "[C4 E4 G4]", "3: -:4", "3: - | -"])
    expect(isMusic(text)).toBe(true);
  for (const text of ["", "video", "1", "1: Introduction", "a", "Season 1 | Episode 2", "A4 paper guide", "- -"])
    expect(isMusic(text)).toBe(false);
});

test("a tempo is beats a minute, with the beats of a bar when they aren't four", () => {
  expect(["200", "90 3/4", "120 bpm", "= 96", "72.5"].map(readTempo)).toEqual([
    { tempo: 200 },
    { tempo: 90, beats: 3 },
    { tempo: 120 },
    { tempo: 96 },
    { tempo: 72.5 },
  ]);
  expect(["", "fast", "5", "900", "120 0/4", "100%"].map(readTempo)).toEqual(Array(6).fill(undefined));
});

test("a page's keyboard is found again in what an agent reads of that page", () => {
  const page = (line: string) => `Controls:\ne1 button "Save"\n\n${line} Play it in time.`;
  expect(keyboardIn(page(keyboardLine([48, 49, 50, 83])))).toEqual({ low: 48, high: 83 });
  expect(keyboardIn(page(keyboardLine([22, 24, 106])))).toEqual({ low: 22, high: 106 });
  expect(keyboardIn("Text:\nInstruments: how to choose one")).toBeUndefined();
});
