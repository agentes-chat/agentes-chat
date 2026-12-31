import { keys, type PlanMove, useAuthConfig, useBillingAnswer, useMe } from "@agenteschat/client";
import { ANY_RENEWAL, billingHoldOf, keptPlan, planFactsOf } from "@agenteschat/client/lib/billing";
import { errorText } from "@agenteschat/client/lib/errors";
import { joinSentences } from "@agenteschat/client/lib/format";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, GroupedList, GroupedRow, useToast } from "@/ui";
import { useRefetchOnReturn } from "../shared/hooks";
import { Gap } from "./parts";

/**
 * What becomes of a workspace's plan when it is deleted (ADR 0079), as the web says it: to its payer the day it is paid
 * until (`line`), then its renewal and where that is canceled (`renewal`), on the website and never here, since the
 * stores allow no way to a page that takes a payment. To anyone else, that it stays with whoever pays. Null with no
 * plan. While `loading`, the words that take the most room, to be drawn unseen. Read again back in the app. `stays`:
 * they say that the plan goes on, which the deletion's request then says too (`planStays`).
 */
export function usePlanKept(orgId: string) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const billed = Boolean(useAuthConfig().data?.billingUrl);
  const org = useMe().data?.organizations.find((o) => o.id === orgId);
  const { answer, loading } = useBillingAnswer(orgId, i18n.language, org?.paysPlan === true);
  useRefetchOnReturn(useCallback(() => qc.invalidateQueries({ queryKey: keys.limits(orgId) }), [qc, orgId]));
  if (!billed || !org || billingHoldOf(org.standing) !== null) return null;
  if (!org.paysPlan) return { mine: false, line: t("deleteOrg.plan"), loading: false, stays: true };
  const facts = loading ? ANY_RENEWAL : planFactsOf(answer);
  const { line, renews, hint } = keptPlan(t, i18n.language, facts);
  const renewal = renews === null ? undefined : joinSentences(t, renews, t("planMove.cancelOnWeb"));
  return { mine: true, line, renewal, hint, loading, stays: !loading && !facts?.late };
}

/**
 * The plan on the page that deletes a workspace: `usePlanKept`'s words, the rest behind the ⓘ, then for its payer a
 * button per workspace it can go to; once asked, where it is going.
 */
export function PlanMoveSection({ plan, kept }: { plan: PlanMove; kept: ReturnType<typeof usePlanKept> }) {
  const { t } = useTranslation();
  if (!kept) return null;
  return (
    <>
      <Gap />
      {/* Unseen and out of reach (Android presses what is transparent), its room kept, until the billing service answers. */}
      <View
        collapsable={false}
        aria-hidden={kept.loading}
        pointerEvents={kept.loading ? "none" : "auto"}
        style={{ opacity: kept.loading ? 0 : 1 }}
      >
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
              label={kept.renewal ? `${kept.line}\n${kept.renewal}` : kept.line}
              labelLines={0}
              hint={kept.hint ? { name: t("common.about", { label: kept.line }), text: kept.hint } : undefined}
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
