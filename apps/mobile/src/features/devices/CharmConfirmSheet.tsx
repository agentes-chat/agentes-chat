import { useConfirmGadget, useDenyGadget, useGadgetPairRequest, useMe } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, TextInput, View } from "react-native";
import { useOrgId } from "@/providers/org";
import {
  Button,
  EmptyState,
  fieldText,
  GroupedField,
  GroupedList,
  Locked,
  Notice,
  SheetScreen,
  SkeletonList,
  Text,
  useTheme,
} from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { LoadFailed } from "../shared/FirstUse";
import { charmGone } from "./logic";

/**
 * A Charm asks to connect (ADR 0295), the phone's twin of the web's confirmation: the code to compare with the
 * Charm's screen, the name to give it, then Accept or "It wasn't me", for the workspace open here. Opened by the
 * request's notification and by the inbox's row.
 */
export function CharmConfirmSheet({ code, onClose }: { code: string; onClose: () => void }) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const orgId = useOrgId();
  const me = useMe();
  const request = useGadgetPairRequest(code);
  const confirm = useConfirmGadget();
  const deny = useDenyGadget();
  const [name, setName] = useState<string | null>(null);
  const [ended, setEnded] = useState<"confirmed" | "denied" | "gone" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const firstName = me.data?.user.name.trim().split(/\s+/)[0] ?? "";
  const shownName = name ?? (firstName ? t("mobile.charm.defaultName", { name: firstName }) : "Charm");
  const busy = confirm.isPending || deny.isPending;
  const fail = (err: unknown) => (charmGone(err) ? setEnded("gone") : setError(errorText(t, err)));

  if (ended || (request.isError && charmGone(request.error))) {
    const which = ended ?? "gone";
    return (
      <SheetScreen fit>
        <EmptyState
          title={t(`mobile.charm.${which}.title`)}
          subtitle={t(`mobile.charm.${which}.text`)}
          action={<Button variant="primary" wide label={t("mobile.common.close")} onPress={onClose} />}
        />
      </SheetScreen>
    );
  }
  if (request.isError)
    return (
      <SheetScreen fit>
        <LoadFailed onRetry={() => void request.refetch()} />
      </SheetScreen>
    );
  if (!request.data)
    return (
      <SheetScreen fit>
        <SkeletonList rows={3} />
      </SheetScreen>
    );

  const info = request.data;
  return (
    <SheetScreen fit>
      <View style={styles.stack}>
        <Text variant="title2" accessibilityRole="header">
          {t("mobile.charm.title")}
        </Text>
        <Text variant="small" tone="muted">
          {t("mobile.charm.lead")}
        </Text>
        <Text variant="display" style={styles.code} accessibilityLabel={`${t("mobile.charm.code")}: ${info.userCode}`}>
          {info.userCode}
        </Text>
        {info.model ? (
          <Text variant="small" tone="muted">
            {t("mobile.charm.model", { model: info.model, firmware: info.firmware || "—" })}
          </Text>
        ) : null}
        <Notice tone="neutral" icon="info">
          {t("mobile.charm.warning")}
        </Notice>
        <Locked when={busy}>
          <GroupedList>
            <GroupedField label={t("mobile.charm.name")}>
              <TextInput
                value={shownName}
                onChangeText={setName}
                maxLength={60}
                accessibilityLabel={t("mobile.charm.name")}
                style={[fieldText("callout"), styles.input, { color: c.ink }]}
              />
            </GroupedField>
          </GroupedList>
        </Locked>
        {error ? (
          <Notice tone="danger" icon="x">
            {error}
          </Notice>
        ) : null}
        <View style={styles.acts}>
          <Button
            variant="primary"
            wide
            label={t("mobile.charm.accept")}
            loading={confirm.isPending}
            disabled={busy}
            onPress={() => {
              setError(null);
              confirm.mutate(
                { orgId, userCode: code, name: shownName.trim() || undefined },
                { onSuccess: () => setEnded("confirmed"), onError: fail },
              );
            }}
          />
          <Button
            variant="ghost"
            wide
            label={t("mobile.charm.deny")}
            loading={deny.isPending}
            disabled={busy}
            onPress={() => {
              setError(null);
              deny.mutate(code, { onSuccess: () => setEnded("denied"), onError: fail });
            }}
          />
        </View>
      </View>
    </SheetScreen>
  );
}

const styles = StyleSheet.create({
  stack: { gap: SPACE[3] },
  code: { textAlign: "center", letterSpacing: 4 },
  input: { flex: 1, paddingVertical: SPACE[3], paddingHorizontal: 0 },
  acts: { gap: SPACE[2] },
});
