import { useCaptcha, useSaveCaptcha } from "@agenteschat/client";
import { captchaAvailability, captchaDollars } from "@agenteschat/client/lib/captcha";
import { settingsFrozen } from "@agenteschat/client/lib/deletion";
import { formatInt, formatUsd } from "@agenteschat/client/lib/format";
import { can } from "@agenteschat/client/lib/permissions";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { GroupedFooter, GroupedHeader, GroupedList, GroupedRow, SkeletonList, useToast } from "@/ui";
import { LoadFailed } from "../shared/FirstUse";
import { Meter, ReadOnlyNote, SettingsPage } from "./parts";

/** The phone twin of Challenge recovery: default all-sites, allowance and workspace opt-out only. */
export function CaptchaSettingsScreen() {
  const { t, i18n } = useTranslation();
  const { orgId, org } = useOrg();
  const toast = useToast();
  const settings = useCaptcha(orgId);
  const save = useSaveCaptcha(orgId);
  const editable = can(org, "configure");
  const title = t("settings.captcha.title");
  if (!settings.data) {
    return (
      <SettingsPage title={title}>
        {settings.isError ? <LoadFailed onRetry={() => void settings.refetch()} /> : <SkeletonList rows={4} />}
      </SettingsPage>
    );
  }
  const { policy, usage } = settings.data;
  const enabled = save.isPending && save.variables?.enabled !== undefined ? save.variables.enabled : policy.enabled;
  const availability = captchaAvailability({ ...policy, enabled }, usage);
  const money = (nano: number) => formatUsd(i18n.language, captchaDollars(nano));
  const used = Math.max(0, usage.capNanoUsd - usage.remainingNanoUsd);
  return (
    <SettingsPage title={title} frozen={settingsFrozen(org, "captcha")} readOnly={!editable}>
      {!editable ? <ReadOnlyNote /> : null}
      <GroupedHeader hint={{ name: t("common.about", { label: title }), text: t("settings.captcha.help") }}>
        {t("settings.captcha.enabled")}
      </GroupedHeader>
      <GroupedList>
        <GroupedRow
          icon="shield"
          label={t("settings.captcha.enabled")}
          sub={availability === "unavailable" ? t("settings.captcha.providerMissing") : t("settings.captcha.allSites")}
          subLines={3}
          toggle={enabled}
          disabled={!editable || save.isPending || settingsFrozen(org, "captcha")}
          onPress={() =>
            save.mutate(
              { enabled: !enabled },
              { onError: () => toast({ title: t("settings.captcha.saveFailed"), icon: "x" }) },
            )
          }
        />
      </GroupedList>
      <GroupedFooter>{t("settings.captcha.enabledHelp")}</GroupedFooter>
      <GroupedHeader>{t("settings.captcha.allowance")}</GroupedHeader>
      <GroupedList>
        <Meter
          value={used}
          max={Math.max(usage.capNanoUsd, used)}
          label={t("settings.captcha.meter", { spent: money(usage.spentNanoUsd), cap: money(usage.capNanoUsd) })}
        />
        <GroupedRow label={t("settings.captcha.spent")} value={money(usage.spentNanoUsd)} />
        <GroupedRow
          label={t("settings.captcha.left")}
          value={money(usage.remainingNanoUsd)}
          sub={availability === "exhausted" ? t("settings.captcha.exhausted") : undefined}
          subLines={2}
        />
      </GroupedList>
      <GroupedHeader>{t("settings.captcha.outcomes")}</GroupedHeader>
      <GroupedList>
        {usage.attempts === 0 ? (
          <GroupedRow label={t("settings.captcha.noAttempts")} />
        ) : (
          <>
            <GroupedRow label={t("settings.captcha.accepted")} value={formatInt(i18n.language, usage.accepted)} />
            <GroupedRow label={t("settings.captcha.rejected")} value={formatInt(i18n.language, usage.rejected)} />
            <GroupedRow label={t("settings.captcha.pending")} value={formatInt(i18n.language, usage.pending)} />
          </>
        )}
      </GroupedList>
      <GroupedFooter>{t("settings.captcha.disclosureText")}</GroupedFooter>
    </SettingsPage>
  );
}
