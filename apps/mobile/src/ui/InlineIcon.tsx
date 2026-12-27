import type { ReactNode } from "react";
import { useWindowDimensions, View } from "react-native";
import { Icon, type IconName } from "./Icon";
import type { ChipLine } from "./InlineChip";
import { SPACE } from "./rhythm";
import { os, type TextVariant, variantStyle } from "./Text";
import { useFontScale, useLineCap, useTextCap } from "./text-scale";
import { CHROME_MAX_SCALE, INLINE_JOINER, INLINE_MARK, inlineDrop } from "./type-scale";

/**
 * A mark inside a line of words (a link's logo, a site's icon, a file's, a face): its middle on the capitals' middle, at
 * every text size. A child of the `Text` whose line is `line`. `size`: its own points, else the line's (`INLINE_MARK`),
 * which its child is drawn at. `room`: points after it, in its own box (iOS drops a margin there, and a space would be
 * underlined with a link's words).
 */
export function InlineMark({
  line,
  size,
  room = 0,
  children,
}: {
  line: ChipLine;
  size?: number;
  room?: number;
  children: (size: number) => ReactNode;
}) {
  const { scale } = useLineCap(line.cap);
  const drawn = { fontSize: line.fontSize * scale, lineHeight: line.lineHeight * scale };
  const box = size ?? Math.round(drawn.fontSize * INLINE_MARK);
  return (
    <>
      {INLINE_JOINER}
      <View style={{ width: box + room, height: box, transform: [{ translateY: inlineDrop(os, box, drawn) }] }}>
        {children(box)}
      </View>
    </>
  );
}

/**
 * Our icon inside a line of words, as the web's `Icon inline` (an agent's status, ADR 0084 addendum of 2026-12-13):
 * as tall as the letters' size, its middle on the capitals' middle, 4 before the words after it. Both platforms stand
 * a view inside a `Text` on the baseline, so it is lowered from there. Always our own drawing, never the system's
 * symbol: it stands where an emoji stood, in the app's own voice. Only inside a `Text` of `variant`.
 */
export function InlineIcon({
  name,
  variant,
  text,
  color,
  cap = CHROME_MAX_SCALE,
  after = false,
}: {
  name: IconName;
  variant: TextVariant;
  /** The words' own size over the variant's (a conversation's words), which already carries the app's text size. */
  text?: { fontSize: number; lineHeight: number };
  color?: string;
  /** The text's own cap on the text size (its `maxFontSizeMultiplier`). */
  cap?: number;
  /** It ends its words instead of leading them: a space that never breaks before it, so it goes with the last one. */
  after?: boolean;
}) {
  const { fontScale } = useWindowDimensions();
  const grown = useFontScale();
  const scale = Math.min(text ? fontScale : grown, cap, useTextCap() ?? cap);
  const own = variantStyle(variant);
  const size = Math.round((text?.fontSize ?? own.fontSize ?? 15) * scale);
  const lineHeight = (text?.lineHeight ?? own.lineHeight ?? 20) * scale;
  return (
    <>
      {after ? "\u00a0" : INLINE_JOINER}
      <View
        style={{
          width: after ? size : size + SPACE[1],
          height: size,
          transform: [{ translateY: inlineDrop(os, size, { fontSize: size, lineHeight }) }],
        }}
      >
        <Icon name={name} size={size} own {...(color ? { color } : {})} />
      </View>
    </>
  );
}
