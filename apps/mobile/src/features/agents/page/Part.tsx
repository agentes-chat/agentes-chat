import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { SCREEN_X, useReducedMotion } from "@/ui";
import { FADE_IN_LATE, FADE_OUT, MOVES_WITH } from "@/ui/entrances";
import { SPACE } from "@/ui/rhythm";

const MOTION = { entering: FADE_IN_LATE, exiting: FADE_OUT, layout: MOVES_WITH };

/** The parts of an agent's page, one under the other: every `Part` is a child of its own here. */
export function Parts({ children }: { children: ReactNode }) {
  return (
    // What the page opens with just stands there: only what comes after has an entrance.
    <LayoutAnimationConfig skipEntering>
      <View collapsable={false} style={styles.parts}>
        {children}
      </View>
    </LayoutAnimationConfig>
  );
}

/**
 * One part of an agent's page: a heading and what stands under it. One that comes while the page is there fades in once
 * the ones under it went down for it, and as one goes they come up. `headless`: it has no heading, so it says the room
 * one would leave over it.
 */
export function Part({ headless = false, children }: { headless?: boolean; children: ReactNode }) {
  const reduced = useReducedMotion();
  return (
    <Animated.View {...(reduced ? {} : MOTION)} style={headless ? styles.headless : null}>
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  parts: { paddingHorizontal: SCREEN_X },
  // As over a group's heading (`GroupedHeader`).
  headless: { paddingTop: SPACE[6] + SPACE[1] },
});
