import { type DriveLinkTarget, useDriveLink } from "@agenteschat/client";
import { errorText, knownErrorText } from "@agenteschat/client/lib/errors";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import {
  Button,
  GroupedFooter,
  GroupedHeader,
  IconButton,
  Locked,
  Segmented,
  SheetBar,
  SheetScreen,
  SkeletonList,
  Text,
  useToast,
} from "@/ui";
import { LoadFailed } from "../shared/FirstUse";
import { useOrgId } from "../shared/hooks";
import { copyText, successHaptic } from "../shared/parts";

export function ShareDriveSheet({
  folder,
  onClose,
}: {
  folder: { name: string; id: string } | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <SheetScreen>
      <SheetBar inset title={t("share.title", { name: folder?.name ?? t("drive.title") })} onClose={onClose} />
      <PublicLink target={folder ? { folderId: folder.id } : {}} />
    </SheetScreen>
  );
}

export function PublicLink({ target }: { target: DriveLinkTarget }) {
  const { t, i18n } = useTranslation();
  const [duration, setDuration] = useState("60");
  const toast = useToast();
  const { inspection, change } = useDriveLink(useOrgId(), target);
  const data = inspection.data;
  const link = data?.link;
  if (inspection.isError)
    return (
      <LoadFailed
        title={knownErrorText(t, inspection.error, i18n.language) ?? t("publicLink.failed")}
        onRetry={() => void inspection.refetch()}
      />
    );
  if (!data) return <SkeletonList rows={2} />;
  const failure = (e: unknown) => toast({ title: errorText(t, e, i18n.language), icon: "x" });
  const minutes = Number(duration);
  const publish = () =>
    change.mutate(
      link ? { kind: "change", id: link.id, minutes } : { kind: "publish", minutes, snapshot: data.snapshot },
      {
        onSuccess: () => {
          successHaptic();
          toast({ title: t(link ? "publicLink.changed" : "publicLink.created") });
        },
        onError: failure,
      },
    );
  return (
    <Locked style={styles.fields} when={change.isPending}>
      <GroupedHeader>{t("publicLink.title")}</GroupedHeader>
      <GroupedFooter>{t(target.artifactId ? "publicLink.file" : "publicLink.files")}</GroupedFooter>
      {link ? (
        <>
          <GroupedFooter>
            {t("publicLink.expiry", {
              when: new Date(link.expiresAt).toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "short" }),
            })}
          </GroupedFooter>
          <View style={styles.address}>
            {/* Selectable text on Android can wrap at the slash even with a one-line limit. Copy the full URL below. */}
            <Text
              variant="subhead"
              accessibilityLabel={link.url}
              numberOfLines={1}
              ellipsizeMode="middle"
              style={styles.url}
            >
              {link.url}
            </Text>
            <IconButton
              icon="copy"
              label={t("publicLink.copy")}
              onPress={async () => {
                const ok = await copyText(link.url, {
                  confirm: () => toast({ title: t("share.copied"), icon: "link" }),
                });
                if (ok) successHaptic();
                else toast({ title: t("mobile.app.failed"), icon: "x" });
              }}
            />
          </View>
        </>
      ) : !target.artifactId ? (
        <GroupedFooter>
          {data.count ? t("publicLink.countLabel", { total: data.count }) : t("publicLink.empty")}
        </GroupedFooter>
      ) : null}
      {link || data.count > 0 ? (
        <>
          <Segmented
            wide
            value={duration}
            onChange={setDuration}
            items={[
              { key: "60", label: t("publicLink.hour") },
              { key: "1440", label: t("publicLink.day") },
              { key: "10080", label: t("publicLink.week") },
            ]}
          />
          <Button
            variant="secondary"
            wide
            disabled={inspection.isFetching}
            loading={change.isPending && change.variables?.kind !== "revoke"}
            label={t(link ? "publicLink.change" : "publicLink.create")}
            onPress={publish}
          />
          {link ? (
            <Button
              variant="text"
              danger
              wide
              label={t("publicLink.revoke")}
              loading={change.isPending && change.variables?.kind === "revoke"}
              onPress={() =>
                change.mutate(
                  { kind: "revoke", id: link.id },
                  { onSuccess: () => toast({ title: t("publicLink.revoked") }), onError: failure },
                )
              }
            />
          ) : null}
        </>
      ) : null}
    </Locked>
  );
}
const styles = StyleSheet.create({
  fields: { gap: 12 },
  address: { flexDirection: "row", alignItems: "center", gap: 8 },
  url: { flex: 1, writingDirection: "ltr" },
});
