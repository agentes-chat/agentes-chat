import type { ShapeView } from "@agenteschat/live/canvas";
import { StyleSheet, View } from "react-native";
import { RichBlock } from "../slides/SlideView";
import { padOf, wordsLook } from "./board";

/** Its words are measured, not looked at. */
const UNSEEN = "#000000";

/**
 * How tall a text or a note must be for its words at the width it has, in the canvas's own units: they are laid out
 * once more, unseen, at the canvas's own size. Told again whenever that changes. For while one writes in it.
 */
export function WordsHeight({ of: thing, onHeight }: { of: ShapeView; onHeight: (height: number) => void }) {
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={({ nativeEvent: { layout } }) => onHeight(layout.height)}
      style={[styles.unseen, { width: thing.w, padding: padOf(thing) }]}
    >
      <RichBlock natural rich={thing.text ?? []} look={wordsLook(thing, UNSEEN)} k={1} />
    </View>
  );
}

const styles = StyleSheet.create({
  unseen: { position: "absolute", left: 0, top: 0, opacity: 0 },
});
