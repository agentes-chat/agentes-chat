import { useRelayOpen } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { connectOnWebLink, useRelayWatch } from "@agenteschat/client/lib/relay";
import * as Clipboard from "expo-clipboard";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Share, StyleSheet, View } from "react-native";
import { useServer } from "@/lib/server";
import { Button, Text, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { Page } from "../me/parts";
import { useOrgId } from "../shared/hooks";
import { useAnnounceConnected } from "./connect";
import { connectorsHref } from "./nav";

/** The sign-in pages waiting to be handed to a computer, by their sign-in: kept here, never in a screen's address. */
const pending = new Map<string, string>();

/** The hand-off screen for a sign-in through the computer (`ComputerHandoffScreen`). */
export function openComputerHandoff(input: {
  authorizeUrl: string;
  pendingId: string;
  name: string;
  service?: string;
}) {
  pending.set(input.pendingId, input.authorizeUrl);
  router.push(
    connectorsHref("/computer", { pending: input.pendingId, name: input.name, service: input.service }) as never,
  );
}

/**
 * A sign-in through the computer started on the phone (ADR 0298): the vendor sends it back only to an app on a
 * computer, and none on the phone can catch it. A desktop app of the person's that answered opens it in its computer's
 * browser ("Open on Ana's MacBook"), and the screen closes once it connected there; with none, the link to this
 * service in agentes.chat on the web, to copy or share to a computer.
 */
export function ComputerHandoffScreen({
  pendingId,
  name,
  service,
}: {
  pendingId: string;
  name: string;
  service?: string;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const orgId = useOrgId();
  const server = useServer();
  const announce = useAnnounceConnected();
  const { devices, done } = useRelayWatch(pendingId);
  const open = useRelayOpen(orgId);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const authorizeUrl = pending.get(pendingId);
  const link = connectOnWebLink(server, orgId, service);
  const ready = devices.filter((d) => !d.busy);

  const announced = useRef(false);
  useEffect(() => {
    if (!done?.connectionId || announced.current) return;
    announced.current = true;
    pending.delete(pendingId);
    void announce(done.connectionId, done.outcome ?? "connected");
    router.back();
  }, [done, announce, pendingId]);

  const said = done?.error
    ? t("connectFlow.computer.failed", { name })
    : sentTo
      ? t("connectFlow.computer.openedOn", { device: sentTo })
      : ready.length > 0
        ? t("connectFlow.computer.ready", { device: ready.map((d) => d.device).join(", ") })
        : null;

  return (
    <Page title={name}>
      <View style={styles.box}>
        <Text variant="callout">{t("connectFlow.computer.phone.text", { name })}</Text>
        {said ? (
          <Text variant="footnote" tone="faint" accessibilityLiveRegion="polite">
            {said}
          </Text>
        ) : null}
        {authorizeUrl && !done?.error
          ? ready.map((d) => (
              <Button
                key={d.deviceId}
                variant="primary"
                label={t("connectFlow.computer.openOn", { device: d.device })}
                loading={open.isPending && open.variables?.deviceId === d.deviceId}
                onPress={() =>
                  open.mutate(
                    { pendingId, authorizeUrl, deviceId: d.deviceId },
                    {
                      onSuccess: () => setSentTo(d.device),
                      onError: (error) => toast({ title: errorText(t, error), icon: "x" }),
                    },
                  )
                }
              />
            ))
          : null}
        <Button
          variant={ready.length > 0 ? "secondary" : "primary"}
          label={t("connectFlow.computer.phone.copy")}
          onPress={() =>
            void Clipboard.setStringAsync(link).then(() => toast({ title: t("connectFlow.computer.phone.copied") }))
          }
        />
        <Button
          variant="secondary"
          label={t("connectFlow.computer.phone.share")}
          onPress={() => void Share.share({ message: link }).catch(() => undefined)}
        />
      </View>
    </Page>
  );
}

const styles = StyleSheet.create({
  box: { gap: 16, paddingHorizontal: 16, paddingTop: 24 },
});
