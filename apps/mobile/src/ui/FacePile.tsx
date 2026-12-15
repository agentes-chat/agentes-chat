import { Children, isValidElement, type ReactNode } from "react";
import { type ColorValue, StyleSheet, View, type ViewStyle } from "react-native";
import { SPACE } from "./rhythm";
import { Text } from "./Text";

/** How far each face goes over the one before it, and its ring: the web's `.ac-avatar-stack` (4 at xs, else 6; 2). */
const facePileOverlap = (size: number) => (size <= 20 ? 4 : 6);
const facePileRing = (size: number) => (size <= 20 ? 1.5 : 2);

/**
 * A group of faces (each a `Face` or an avatar of `size`), each over the one before it and cut out of it by a thin ring
 * of `ground`, the surface under them: every row of faces in the app goes through it, as the web's `AvatarStack`.
 * `more`: how many it had no room for, as "+N" after them. Decorative: the words beside it name who they are.
 */
export function FacePile({
  size,
  ground,
  more = 0,
  style,
  children,
}: {
  size: number;
  ground: ColorValue;
  more?: number;
  style?: ViewStyle;
  children: ReactNode;
}) {
  const faces = Children.toArray(children).filter(isValidElement);
  if (faces.length === 0) return null;
  const ring = facePileRing(size);
  const over = facePileOverlap(size);
  // The ring is drawn outside the face (`margin: -ring`), so the pile takes the faces' room alone.
  const each = { borderWidth: ring, borderColor: ground, borderRadius: size * 0.3 + ring, margin: -ring };
  return (
    <View style={[styles.pile, style]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {faces.map((face, i) => (
        <View key={face.key ?? i} style={[each, i > 0 && { marginLeft: -(over + ring) }]}>
          {face}
        </View>
      ))}
      {more > 0 ? (
        <Text variant="footnote" tone="muted" style={styles.more}>
          {`+${more}`}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  pile: { flexDirection: "row", alignItems: "center", flexShrink: 0 },
  more: { marginLeft: SPACE[1] },
});
