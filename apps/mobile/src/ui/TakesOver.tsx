import { type ReactNode, useEffect, useState } from "react";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { motion, useTheme } from "./theme";

/** How much of it shows on its first frame. */
const FROM = 0.4;

/**
 * What comes in where something else just stood (a row's new words, the list as another choice of it), under a key of
 * its own: read from its first frame, so the place is never empty between the two. It is a value we drive and not an
 * `entering`, which hides its view until it starts to run, a frame after what stood there is gone. `still`: nothing
 * stood there before, so it is just there.
 */
export function TakesOver({ still = false, children }: { still?: boolean; children: ReactNode }) {
  const { reducedMotion } = useTheme();
  const [from] = useState(still || reducedMotion ? 1 : FROM);
  const shown = useSharedValue(from);
  useEffect(() => {
    if (from < 1) shown.set(withTiming(1, { duration: motion.base, easing: motion.easeOut }));
  }, [shown, from]);
  const look = useAnimatedStyle(() => ({ opacity: shown.get() }));
  return <Animated.View style={look}>{children}</Animated.View>;
}
