import { useCallback, useContext } from "react";
import { router } from "@/ui/navigation";
import { DockBase } from "../dock/SectionBar";
import { openSectionSheet } from "../dock/SectionSheet";
import { type MenuPlace, placeOpens } from "./logic";

/** Opens a place from the menu, where the toolbar stands (`docked`) or with the tab bar in sight. */
export function useOpenPlace(docked: boolean): (place: MenuPlace) => void {
  const base = useContext(DockBase);
  return useCallback(
    (place) => {
      const to = placeOpens(place, docked);
      if ("sheet" in to) openSectionSheet(to.sheet, base);
      else router.push(to.href as never);
    },
    [docked, base],
  );
}
