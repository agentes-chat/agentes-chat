import type { ReactNode } from "react";
import type { ViewStyle } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useLatest } from "../../shared/parts";
import { catches, drags, letsGo, type SheetCamera, useRides } from "./sheet-camera";

/**
 * A part of a sheet's page that goes up with its rows (ADR 0339): the title over it, its names. A finger that goes up or
 * down on it takes the sheet along as if on its cells; one that goes sideways is the part's own.
 */
export function GoesWithSheet({
  camera,
  onMoved,
  style,
  children,
}: {
  camera: SheetCamera;
  /** The person moved the view themselves. */
  onMoved: () => void;
  style?: ViewStyle;
  children: ReactNode;
}) {
  const moved = useLatest(onMoved);
  const went = useSharedValue(false);
  const drag = usePanGesture({
    activeOffsetY: [-8, 8],
    failOffsetX: [-12, 12],
    onBegin: () => {
      "worklet";
      went.set(false);
      catches(camera);
    },
    onActivate: () => {
      "worklet";
      went.set(true);
      scheduleOnRN(moved);
    },
    onUpdate: (e) => {
      "worklet";
      drags(camera, 0, e.changeY);
    },
    onDeactivate: (e) => {
      "worklet";
      letsGo(camera, 0, e.canceled ? 0 : e.velocityY);
    },
    onFinalize: () => {
      "worklet";
      // A touch that caught the sheet past its end and went nowhere lets it come back too.
      if (!went.get()) letsGo(camera, 0, 0);
    },
  });
  const rides = useRides(camera);
  return (
    <GestureDetector gesture={drag}>
      <Animated.View collapsable={false} style={[style, rides]}>
        {children}
      </Animated.View>
    </GestureDetector>
  );
}
