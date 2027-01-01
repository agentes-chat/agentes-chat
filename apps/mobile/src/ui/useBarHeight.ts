import { Platform, useWindowDimensions } from "react-native";
import { useSystemBar } from "@/features/shared/UnderBar";
import { barUnder, iphoneBar } from "./bar-size";

const IPHONE = Platform.OS === "ios" && !Platform.isPad;

/**
 * Where the stack's bar over this screen ends, from its first frame on (`iphoneBar`): Android's toolbar is taller than
 * the iPhone's bar. 0 where no stack has one (a peek), where `useHeaderHeight` throws. `titled`: whether anything of the
 * system's stands at its top, a title or a button at its start.
 */
export function useBarHeight(titled = true): number {
  const { told = 0, under, moved, status } = useSystemBar();
  const { width, height } = useWindowDimensions();
  const end = !IPHONE ? told : under ? barUnder(told) : iphoneBar(told, status, titled, Math.min(width, height));
  return end && end + moved;
}
