import type { ShapeView } from "@agenteschat/live/canvas";
import { StyleSheet, View } from "react-native";
import { RichBlock } from "../slides/SlideView";
import { padOf, wordsLook } from "./board";

/** Its words are measured, not looked at. */
const UNSEEN = "#000000";

/**
 * How tall the words of a text are at the width it has, in the canvas's own units: laid out once more, unseen, at the
 * canvas's own size. Told again whenever they come out taller or shorter. For while one writes in it.
 */
export function WordsHeight({ text, onHeight }: { text: ShapeView; onHeight: (height: number) => void }) {
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={({ nativeEvent: { layout } }) => onHeight(layout.height)}
      style={[styles.unseen, { width: text.w, padding: padOf(text) }]}
    >
      <RichBlock natural rich={text.text ?? []} look={wordsLook(text, UNSEEN)} k={1} />
    </View>
  );
}

const styles = StyleSheet.create({
  unseen: { position: "absolute", left: 0, top: 0, opacity: 0 },
});
