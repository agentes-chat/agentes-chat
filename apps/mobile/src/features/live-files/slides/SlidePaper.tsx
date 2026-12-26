import type { SlideView as SlideData, ThemeId } from "@agenteschat/live/slides";
import { memo, useMemo } from "react";
import { StyleSheet, View, type ViewStyle } from "react-native";
import { corners, insetCorners, RADIUS, useTheme } from "@/ui";
import { slideHeight } from "./logic";
import { type DrawSlide, type PictureOf, type SlideMode, SlideView } from "./SlideView";

/** Its corners, as every file's card has them: round, tight where its foot begins. A small one's are smaller. */
const LARGE = corners(RADIUS.section, RADIUS.section, RADIUS.section, RADIUS.sm);
const SMALL = corners(9, 9, 9, 3);
/** A slide this wide or less is a small one. */
const SMALL_WIDTH = 160;
const cornersOf = (width: number) => (width <= SMALL_WIDTH ? SMALL : LARGE);

/**
 * A slide `width` wide as a sheet of its own (ADR 0339), worn by what holds it: its corners a card's, and a hairline
 * around it, since a white slide on a white page has no other edge.
 */
export function useSlideFrame(width: number): ViewStyle {
  const { line2 } = useTheme().colors;
  return useMemo(
    () => ({
      width,
      overflow: "hidden",
      borderCurve: "continuous",
      ...cornersOf(width),
      boxShadow: `0px 0px 0px 0.5px ${line2}`,
    }),
    [width, line2],
  );
}

/** What the presentation doesn't show stands back among the others. */
const HIDDEN = 0.45;

/**
 * What is on a slide of the file, drawn again only when that changes, not when its place among the others does.
 * `faded`: the presentation skips it.
 */
export const SlidePaper = memo(function SlidePaper({
  slide,
  theme,
  width,
  picture,
  mode,
  faded = false,
}: {
  slide: Pick<SlideData, "bg" | "elements">;
  theme: ThemeId;
  width: number;
  picture: PictureOf;
  mode: SlideMode;
  faded?: boolean;
}) {
  const { bg, elements } = slide;
  const drawn = useMemo<DrawSlide>(() => ({ ...(bg ? { bg } : {}), elements }), [bg, elements]);
  return (
    <View style={faded ? styles.faded : null}>
      <SlideView theme={theme} slide={drawn} width={width} picture={picture} mode={mode} radius={0} />
    </View>
  );
});

/** From a slide to the ring around it, and the ring's own line. */
const GAP = 2;
const LINE = 2;
export const RING_OUT = GAP + LINE;

/** Around a slide `width` wide at its parent's corner: the one in sight or worn among others, or the one spoken of. */
export function SlideRing({ width }: { width: number }) {
  const { colors: c } = useTheme();
  return (
    <View
      pointerEvents="none"
      style={[
        styles.ring,
        insetCorners(cornersOf(width), -RING_OUT),
        { width: width + RING_OUT * 2, height: slideHeight(width) + RING_OUT * 2, borderColor: c.ink },
      ]}
    />
  );
}

const styles = StyleSheet.create({
  faded: { opacity: HIDDEN },
  ring: { position: "absolute", left: -RING_OUT, top: -RING_OUT, borderWidth: LINE, borderCurve: "continuous" },
});
