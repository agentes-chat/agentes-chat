import { useAuthConfig, useBillingAnswer } from "@agenteschat/client";
import { type BillingHold, billingHoldOf, planFactsOf } from "@agenteschat/client/lib/billing";
import { can } from "@agenteschat/client/lib/permissions";
import { type ButtonProps, SettingNote } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { BillingLinkButton, useOpenBilling } from "@/components/BillingLinkButton";
import { useOrg } from "@/components/org-context";
import { UNSEEN } from "@/components/Standing";
import { usePaidReturn } from "@/lib/paid-return";
import { useToast } from "@/lib/toast";
import "./hold-plan.css";

// Apart from `BillingLinkButton.tsx`: the hold's banner is in the first load and says this itself.

/**
 * What stands in place of a way to a plan while this workspace, still held, already has one (ADR 0079): that it was
 * paid, or by its name that it is in force here, as the hold's banner says. Null when there is one to get. `loading`:
 * the billing service hasn't answered whoever manages billing, so neither is known.
 */
export function useHoldLifting() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const hold = billingHoldOf(org.standing);
  const paid = usePaidReturn(org.id, hold !== null);
  // A plan whose payment failed (`unpaid`) is still named, and its button is the fix.
  const asks = !paid && (hold === "payment" || hold === "ended") && can(org, "manage_billing");
  const { answer, loading } = useBillingAnswer(org.id, i18n.language, asks);
  const name = asks ? planFactsOf(answer)?.name : undefined;
  return {
    words: paid ? t("standing.billing.paid") : name ? t("sparePlan.on", { name }) : null,
    loading: asks && loading,
  };
}

/** The hold's way to the billing service, or in its place and as tall, that the plan is here (`useHoldLifting`). */
export function HoldPlanButton({ orgId, ...button }: { orgId: string } & Omit<ButtonProps, "onClick" | "loading">) {
  const { words, loading } = useHoldLifting();
  if (words) return <span className="hold-words">{words}</span>;
  return <BillingLinkButton orgId={orgId} from="hold" {...button} {...(loading && UNSEEN)} />;
}

/**
 * A plan a workspace with no agentes.chat plan in force can't use, in place of its steps: why, and the way to that
 * plan for whoever pays (anyone else reads who can). A hold stops the Model Gateway for keys too, so no key is offered
 * as a way around it.
 */
export function PlanHold({ hold }: { hold: BillingHold }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const billingUrl = useAuthConfig().data?.billingUrl;
  const canPay = can(org, "manage_billing") && Boolean(billingUrl);
  return (
    <>
      <SettingNote icon="alert">{t("connectAi.billing")}</SettingNote>
      {canPay ? (
        <span className="ac-acts">
          <HoldPlanButton orgId={org.id} size="sm" variant="primary">
            {t(`standing.billing.cta.${hold}`)}
          </HoldPlanButton>
        </span>
      ) : (
        <SettingNote icon="lock">{t("standing.billing.askAdmin")}</SettingNote>
      )}
    </>
  );
}

/**
 * A toast for something only an agentes.chat plan opens: its words, with the way to the plan for whoever pays here
 * (or that it is here already), or who can sort it out for anyone else.
 */
export function usePlanToast() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const open = useOpenBilling(org.id, "hold");
  const { words } = useHoldLifting();
  const billingUrl = useAuthConfig().data?.billingUrl;
  const canPay = can(org, "manage_billing") && Boolean(billingUrl);
  const hold = billingHoldOf(org.standing) ?? "payment";
  return (text: string) =>
    canPay && !words
      ? toast.show(text, "info", { label: t(`standing.billing.cta.${hold}`), run: () => open.mutate() })
      : toast.show(text, "info", undefined, words ?? t("standing.billing.askAdmin"));
}
