import { useBillingAnswer, useMe } from "@agenteschat/client";
import { ANY_RENEWAL, keptPlan, planFactsOf } from "@agenteschat/client/lib/billing";
import { can } from "@agenteschat/client/lib/permissions";
import { Button, HintLine } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { useOpenBilling } from "@/components/BillingLinkButton";

/**
 * What becomes of the plan of a workspace being deleted, to whoever pays for it: `keptPlan`'s words, and while it
 * renews, the way to the billing page's cancel, which comes back here. Both take managing billing: a payer who no
 * longer does reads the words without them. Unseen, its room kept, until it is known.
 */
export function PlanKept({ orgId }: { orgId: string }) {
  const { t, i18n } = useTranslation();
  const manages = can(
    useMe().data?.organizations.find((o) => o.id === orgId),
    "manage_billing",
  );
  const { answer, loading } = useBillingAnswer(orgId, i18n.language, manages);
  const cancel = useOpenBilling(orgId, "settings", undefined, { page: "cancel" });
  const { line, renews, hint } = keptPlan(t, i18n.language, loading ? ANY_RENEWAL : planFactsOf(answer));
  return (
    <span className="plan-kept" style={{ display: "block", visibility: loading ? "hidden" : undefined }}>
      {hint ? (
        <HintLine name={t("common.about", { label: line })} hint={hint}>
          {line}
        </HintLine>
      ) : (
        line
      )}
      {renews !== null && (renews || manages) && (
        <span className="plan-kept__renews" style={{ display: "block" }}>
          {renews}{" "}
          {manages && (
            <Button variant="link" loading={cancel.isPending} onClick={() => cancel.mutate()}>
              {t("planMove.cancel")}
            </Button>
          )}
        </span>
      )}
    </span>
  );
}
