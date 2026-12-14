import { useQuota } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { quotaMeterText, quotaSourceTitle } from "@agenteschat/client/lib/quota";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { GroupedFooter, GroupedHeader, GroupedList, GroupedRow, SkeletonList, useToast } from "@/ui";
import { LoadFailed } from "../shared/FirstUse";
import { errorHaptic, successHaptic } from "../shared/parts";
import { confirmAction } from "./parts";

/**
 * "Limites de uso" of an external agent or an integration app (ADR 0281 and 0251 addenda of 2026-12-14), as the web's
 * dialog, inline in its settings screen: each limit's use and when it resets, read every 15 seconds while shown, then
 * "Zerar cota" after asking, which starts every window of this agent or app again from zero (audited).
 */
export function QuotaSection({
  orgId,
  kind,
  id,
  name,
  onClose,
}: {
  orgId: string;
  kind: "externalAgent" | "integrationApp";
  id: string;
  name: string;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const { read, reset } = useQuota(orgId, kind, id);
  const now = Math.max(Date.now(), read.dataUpdatedAt);
  const resetNow = () =>
    confirmAction({
      title: t("quota.resetTitle", { name }),
      text: t("quota.resetText"),
      action: t("quota.reset"),
      cancel: t("common.cancel"),
      onConfirm: () =>
        reset.mutate(undefined, {
          onSuccess: () => {
            successHaptic();
            toast({ title: t("quota.resetDone", { name }), icon: "check" });
          },
          onError: (err: unknown) => {
            errorHaptic();
            toast({ title: errorText(t, err), icon: "x" });
          },
        }),
    });
  return (
    <>
      <GroupedHeader>{t("quota.title", { name })}</GroupedHeader>
      {read.data ? (
        read.data.map((source) => {
          const title = quotaSourceTitle(t, source);
          return (
            <Fragment key={source.id ?? source.kind}>
              {title ? <GroupedFooter>{title}</GroupedFooter> : null}
              <GroupedList>
                {source.meters.map((m) => {
                  const text = quotaMeterText(t, i18n.language, m, now);
                  return (
                    <GroupedRow
                      key={`${m.what}:${m.window}`}
                      label={text.name}
                      value={text.amount}
                      valueTone={m.limited ? "danger" : "ink"}
                      belowText={m.limited ? `${t("quota.limited")} · ${text.resets}` : text.resets}
                    />
                  );
                })}
              </GroupedList>
            </Fragment>
          );
        })
      ) : read.isError ? (
        <LoadFailed onRetry={() => void read.refetch()} />
      ) : (
        <SkeletonList rows={2} />
      )}
      <GroupedList>
        <GroupedRow
          icon="undo"
          label={t("quota.reset")}
          danger
          disabled={!read.data || reset.isPending}
          onPress={resetNow}
        />
        <GroupedRow icon="x" label={t("common.close")} onPress={onClose} />
      </GroupedList>
      <GroupedFooter>{t("quota.intro")}</GroupedFooter>
    </>
  );
}
