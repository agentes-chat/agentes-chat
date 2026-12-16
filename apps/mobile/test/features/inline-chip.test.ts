import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CHAT_TEXT } from "../../src/features/chat/logic";
import { CAPS_MIDDLE, inlineChipBox } from "../../src/ui/type-scale";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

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

  test("one plate behind its words and its icon, never a plated text with a view in it", () => {
    const ref = src("features/chat/MessageRefText.tsx");
    expect(ref).toContain("<InlineChip");
    expect(ref).not.toContain("backgroundColor");
    expect(ref).toContain("words={messageRefWords(t, m).trimEnd()}");
    const chip = src("ui/InlineChip.tsx");
    expect(chip).toContain(
      "style={[styles.chip, { height: box.height, maxWidth: box.maxWidth, backgroundColor: plate }]}",
    );
    // Text before the chip: a line holding it alone keeps the font's height on Android.
    expect(chip).toContain("{WORD_JOINER}");
    // A zero-width space first: the line breaks before the joiner, so the word before the chip stays on its line.
    expect(chip).toContain('const WORD_JOINER = "\\u200b\\u2060";');
    // Half the column the words run in (a pane's on a large screen), never the whole window's.
    expect(chip).toContain("const width = Math.min(useContentWidth(), READABLE_MAX);");
    expect(chip).toContain(
      'chip: { flexDirection: "row", alignItems: "center", gap: SPACE[1], paddingHorizontal: SPACE[1], borderRadius: 4 },',
    );
    // The quiet pill an id shows while it loads, too.
    expect(src("features/chat/IdRefText.tsx")).toContain("<InlineChip line={chip} color={c.ink} plate={c.sunken}>");
  });

  test("its words take the size of the words around it, a heading's in a heading", () => {
    const text = src("features/chat/MessageText.tsx");
    expect(text).toContain("const chipLine = chipLineOf(sized, variant, line?.lineHeight, textScale);");
    expect(text).toContain("{spans(b.inline, chipHead)}");
    const spans = src("features/chat/MessageSpans.tsx");
    expect(spans).toContain("<MessageRefText key={key} link={message} line={line} />");
    expect(spans).toContain("<IdRefText key={key} id={s.id} shown={shown} line={line} />");
  });
});
