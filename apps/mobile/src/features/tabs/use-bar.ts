import { useFocusEffect } from "expo-router";
import { useCallback, useRef } from "react";
import type { BarTab } from "./bar";
import { useBarControl } from "./control";

/** Tells the bar at the foot which place is in front, from the place's own route. */
export function useBarTab(tab: BarTab) {
  const bar = useBarControl();
  useFocusEffect(useCallback(() => bar?.arrive(tab), [bar, tab]));
}

/**
 * Hands the root's own "New" to the bar while the root is in front. True where the bar took it, so the root's top bar
 * leaves it out; false with no bar of ours (a wide window, a sheet), and nothing is handed over.
 */
export function useBarCreate(create: { label: string; disabled?: boolean; onPress: () => void } | null): boolean {
  const bar = useBarControl();
  const press = useRef(create?.onPress);
  press.current = create?.onPress;
  const label = create?.label ?? null;
  const disabled = create?.disabled ?? false;
  useFocusEffect(
    useCallback(() => {
      if (!bar || label === null) return;
      return bar.offer({ label, disabled }, () => press.current?.());
    }, [bar, label, disabled]),
  );
  return bar !== null;
}
