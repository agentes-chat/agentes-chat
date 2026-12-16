import type { ReactNode } from "react";
import { Pressable, Text as RNText, StyleSheet, useWindowDimensions, View } from "react-native";
import { SPACE } from "./rhythm";
import { os } from "./Text";
import { inlineChipBox, weightOn, weights } from "./type-scale";

/**
 * The line of words a chip stands in, as its `Text` sets it after the person's text size (`useTextScale`) and before
 * the system's: the chip's words take the same size, and the system grows both alike up to `cap`.
 */
export interface ChipLine {
  fontSize: number;
  lineHeight: number;
  /** The text's `maxFontSizeMultiplier`; none grows with the system's text size without a cap. */
  cap?: number;
}

/**
 * A plate in a line of words with words and icons in a row on it (the web's `.message-ref`): one plate behind all of
 * it, the line's height, its words on the line's baseline and its icons on the capitals' middle. A child of a `Text`.
 *
 * A plated `Text` with an icon in it can't do this: Android paints a text's background behind its letters only, never
 * behind a view inside it, and both platforms stand that view on the baseline, above the capitals' middle. A view
 * taller than the font's ascent also pushes its line's baseline down on Android, so the chip takes the capitals'
 * room alone and draws the line's height over it (`inlineChipBox`). Its root's own width limits are ignored inside a
 * line (Fabric sizes it), so the plate carries the widest.
 */
export function InlineChip({
  line,
  color,
  plate,
  words,
  children,
  onPress,
  accessibilityLabel,
}: {
  line: ChipLine;
  color: string;
  plate: string;
  words?: string;
  /** Icons after the words. */
  children?: ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
}) {
  const window = useWindowDimensions();
  const box = inlineChipBox(line, line.cap ? Math.min(window.fontScale, line.cap) : window.fontScale, window.width);
  // The joiner is text in the line: a line holding the chip alone keeps the font's height on Android, not the room's.
  return (
    <>
      {WORD_JOINER}
      <View style={[styles.room, { height: box.room }]}>
        <Pressable
          accessibilityRole={onPress ? "link" : undefined}
          accessibilityLabel={accessibilityLabel}
          onPress={onPress}
          style={[styles.chip, { height: box.height, maxWidth: box.maxWidth, backgroundColor: plate }]}
        >
          {words ? (
            <RNText
              numberOfLines={1}
              maxFontSizeMultiplier={line.cap ?? 0}
              style={[styles.words, { fontSize: line.fontSize, lineHeight: line.lineHeight, color }]}
            >
              {words}
            </RNText>
          ) : null}
          {children}
        </Pressable>
      </View>
    </>
  );
}

/** U+2060: no width, and no line break between it and the chip. */
const WORD_JOINER = "\u2060";

const styles = StyleSheet.create({
  // The plate, taller than the room, stands out of it evenly above and below.
  room: { justifyContent: "center" },
  chip: { flexDirection: "row", alignItems: "center", gap: SPACE[1], paddingHorizontal: SPACE[1], borderRadius: 4 },
  // Raw text, which the kit's `Text` doesn't reach: semibold on iOS, Material's medium on Android.
  words: {
    flexShrink: 1,
    fontWeight: weightOn(os, weights.semibold),
    ...(os === "android" ? { includeFontPadding: false } : null),
  },
});
