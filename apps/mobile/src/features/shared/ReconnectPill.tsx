import { reconnectCause, useApi, useReconnectCause } from "@agenteschat/client";
import { islandLead } from "@agenteschat/client/lib/island";
import { useNetworkState } from "expo-network";
import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRealtime } from "@/providers/realtime";
import { Button, Icon, OverSheets, SHEET_PICTURE, SHEET_TOP, Text, TOUCH } from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { os } from "@/ui/Text";
import { useCallBarRoom } from "../calls/bar";
import { island } from "../island/island";
import { besideCamera, islandTop } from "../island/logic";
import { useColors } from "./hooks";

const ICON = { device: "wifi", server: "cloud", signedOut: "lock" } as const;

/** Under the bar of a page and the head of a sheet as tall as the screen (the taller), so their buttons stay free. */
const HEAD = SHEET_TOP + SHEET_PICTURE;

/**
 * A dropped live connection, said small and late: nothing for its first two minutes (it retries by itself), then a
 * pill under the screen's header, over an open sheet too, with why (no internet on the phone, the server not
 * answering, signed out) and one way out. It leaves once it reconnects.
 */
export function ReconnectPill() {
  const { t } = useTranslation();
  const c = useColors();
  const api = useApi();
  const insets = useSafeAreaInsets();
  const call = useCallBarRoom();
  const { items } = useSyncExternalStore(island.subscribe, island.get, island.get);
  const { connection, status } = useRealtime();
  const network = useNetworkState();
  const offline = network.isConnected === false || network.isInternetReachable === false;
  const { cause, recheck } = useReconnectCause(status, () => reconnectCause(offline, () => api.account.me()));
  if (!cause) return null;
  // A reminder that rests under the header keeps its place: this goes under it.
  const reminder = islandLead(items).small && !besideCamera(os, insets.top, call);
  const under = reminder ? islandTop("small", 0, false, os) + TOUCH : HEAD;
  return (
    <OverSheets style={[styles.place, { top: insets.top + call + under + SPACE[2] }]}>
      <View accessibilityRole="alert" style={[styles.pill, { backgroundColor: c.raised, borderColor: c.line }]}>
        <Icon name={ICON[cause]} size={16} color={c.muted} />
        <Text variant="caption" tone="ink" style={styles.text}>
          {t(`reconnect.${cause}`)}
        </Text>
        {cause === "signedOut" ? (
          <Button
            variant="secondary"
            size="sm"
            label={t("reconnect.signIn")}
            onPress={() => router.replace("/sign-in")}
          />
        ) : (
          <Button
            variant="secondary"
            size="sm"
            label={t("reconnect.retry")}
            onPress={() => {
              connection?.checkAlive();
              recheck();
            }}
          />
        )}
      </View>
    </OverSheets>
  );
}

const styles = StyleSheet.create({
  place: { position: "absolute", left: 16, right: 16, alignItems: "center" },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    maxWidth: "100%",
    paddingVertical: 8,
    paddingLeft: 12,
    paddingRight: 8,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
  },
  text: { flexShrink: 1 },
});
