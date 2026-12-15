import { useFocusEffect } from "expo-router";
import { useCallback, useEffect } from "react";
import { readValue, STORED, writeValue } from "@/lib/storage";
import { useOrg } from "@/providers/org";
import { router } from "@/ui/navigation";
import { useLaunched } from "../launch/launched";
import { stillHref } from "../links/landing";
import { withPlace } from "./logic";

/** This conversation is where "Onde você parou" opens the next time the app starts (ADR 0108). */
export function useRememberPlace(href: string) {
  const { orgId } = useOrg();
  useFocusEffect(
    useCallback(() => {
      void readValue(STORED.lastPlace).then((raw) => writeValue(STORED.lastPlace, withPlace(raw, orgId, href)));
    }, [orgId, href]),
  );
}

import { getLastNotificationResponse } from "expo-notifications";
import { usePathname } from "expo-router";
import { Linking } from "react-native";
import { readValueSync, writeValueSync } from "@/lib/storage";
import { landsOnRoot } from "../links/landing";
import { initialPage, sectionAt } from "../workspace/layout";
import { usePreferences } from "../workspace/preferences";

let started = false;
const last = readValueSync(STORED.lastPage);
export function useLastPage() {
  const path = usePathname();
  useEffect(() => {
    if (sectionAt(path)) writeValueSync(STORED.lastPage, path);
  }, [path]);
}
export function useOpenStart(focused: boolean) {
  const launched = useLaunched();
  const path = usePathname();
  const { start } = usePreferences();
  useEffect(() => {
    if (started || !launched) return;
    started = true;
    if (!focused || start === "chats") return;
    let alive = true;
    const pending = getLastNotificationResponse();
    void Linking.getInitialURL()
      .then((url) => {
        if (!alive) return;
        const route = initialPage(start, last, path, Boolean(pending || url));
        if (route) {
          if (landsOnRoot(route)) router.navigate(route);
          else router.push(stillHref(route) as never);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [focused, launched, path, start]);
}
