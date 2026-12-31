import { NavigationRouteContext } from "expo-router/react-navigation";
import { useContext, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { HeaderAction } from "@/ui/headerActions";
import { PagesContext } from "./context";
import { columns, useColumns, useListInSight } from "./store";

/** The button that calls the list and puts it away, in the system's own mark for it. */
export function useListButton(): HeaderAction {
  const { t } = useTranslation();
  const inSight = useListInSight();
  return useMemo(
    () => ({
      icon: "sidebar",
      sf: "sidebar.left",
      label: t(inSight ? "mobile.columns.hide" : "mobile.columns.show"),
      onPress: () => columns.show(!columns.inSight()),
    }),
    [inSight, t],
  );
}

/**
 * That button for the bar of the screen one is in: the page beside the list has it where a phone's has the way back
 * (ADR 0212). Null on a phone and for what is opened over that page, which goes back to it.
 */
export function useListAction(): HeaderAction | null {
  const pages = useContext(PagesContext);
  const key = useContext(NavigationRouteContext)?.key;
  const isPage = useColumns(() => pages && columns.isPage(key));
  const button = useListButton();
  return isPage ? button : null;
}
