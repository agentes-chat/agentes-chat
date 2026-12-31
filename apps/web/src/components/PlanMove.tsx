import { type PlanMove, useBillingAnswer } from "@agenteschat/client";
import { keptPlan, planFactsOf } from "@agenteschat/client/lib/billing";
import { Button, HintLine, Icon } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { useOpenBilling } from "@/components/BillingLinkButton";
import "./plan-move.css";

/** A button per workspace the plan can go to, the one asked busy and every one disabled meanwhile. */
export function PlanMoveButtons({ plan, size }: { plan: PlanMove; size?: "sm" }) {
  const { t } = useTranslation();
  const { move } = plan;
  return plan.targets.map((to) => (
    <Button
      key={to.id}
      type="button"
      size={size}
      loading={move.isPending && move.variables === to.id}
      disabled={move.isPending}
      onClick={() => plan.start(to)}
    >
      {t("planMove.button", { name: to.name })}
    </Button>
  ));
}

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
    <span className="plan-kept" data-pending={loading ? "" : undefined}>
      <HintLine name={t("common.about", { label: line })} hint={t("planMove.how")}>
        {line}
      </HintLine>
      {renews !== null && (
        <span className="plan-kept__renews">
          {renews}{" "}
          <Button variant="link" loading={cancel.isPending} onClick={() => cancel.mutate()}>
            {t("planMove.cancel")}
          </Button>
        </span>
      )}
    </span>
  );
}

/**
 * The payer's line in the dialog that deletes the workspace: what becomes of the plan, with a button per workspace of
 * theirs it can go to under it; once asked, where it is going.
 */
export function PlanMoveLine({ orgId, plan }: { orgId: string; plan: PlanMove }) {
  const { t } = useTranslation();
  return (
    <li className="ac-iconline">
      <Icon name="coin" size={16} />
      {plan.movedTo ? (
        <span role="status">{t("planMove.moving", { name: plan.movedTo })}</span>
      ) : (
        <div>
          <PlanKept orgId={orgId} />
          {plan.targets.length > 0 && (
            <div className="deletion-acts">
              <PlanMoveButtons plan={plan} size="sm" />
            </div>
          )}
        </div>
      )}
    </li>
  );
}
