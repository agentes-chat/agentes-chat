import { describe, expect, test } from "bun:test";
import { CHAT_TEXT } from "../../src/features/chat/logic";
import { CAPS_MIDDLE, INLINE_MARK, inlineChipBox, inlineDrop } from "../../src/ui/type-scale";

describe("a message's link in a message's words, on the phone", () => {
  test("its plate is the line's height, centred on the capitals' middle, in room no taller than the letters", () => {
    for (const text of Object.values(CHAT_TEXT)) {
      for (const k of [1, 1.3, 2]) {
        const box = inlineChipBox(text, k, 390);
        expect(box.height).toBe(text.lineHeight * k);
        // A line of any message holds it whole.
        expect(box.maxWidth).toBe(195);
        // A view in a line stands on the baseline: its middle is the capitals' when it is their height.
        expect(box.room / 2).toBeCloseTo(CAPS_MIDDLE * text.fontSize * k, 6);
        // Taller than the font's ascent, Android would push the line's baseline down under it.
        expect(box.room).toBeLessThan(text.fontSize * k);
      }
    }
  });
});

test("a mark in a line of words has its middle on the capitals' middle at every text size, and fits under the ascent", () => {
  for (const { fontSize, lineHeight } of Object.values(CHAT_TEXT)) {
    for (const k of [1, 1.3, 2]) {
      const line = { fontSize: fontSize * k, lineHeight: lineHeight * k };
      const size = Math.round(line.fontSize * INLINE_MARK);
      // On the baseline its middle is half its size up, and it goes down by the drop.
      const up = size / 2 - inlineDrop("android", size, line);
      expect(up).toBeCloseTo(CAPS_MIDDLE * line.fontSize, 6);
      // iOS raises the letters by half of what the line has over the font's own, and the view with them.
      const raised = size / 2 - inlineDrop("ios", size, line) - up;
      expect(raised).toBeCloseTo((line.lineHeight - 1.193 * line.fontSize) / 2, 6);
      // Roboto's ascent, the lower of the two platforms' fonts.
      expect(size).toBeLessThan(0.927 * line.fontSize);
    }
  }
  // A line no taller than the font's own raises nothing.
  const tight = { fontSize: 17, lineHeight: 18 };
  expect(inlineDrop("ios", 14, tight)).toBe(inlineDrop("android", 14, tight));
  expect(Math.round(CHAT_TEXT.md.fontSize * INLINE_MARK)).toBe(14);
});
