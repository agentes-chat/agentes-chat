import { useBillingAnswer } from "@agenteschat/client";
import { keptPlan, planFactsOf } from "@agenteschat/client/lib/billing";
import { Button, HintLine } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { useOpenBilling } from "@/components/BillingLinkButton";

/** Holds the lines' room while the billing service answers: a renewal, whose lines are the most. */
const ANY_RENEWAL = { name: "", next: { on: "2027-12-31", amount: "$000" } };

/**
 * What becomes of the plan of a workspace being deleted, to whoever pays for it: `keptPlan`'s words, and while it
 * renews, the way to the billing page's cancel, which comes back here. Unseen, its room kept, until it is known.
 */
export function PlanKept({ orgId }: { orgId: string }) {
  const { t, i18n } = useTranslation();
  const { answer, loading } = useBillingAnswer(orgId, i18n.language, true);
  const cancel = useOpenBilling(orgId, "settings", undefined, { page: "cancel" });
  const { line, renews } = keptPlan(t, i18n.language, loading ? ANY_RENEWAL : planFactsOf(answer));
  return (
    <span className="plan-kept" style={{ display: "block", visibility: loading ? "hidden" : undefined }}>
      <HintLine name={t("common.about", { label: line })} hint={t("planMove.how")}>
        {line}
      </HintLine>
      {renews !== null && (
        <span className="plan-kept__renews" style={{ display: "block" }}>
          {renews}{" "}
          <Button variant="link" loading={cancel.isPending} onClick={() => cancel.mutate()}>
            {t("planMove.cancel")}
          </Button>
        </span>
      )}
    </span>
  );
}
