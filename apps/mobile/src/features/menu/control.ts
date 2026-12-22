import { createContext, useContext } from "react";
import type { SharedValue } from "react-native-reanimated";

/**
 * The menu under Conversas (`MenuHost`), as what opens it knows it: the workspace's name over the list, the iPhone's
 * toolbar and a pull to the right on the home. It keeps one identity while the window keeps its width, so nothing that
 * reads it is drawn again as the menu opens and closes.
 */
export interface MenuControl {
  /** Where the home stands, on the UI thread: 0 over the menu, `width` to its side. */
  x: SharedValue<number>;
  /** How far the home goes. */
  width: number;
  /** Letting go now opens it (or it is open): the mark of the workspace you are in has its eyes open. */
  awake: SharedValue<boolean>;
  open: () => void;
  close: () => void;
  /** A finger came down that may pull it: what it shows is read now, so it is there by the time it is in sight. */
  wake: () => void;
  /** (worklet) The finger let go, at `velocity`: the home goes to its side, or back over the menu. */
  settle: (toOpen: boolean, velocity: number) => void;
}

/** None where there is no menu to open: a wide window (its panes and its tab bar are in sight), a sheet, a preview. */
export const MenuContext = createContext<MenuControl | null>(null);

export const useMenu = (): MenuControl | null => useContext(MenuContext);
