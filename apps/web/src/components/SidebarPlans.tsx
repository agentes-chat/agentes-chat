import { useAiAccounts, useApi } from "@agenteschat/client";
import { Button, Icon, type IconName, PlanBar, PlanMeter, Popover, ProviderLogo } from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useNow } from "@/hooks/useNow";
import { fullestPlan, ownPlans, planMeterText, planRoom } from "@/lib/plan-usage";
import "./sidebar-plans.css";

/**
 * The tool column's foot (ADR 0260 §1, ADR 0063 §5): the maker's mark and bar of the person's fullest plan; its panel
 * has a meter for each of their plans and the ways to the settings around them.
 */
export function SidebarPlans() {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const api = useApi();
  const dir = useDirectory(org.id);
  const plans = ownPlans(t, useAiAccounts(org.id).data, dir.agents, me.user.id);
  const [open, setOpen] = useState(false);
  // The sidebar stays mounted for hours: windows reset and readings go stale with no new data to redraw it.
  const now = useNow(60_000);
  const text = planMeterText(t, i18n.language, new Date(now));
  const fullest = fullestPlan(plans, now);
  const room = fullest?.plan.usage && planRoom(t, i18n.language, fullest.plan.usage, new Date(now));
  const label = [t("sidebarColumn.plans"), fullest && `${fullest.plan.name}: ${room}`].filter(Boolean).join(" · ");
  const close = () => setOpen(false);
  const place = (icon: IconName, name: string, section?: "account" | "usage" | "devices") => (
    <Link
      to={section ? "/org/$orgId/settings/$section" : "/org/$orgId/settings"}
      params={{ orgId: org.id, section: section ?? "" }}
      search={section === "usage" ? { tab: "accounts" } : {}}
      className="sidebar__item"
      onClick={close}
    >
      <Icon name={icon} />
      <span className="sidebar__item-label">{name}</span>
    </Link>
  );
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        // Looking at your plans: their usage is looked up again, as every plan meter does.
        if (next) void api.machines.refreshAccountUsage(org.id).catch(() => undefined);
      }}
      label={t("sidebarColumn.plans")}
      side="right"
      align="end"
      sideOffset={16}
      className="sidebar-plans"
      trigger={
        <Button variant="bare" className="sidebar__tile sidebar-plans__tile" aria-label={label} title={label}>
          {fullest ? (
            <>
              <ProviderLogo id={fullest.plan.logo} size="chip" />
              <span className="sidebar-plans__bar">
                <PlanBar used={fullest.used} level={fullest.level} label={fullest.plan.name} />
              </span>
            </>
          ) : (
            <Icon name="wallet" />
          )}
        </Button>
      }
    >
      {plans.map((p) => (
        <Link
          key={p.key}
          to="/org/$orgId/settings/$section"
          params={{ orgId: org.id, section: "usage" }}
          search={{ tab: "accounts" }}
          className="sidebar-plans__plan"
          onClick={close}
        >
          <span className="sidebar-plans__name ac-iconline">
            <ProviderLogo id={p.logo} size="xs" />
            {p.name}
          </span>
          {p.unread || !p.usage ? (
            <span className="sidebar-plans__unread">{p.unread}</span>
          ) : (
            <PlanMeter compact usage={p.usage} text={text} now={now} />
          )}
        </Link>
      ))}
      <div className="sidebar-plans__places">
        {place("settings", t("shell.workspaceSettings"))}
        {place("person", t("settings.section.account"), "account")}
        {place("wallet", t("settings.section.usage"), "usage")}
        {place("computer", t("settings.section.devices"), "devices")}
      </div>
    </Popover>
  );
}
