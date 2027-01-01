import { errorText } from "@agenteschat/client/lib/errors";
import { type OwnAccount, takingLine } from "@agenteschat/client/lib/workspace-app-lending";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, Sheet, Text, useToast } from "@/ui";
import { SPACE } from "@/ui/rhythm";

/** An account of mine, or null: what I can see. */
export type Taking = OwnAccount | null;

/** Before something of mine is taken back: what stops now and what may remain, on a sheet from the foot (ADR 0409 §8). */
export function TakingBack({
  app,
  what,
  of,
  open,
  takes,
  pending,
  onClose,
}: {
  app: { id: string; name: string };
  what: Taking;
  /** Which one of many of a kind, as its list calls it. */
  of?: string | undefined;
  open: boolean;
  takes: () => Promise<unknown>;
  pending: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const takeBack = () =>
    void takes()
      .catch((error) => toast({ title: errorText(t, error), icon: "x" }))
      .finally(onClose);
  return (
    <Sheet open={open} onClose={onClose}>
      <Text variant="title" accessibilityRole="header">
        {what
          ? t("workspaceApps.lending.taking", { account: of ?? what.account, app: app.name })
          : t("workspaceApps.lending.view.taking", { app: app.name })}
      </Text>
      <Text tone="muted">{what ? takingLine(t, app.name, what) : t("workspaceApps.lending.view.takingLine")}</Text>
      <View style={styles.buttons}>
        <Button
          variant="primary"
          wide
          label={t("workspaceApps.lending.takeBack")}
          disabled={pending}
          loading={pending}
          onPress={takeBack}
        />
        <Button variant="secondary" wide label={t("workspaceApps.lending.keep")} disabled={pending} onPress={onClose} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  buttons: { gap: SPACE[2], paddingTop: SPACE[2] },
});
