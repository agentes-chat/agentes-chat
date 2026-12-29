import { keys, useApi, useAuthConfig, useBillingAnswer, useMachines, useWorkspaceLimits } from "@agenteschat/client";
import {
  billingHoldOf,
  heldPlan,
  latePayment,
  nextChargeText,
  planEndText,
  planFactsOf,
  planLine,
} from "@agenteschat/client/lib/billing";
import { billingMeters } from "@agenteschat/client/lib/limits";
import { computerStorage } from "@agenteschat/client/lib/machines";
import { can } from "@agenteschat/client/lib/permissions";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { paysHere } from "@/lib/store";
import { useOrg } from "@/providers/org";
import {
  EmptyState,
  GROUPED_ROW,
  GroupedFooter,
  GroupedList,
  GroupedRow,
  Notice,
  SkeletonList,
  Text,
  useToast,
  weights,
} from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { openPage } from "../ai/parts";
import { useRefetchOnReturn } from "../shared/hooks";
import { Gap, Meter, SettingsPage } from "./parts";

/**
 * Whether this phone lists Plan and billing: for who manages billing, where a billing service runs, and never on the
 * iPhone (`store-rules.ts`).
 */
export function useBillingShown(): boolean {
  const { org } = useOrg();
  return Boolean(useAuthConfig().data?.billingUrl) && paysHere(can(org, "manage_billing"));
}

/**
 * Settings › Plan and billing (ADR 0079), as the web's: the plan and its next charge (or the day it ends) as the billing
 * service answers them, people and storage against the plan's limits, and the way to that service, where the card, the
 * invoices and cancelling are. A late payment, or the workspace held for its plan, leads the page with its one button,
 * for whoever pays.
 */
export function BillingScreen() {
  const { t, i18n } = useTranslation();
  const { orgId, org } = useOrg();
  const api = useApi();
  const toast = useToast();
  const qc = useQueryClient();
  const shown = useBillingShown();
  const limits = useWorkspaceLimits(orgId, shown);
  const { answer, loading } = useBillingAnswer(orgId, i18n.language, shown);
  const computer = computerStorage(useMachines(orgId, shown).data?.find((m) => m.kind === "managed")?.disk ?? null);
  const open = useMutation({
    mutationFn: () => api.orgs.billingLink(orgId, "settings"),
    onSuccess: ({ url }) => openPage(url),
    onError: () => toast({ title: t("billing.failed"), icon: "x" }),
    meta: { silent: true },
  });
  // The billing service's answer is under the limits' key: both are read again, back from its page (paid by then) too.
  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: keys.limits(orgId) }), [qc, orgId]);
  useRefetchOnReturn(refresh);
  const title = t("settings.section.billing");
  if (!shown)
    return (
      <SettingsPage title={title}>
        <EmptyState size="page" icon="wallet" title={t("common.gone")} />
      </SettingsPage>
    );
  if (limits.isPending || loading)
    return (
      <SettingsPage title={title}>
        <SkeletonList rows={4} />
      </SettingsPage>
    );
  const plan = planFactsOf(answer);
  const charge = nextChargeText(t, i18n.language, plan);
  const ends = planEndText(i18n.language, plan);
  // The phone has no banner over the app: a hold is said here.
  const hold = billingHoldOf(org?.standing);
  const payer = limits.data?.members.payer;
  const notice = hold ? heldPlan(t, hold, payer) : latePayment(t, i18n.language, plan, payer);
  const meters = limits.data ? billingMeters(t, i18n.language, limits.data, computer?.usedGb ?? null) : [];
  return (
    <SettingsPage title={title} onRefresh={refresh}>
      <Gap />
      {notice ? (
        <Notice
          icon="alert"
          style={styles.notice}
          action={
            notice.mine
              ? {
                  label: t(`standing.billing.cta.${hold ?? "unpaid"}`),
                  onPress: () => open.mutate(),
                  loading: open.isPending,
                }
              : undefined
          }
        >
          <Text variant="small" tone="ink" style={styles.title}>
            {notice.title}
          </Text>
          {notice.text ? (
            <Text variant="small" tone="ink2">
              {notice.text}
            </Text>
          ) : null}
        </Notice>
      ) : null}
      {plan ? (
        <>
          <GroupedList>
            <GroupedRow label={t("billing.plan")} value={planLine(t, plan.name, plan.period)} />
            {charge ? <GroupedRow label={t("billing.nextCharge")} value={charge} /> : null}
            {ends ? <GroupedRow label={t("billing.ends")} value={ends} /> : null}
          </GroupedList>
          <Gap />
        </>
      ) : null}
      {meters.length > 0 ? (
        <>
          <GroupedList>
            {meters.map((m) => (
              <View key={m.key} style={styles.meter}>
                <View style={styles.words}>
                  <Text>{m.name}</Text>
                  <Text tone="muted" style={styles.value}>
                    {m.value}
                  </Text>
                </View>
                {m.limit !== null ? <Meter value={m.used} max={m.limit} label={m.name} /> : null}
                {m.note ? (
                  <Text variant="footnote" tone="muted">
                    {m.note}
                  </Text>
                ) : null}
              </View>
            ))}
          </GroupedList>
          <Gap />
        </>
      ) : null}
      <GroupedList>
        <GroupedRow icon="out" label={t("billing.open")} disabled={open.isPending} onPress={() => open.mutate()} />
      </GroupedList>
      <GroupedFooter>{t("settings.sectionText.billing")}</GroupedFooter>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  meter: { gap: SPACE[2], paddingHorizontal: GROUPED_ROW.padX, paddingVertical: SPACE[3] },
  words: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", columnGap: SPACE[4] },
  value: { flexShrink: 1, textAlign: "right", fontVariant: ["tabular-nums"] },
  notice: { marginBottom: SPACE[4] },
  title: { fontWeight: weights.semibold },
});
