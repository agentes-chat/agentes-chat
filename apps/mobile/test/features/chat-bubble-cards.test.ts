import { expect, test } from "bun:test";
import {
  bareLineInset,
  bubbleFaceAt,
  CHAT_TEXT,
  chatQuietOf,
  chatTitleOf,
  PAGE_TEXT,
  taskRowStacks,
} from "../../src/features/chat/logic";

test("a closed task row takes a second line only where the state would leave its title no words", () => {
  const stacks = (room: number, state: string, more = {}) =>
    taskRowStacks({ room, fontScale: 1, state, face: true, ...more });
  // Inside a card in bubbles on a 390 phone, on a page there, and in bubbles on the smallest one.
  const [bubble, page, small] = [270, 326, 200];
  for (const room of [bubble, page, small]) expect(stacks(room, "Working")).toBe(false);
  expect(stacks(page, "Waiting for your answer")).toBe(false);
  expect(stacks(bubble, "Waiting for your answer")).toBe(true);
  expect(stacks(bubble, "Wartet auf deine Antwort")).toBe(true);
  // A job says no face, so its title keeps that room; larger text takes it back.
  expect(stacks(page, "Wartet auf deine Antwort", { face: false })).toBe(false);
  expect(stacks(page, "Wartet auf deine Antwort", { face: false, fontScale: 1.6 })).toBe(true);
  // Letters as wide as two.
  expect(stacks(bubble, "あなたの返信待ち")).toBe(false);
  expect(stacks(small, "あなたの返信待ち")).toBe(true);
  // Before its state is known.
  expect(stacks(small, "")).toBe(false);
});

test("in bubbles, a stopped reply's line with no bubble behind it starts where the name does", () => {
  const bubbleX = 14;
  // In the face's lane, alone in its turn or not: on the bubbles' words' edge, a grouped row's (no name over it) too.
  for (const run of ["solo", "start", "end"] as const) expect(bareLineInset(bubbleFaceAt(run), bubbleX)).toBe(bubbleX);
  // No bubbles, or no faces: the words' edge itself.
  expect(bareLineInset(null, bubbleX)).toBe(0);
});

test("a request's title and its quiet lines follow the words they stand among: a bubble's, or a page's larger ones", () => {
  // The default size of each look: 16 on 23 in bubbles, 17 on 26 on a page.
  expect([chatTitleOf(CHAT_TEXT.md), chatQuietOf(CHAT_TEXT.md)]).toEqual([
    { fontSize: 16, lineHeight: 21 },
    { fontSize: 15, lineHeight: 20 },
  ]);
  expect([chatTitleOf(PAGE_TEXT.md, true), chatQuietOf(PAGE_TEXT.md, true)]).toEqual([
    { fontSize: 17, lineHeight: 23 },
    { fontSize: 15, lineHeight: 21 },
  ]);
  // At every size a person picks, the title leads the quiet lines and never stands on a line looser than the words'.
  for (const [texts, page] of [
    [CHAT_TEXT, false],
    [PAGE_TEXT, true],
  ] as const)
    for (const text of Object.values(texts)) {
      const [title, quiet] = [chatTitleOf(text, page), chatQuietOf(text, page)];
      expect(title.fontSize).toBeGreaterThan(quiet.fontSize);
      expect(title.lineHeight).toBeLessThan(text.lineHeight);
      expect(quiet.lineHeight / quiet.fontSize).toBeGreaterThan(1.25);
    }
});
