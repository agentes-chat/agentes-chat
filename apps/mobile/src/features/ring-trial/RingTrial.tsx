import { useMe } from "@agenteschat/client";
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from "expo-audio";
import Constants from "expo-constants";
import { useCallback, useEffect, useState } from "react";
import { Modal, ScrollView, Share, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSessionCookie } from "@/lib/auth";
import { useServer } from "@/lib/server";
import { useOrgGate } from "@/providers/org";
import { useSession } from "@/providers/session";
import { Button, Text, useTheme } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { ringTrial } from "./native";

/** The trial's words, English and Portuguese side by side: whoever holds the phone reads one of them. */
const WORDS = {
  open: "Ring trial",
  close: "Close / Fechar",
  mic: "1. Allow microphone / Permitir microfone",
  address: "2. Send push address / Enviar endereço",
  now: "Ring now / Tocar agora",
  soon: "Ring in 10 s / Tocar em 10 s",
  log: "Send log / Enviar registro",
  atOnce: "Mode B is on, go to A / Modo B ligado, voltar ao A",
  connected: "Mode A is on, go to B / Modo A ligado, ir ao B",
  clean: "Clean this phone / Limpar este telefone",
  cleaned: "Clean. Now sign out and delete the app. / Limpo. Agora saia da conta e apague o app.",
} as const;
const yes = (ok: boolean) => (ok ? "OK" : "--");
/** The system's sheet, which also holds Copy: what leaves the phone goes by whatever app its owner reaches us with. */
const share = (message: string) => Share.share({ message }).catch(() => undefined);

/** Over the whole app, signed in or not: what the trial needs, its buttons and its log. */
export function RingTrial() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { signedIn, pending } = useSession();
  const orgId = useOrgGate().state?.orgId;
  const meId = useMe().data?.user.id;
  const server = useServer();
  const cookie = useSessionCookie();
  const [open, setOpen] = useState(false);
  const [cleaned, setCleaned] = useState(false);
  const [mic, setMic] = useState(false);
  const [now, setNow] = useState({ log: "", pushReady: false, answerAtOnce: false });
  const ready = signedIn && Boolean(orgId && meId && cookie);

  useEffect(() => {
    // Never erased from here: the app may only fail to read its session, as on a locked phone. Signing out erases it.
    if (cleaned || pending || !signedIn || !orgId || !meId || !cookie) return;
    const version = Constants.expoConfig?.version ?? "";
    void ringTrial?.setSignIn(JSON.stringify({ server: server.replace(/\/+$/, ""), orgId, meId, cookie, version }));
  }, [cleaned, pending, signedIn, server, orgId, meId, cookie]);

  const read = useCallback(async () => {
    if (!ringTrial) return;
    setNow(await ringTrial.state());
    setMic((await getRecordingPermissionsAsync()).granted);
  }, []);
  useEffect(() => {
    if (!open) return;
    void read();
    const every = setInterval(() => void read(), 1000);
    return () => clearInterval(every);
  }, [open, read]);

  if (!ringTrial) return null;
  const trial = ringTrial;
  const button = (label: string, onPress: () => unknown, disabled = false) => (
    <Button
      variant="secondary"
      size="sm"
      label={label}
      disabled={disabled}
      onPress={() => void Promise.resolve(onPress()).then(read)}
    />
  );
  return (
    <>
      <View pointerEvents="box-none" style={[styles.corner, { top: insets.top }]}>
        <Button variant="secondary" size="sm" label={WORDS.open} onPress={() => setOpen(true)} />
      </View>
      <Modal visible={open} animationType="none" onRequestClose={() => setOpen(false)}>
        <View
          style={[styles.page, { backgroundColor: colors.bg, paddingTop: insets.top, paddingBottom: insets.bottom }]}
        >
          {button(WORDS.close, () => setOpen(false))}
          <Text variant="footnote">
            {`Signed in / Conta: ${yes(ready)}   Microphone / Microfone: ${yes(mic)}   Push: ${yes(now.pushReady)}`}
          </Text>
          {button(WORDS.mic, requestRecordingPermissionsAsync, mic)}
          {button(
            WORDS.address,
            async () => {
              const address = await trial.pushAddress();
              if (address) await share(address);
            },
            !now.pushReady,
          )}
          <View style={styles.pair}>
            {button(WORDS.now, () => trial.ring(0), !ready)}
            {button(WORDS.soon, () => trial.ring(10), !ready)}
          </View>
          {button(now.answerAtOnce ? WORDS.atOnce : WORDS.connected, () => trial.setAnswerAtOnce(!now.answerAtOnce))}
          {button(WORDS.log, () => share(now.log))}
          <ScrollView style={styles.log}>
            <Text variant="footnote" selectable>
              {cleaned ? WORDS.cleaned : now.log.split("\n").reverse().join("\n")}
            </Text>
          </ScrollView>
          {button(WORDS.clean, () => {
            setCleaned(true);
            return trial.clean();
          })}
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  corner: { position: "absolute", left: 0, right: 0, alignItems: "center" },
  page: { flex: 1, paddingHorizontal: SPACE[4], gap: SPACE[2] },
  pair: { flexDirection: "row", gap: SPACE[2] },
  log: { flex: 1 },
});
