import { useCaptcha, useSaveCaptcha } from "@agenteschat/client";
import { captchaAvailability, captchaDollars } from "@agenteschat/client/lib/captcha";
import { settingsFrozen } from "@agenteschat/client/lib/deletion";
import { formatInt, formatUsd } from "@agenteschat/client/lib/format";
import { can } from "@agenteschat/client/lib/permissions";
import { Card, CardHeader, Meter, SettingRow, SettingRows, Switch } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

/** Automatic browser verification: the workspace's switch, allowance and disclosures, never provider credentials. */
export function CaptchaSettingsSection() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const settings = useCaptcha(org.id);
  const save = useSaveCaptcha(org.id);
  const toast = useToast();
  const editable = can(org, "configure");
  if (!settings.data) {
    return settings.isError ? (
      <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />
    ) : (
      <LoadingList count={3} avatar={false} trailing />
    );
  }
  const { policy, usage } = settings.data;
  const shown = save.isPending && save.variables?.enabled !== undefined ? save.variables.enabled : policy.enabled;
  const availability = captchaAvailability({ ...policy, enabled: shown }, usage);
  const money = (nano: number) => formatUsd(i18n.language, captchaDollars(nano));
  const spent = money(usage.spentNanoUsd);
  const cap = money(usage.capNanoUsd);
  const used = Math.max(0, usage.capNanoUsd - usage.remainingNanoUsd);
  const off = !editable || save.isPending || settingsFrozen(org, "captcha");
  return (
    <>
      {!editable && <p className="page__note">{t("settings.readOnly")}</p>}
      <Card aria-labelledby="captcha-policy">
        <CardHeader
          id="captcha-policy"
          title={t("settings.captcha.title")}
          hint={{ name: t("common.about", { label: t("settings.captcha.title") }), text: t("settings.captcha.help") }}
        />
        <SettingRows>
          <SettingRow
            id="captcha-enabled"
            title={t("settings.captcha.enabled")}
            hint={t("settings.captcha.enabledHelp")}
            status={availability === "unavailable" ? t("settings.captcha.providerMissing") : undefined}
          >
            <Switch
              checked={shown}
              disabled={off}
              aria-label={t("settings.captcha.enabled")}
              onCheckedChange={(enabled) =>
                save.mutate({ enabled }, { onError: () => toast.show(t("settings.captcha.saveFailed"), "error") })
              }
            />
          </SettingRow>
          <SettingRow
            title={t("settings.captcha.allSites")}
            status={
              availability === "exhausted"
                ? t("settings.captcha.exhausted")
                : availability === "disabled"
                  ? t("settings.captcha.disabled")
                  : availability === "ready"
                    ? t("settings.captcha.providerReady")
                    : undefined
            }
          />
        </SettingRows>
      </Card>
      <Card aria-labelledby="captcha-allowance">
        <CardHeader
          id="captcha-allowance"
          title={t("settings.captcha.allowance")}
          hint={{
            name: t("common.about", { label: t("settings.captcha.allowance") }),
            text: t("settings.captcha.remaining", { amount: money(usage.remainingNanoUsd) }),
          }}
        />
        <SettingRows>
          <SettingRow title={t("settings.captcha.meter", { spent, cap })}>
            <Meter value={used} max={Math.max(usage.capNanoUsd, used)} label={t("settings.captcha.allowance")} />
          </SettingRow>
          <SettingRow title={t("settings.captcha.spent")} status={spent} />
          <SettingRow title={t("settings.captcha.left")} status={money(usage.remainingNanoUsd)} />
        </SettingRows>
      </Card>
      <Card aria-labelledby="captcha-outcomes">
        <CardHeader id="captcha-outcomes" title={t("settings.captcha.outcomes")} />
        {usage.attempts === 0 ? (
          <p className="page__note">{t("settings.captcha.noAttempts")}</p>
        ) : (
          <SettingRows>
            <SettingRow title={t("settings.captcha.accepted")} status={formatInt(i18n.language, usage.accepted)} />
            <SettingRow title={t("settings.captcha.rejected")} status={formatInt(i18n.language, usage.rejected)} />
            <SettingRow title={t("settings.captcha.pending")} status={formatInt(i18n.language, usage.pending)} />
          </SettingRows>
        )}
      </Card>
      <Card aria-labelledby="captcha-disclosures">
        <CardHeader
          id="captcha-disclosures"
          title={t("settings.captcha.disclosures")}
          hint={{
            name: t("common.about", { label: t("settings.captcha.disclosures") }),
            text: t("settings.captcha.disclosureText"),
          }}
        />
      </Card>
    </>
  );
}
