import type { OrgSummary } from "@agenteschat/client";
import { sparePlanText } from "@agenteschat/client/lib/billing";
import { type ComponentProps, cloneElement, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { BillingLinkButton } from "@/components/BillingLinkButton";
import { UNSEEN } from "@/components/Standing";
import { useSparePlan } from "@/lib/plan-offer";

/**
 * The hold's banner of a workspace with no plan in force (`children`), or in its place, to whoever manages billing here
 * and already paid for a plan no workspace uses (ADR 0079), that plan and the way to use it. The banner waits unseen for
 * the billing service's answer, its room kept: its words never change under the person.
 */
export function SparePlanFirst({
  org,
  children,
}: {
  org: OrgSummary;
  children: ReactElement<ComponentProps<"section">>;
}) {
  const { t, i18n } = useTranslation();
  const { plan, loading } = useSparePlan(org.id, i18n.language, true);
  if (loading) return cloneElement(children, UNSEEN);
  if (!plan) return children;
  const { title, text } = sparePlanText(t, i18n.language, plan);
  return (
    <section className="outages" aria-label={t("standing.label")}>
      <div className="outage hold-banner" role="status">
        <span className="outage__text">
          <b>{title}</b>
          <span>{text}</span>
        </span>
        <span className="outage__acts">
          <BillingLinkButton orgId={org.id} from="hold" size="sm" variant="primary">
            {t("sparePlan.use")}
          </BillingLinkButton>
        </span>
      </div>
    </section>
  );
}
