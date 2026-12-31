import { keys, type PlanMove, useAuthConfig, useBillingAnswer, useMe } from "@agenteschat/client";
import { billingHoldOf, keptPlan, planFactsOf } from "@agenteschat/client/lib/billing";
import { errorText } from "@agenteschat/client/lib/errors";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, GroupedList, GroupedRow, useToast } from "@/ui";
import { useRefetchOnReturn } from "../shared/hooks";
import { Gap } from "./parts";

/**
 * What becomes of a workspace's plan when it is deleted (ADR 0079), as the web says it: to its payer the day it is paid
 * until, then its renewal (`renews`), canceled on the website and never here, since the stores allow no way to a page
 * that takes a payment. To anyone else, that it stays with whoever pays. Null with no plan. Read again back in the app.
 */
export function usePlanKept(orgId: string) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const billed = Boolean(useAuthConfig().data?.billingUrl);
  const org = useMe().data?.organizations.find((o) => o.id === orgId);
  const { answer, loading } = useBillingAnswer(orgId, i18n.language, org?.paysPlan === true);
  useRefetchOnReturn(useCallback(() => qc.invalidateQueries({ queryKey: keys.limits(orgId) }), [qc, orgId]));
  const hold = billingHoldOf(org?.standing);
  if (!billed || !org || hold === "payment" || hold === "ended") return null;
  if (!org.paysPlan) return { mine: false, line: t("deleteOrg.plan"), renews: null, loading: false };
  const { line, renews } = keptPlan(t, i18n.language, planFactsOf(answer));
  const cancel = t("planMove.cancelOnWeb");
  return {
    mine: true,
    line,
    renews: renews === null ? null : renews ? t("common.joinSentences", { a: renews, b: cancel }) : cancel,
    loading,
  };
}

/**
 * The plan on the page that deletes a workspace: `usePlanKept`'s words, the rest behind the ⓘ, then for its payer a
 * button per workspace it can go to; once asked, where it is going.
 */
export function PlanMoveSection({ orgId, plan }: { orgId: string; plan: PlanMove }) {
  const { t } = useTranslation();
  const kept = usePlanKept(orgId);
  if (!kept) return null;
  return (
    <>
      <Gap />
      {/* Unseen, its room kept, until the billing service answers. */}
      <View collapsable={false} aria-hidden={kept.loading} style={{ opacity: kept.loading ? 0 : 1 }}>
        <GroupedList>
          {plan.movedTo ? (
            <GroupedRow
              key="moving"
              icon="wallet"
              label={t("planMove.moving", { name: plan.movedTo })}
              labelLines={0}
            />
          ) : (
            <GroupedRow
              key="plan"
              icon="wallet"
              label={kept.line}
              labelLines={0}
              status={kept.renews ?? undefined}
              subLines={0}
              hint={kept.mine ? { name: t("common.about", { label: kept.line }), text: t("planMove.how") } : undefined}
            />
          )}
        </GroupedList>
      </View>
      {plan.movedTo || plan.targets.length === 0 ? null : (
        <View style={styles.moves}>
          <PlanMoveButtons plan={plan} />
        </View>
      )}
    </>
  );
}

/** A button per workspace the plan can go to: the one asked busy, every one disabled meanwhile, a refusal as a toast. */
export function PlanMoveButtons({ plan, size }: { plan: PlanMove; size?: "sm" }) {
  const { t } = useTranslation();
  const toast = useToast();
  const { move } = plan;
  return plan.targets.map((to) => (
    <Button
      key={to.id}
      variant="secondary"
      size={size}
      wide
      wrap
      label={t("planMove.button", { name: to.name })}
      loading={move.isPending && move.variables === to.id}
      disabled={move.isPending}
      onPress={() => plan.start(to, (error) => toast({ title: errorText(t, error), icon: "x" }))}
    />
  ));
}

const styles = StyleSheet.create({
  moves: { gap: 8, paddingTop: 12 },
});
