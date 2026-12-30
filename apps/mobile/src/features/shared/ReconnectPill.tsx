import { reconnectCause, useApi, useReconnectCause } from "@agenteschat/client";
import { useNetworkState } from "expo-network";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRealtime } from "@/providers/realtime";
import { Button, Icon, OverSheets, SHEET_PICTURE, SHEET_TOP, Text } from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { useCallBarRoom } from "../calls/bar";
import { useValueOf } from "../chat/screen/hooks";
import { noticeOpen, pillFoot } from "../island/island";
import { useColors } from "./hooks";

const ICON = { device: "wifi", server: "cloud", signedOut: "lock" } as const;

/** Under the bar of a page and the head of a sheet as tall as the screen (the taller), so their buttons stay free. */
const TOP = SHEET_TOP + SHEET_PICTURE + SPACE[2];

/**
 * A dropped live connection, said small and late: nothing for its first two minutes (it retries by itself), then a
 * pill under the screen's header, over an open sheet too, with why (no internet on the phone, the server not
 * answering, signed out) and one way out. It leaves once it reconnects, and waits while a notice is open.
 */
export function ReconnectPill() {
  const { t } = useTranslation();
  const c = useColors();
  const api = useApi();
  const insets = useSafeAreaInsets();
  const call = useCallBarRoom();
  const { connection, status } = useRealtime();
  const network = useNetworkState();
  const offline = network.isConnected === false || network.isInternetReachable === false;
  const { cause, recheck } = useReconnectCause(status, () => reconnectCause(offline, () => api.account.me()));
  const waits = useValueOf(noticeOpen);
  const drawn = cause !== null && !waits;
  useEffect(() => (drawn ? () => pillFoot.set(0) : undefined), [drawn]);
  if (!drawn) return null;
  return (
    <OverSheets style={[styles.place, { top: insets.top + call + TOP }]}>
      <View
        accessibilityRole="alert"
        onLayout={(e) => pillFoot.set(TOP + e.nativeEvent.layout.height)}
        style={[styles.pill, { backgroundColor: c.raised, borderColor: c.line }]}
      >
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
