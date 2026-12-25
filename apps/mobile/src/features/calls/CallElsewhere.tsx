import { Image } from "expo-image";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { signedInServers, usePlace } from "@/lib/server";
import { useOrg } from "@/providers/org";
import { CallerSky } from "@/sky/Sky";
import { Button, Icon, SheetSurface, Text, useTheme } from "@/ui";
import { closeToHome, router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { RING_FACE } from "../push-faces/ring-frames";
import { openWorkspace } from "../server";
import { leaveHeldScreens } from "../shared/hold-screen";
import { openCallNext } from "./entry";
import { callDropWords } from "./logic";
import { CallControls, Clock, MicControl, RoundControl } from "./parts";
import { SoundControl } from "./SoundControl";
import { type CallSession, callNow, leaveCall, reconnectCall } from "./session";

/**
 * The call this phone is in, opened with another workspace, account or server on screen: the app goes to the call's
 * first, and the call opens there. Until then, and where the person stays (something not saved asks about itself first),
 * it is this: what the call itself knows, and its controls.
 */
export function CallElsewhere({ session, goes }: { session: CallSession; goes: boolean }) {
  const { t } = useTranslation();
  const { orgs, setOrgId } = useOrg();
  const here = usePlace();
  const { callId, orgId, place } = session;
  // Signed out of there, or no longer in that workspace: nowhere to go.
  const opens = place === here ? orgs.some((o) => o.id === orgId) : signedInServers().includes(place);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked once, as it opens.
  useEffect(() => {
    if (!goes || !opens) return;
    leaveHeldScreens(() => {
      const now = callNow();
      if (now?.callId !== callId || now.status === "ended") return;
      if (place !== here) {
        openCallNext(callId);
        return void openWorkspace(place, orgId);
      }
      setOrgId(orgId);
      closeToHome();
      // Not the address that opened this: the same one so soon is taken for a double tap (`pushOnce`).
      router.push(`/call/${callId}?moved=1`);
    });
  }, []);
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [height, setHeight] = useState(0);
  const [faceAt, setFaceAt] = useState<number | null>(null);
  const drop = callDropWords(session.status, session.onHold);
  return (
    <SheetSurface>
      <View
        style={[styles.page, { paddingBottom: insets.bottom + SPACE[8] }]}
        onLayout={(e) => setHeight(e.nativeEvent.layout.height)}
      >
        {height > 0 && faceAt !== null ? <CallerSky glow={faceAt / height} style={StyleSheet.absoluteFill} /> : null}
        <ScrollView alwaysBounceVertical={false} contentContainerStyle={styles.words}>
          <View
            style={[styles.face, { backgroundColor: colors.tonal }]}
            onLayout={({ nativeEvent: { layout } }) => setFaceAt(layout.y + layout.height / 2)}
          >
            {session.face ? (
              <Image source={session.face} style={StyleSheet.absoluteFill} />
            ) : (
              <Icon name="call" size={48} color={colors.ink} />
            )}
          </View>
          <Text variant="display2" style={styles.centred}>
            {session.name || t("mobile.phoneCall.ongoing")}
          </Text>
          <Text variant="callout" tone="muted" style={[styles.centred, styles.clock]}>
            {drop ? t(drop) : <Clock from={session.startedAt} />}
          </Text>
          {session.status === "lost" ? (
            <Button variant="primary" wide label={t("call.problem.tryAgain")} onPress={reconnectCall} />
          ) : null}
        </ScrollView>
        <CallControls>
          <MicControl session={session} />
          <SoundControl disabled={session.status === "connecting"} />
          <RoundControl
            icon="callEnd"
            label={t("mobile.phoneCall.leave")}
            danger
            onPress={() => void leaveCall("left")}
          />
        </CallControls>
      </View>
    </SheetSurface>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  words: { flexGrow: 1, alignItems: "center", justifyContent: "center", gap: SPACE[4], padding: SPACE[6] },
  // The ring's face (`RingPage`).
  face: {
    width: RING_FACE,
    height: RING_FACE,
    borderRadius: RING_FACE * 0.3,
    marginVertical: SPACE[4],
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  centred: { textAlign: "center" },
  clock: { fontVariant: ["tabular-nums"] },
});
