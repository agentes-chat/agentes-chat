import { type ApprovalRule, useApprovalRuleSwitch, useApprovalRules } from "@agenteschat/client";
import {
  type AccessResource,
  type LevelState,
  ruleOfTool,
  toolLabel,
  toolsAt,
} from "@agenteschat/client/lib/access-levels";
import { approvalRuleWords } from "@agenteschat/client/lib/approval-words";
import { approvalsLevelOf } from "@agenteschat/client/lib/approvals-level";
import { can } from "@agenteschat/client/lib/permissions";
import { useTranslation } from "react-i18next";
import { GroupedHeader, GroupedList, GroupedRow, useToast } from "@/ui";
import { LoadFailed } from "../shared/FirstUse";
import { useErrorToast, useOrgId } from "../shared/hooks";
import { useAgentRights } from "./rights";

/**
 * "Faz sem perguntar" in one app, as the web's: a switch for each action that asks at its level, and one, on, for every
 * other rule kept from a request's "Aprovar sempre" (an action, a branch), which turned off is gone. A switch saves at
 * once and its toast takes it back. Rules are read only at "Só o que é arriscado": at "Sempre perguntar" the actions
 * that ask are named with no switch, and the rules kept stay to be taken back. On my own personal connection I alone
 * decide.
 */
export function AlwaysApprove({
  agentId,
  resource: r,
  level,
}: {
  agentId: string;
  resource: AccessResource;
  level: LevelState;
}) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const toast = useToast();
  const refused = useErrorToast();
  const { agent, org, mine } = useAgentRights(agentId);
  const rules = useApprovalRules(orgId, agentId);
  const { keep, takeOff, keeping, saving } = useApprovalRuleSwitch(orgId, agentId);
  const asks = approvalsLevelOf(agent);
  const kept = (rules.data ?? []).filter((rule) => rule.connectionId === r.connectionId);
  // Which are approved is not known without the rules: no row, never a switch that may say otherwise.
  const tools = rules.data && asks !== "never" ? toolsAt(r, level).filter((tool) => tool.sensitive) : [];
  const rows = tools.map((tool) => ({ tool, rule: ruleOfTool(tool, kept) }));
  const covered = new Set(rows.map(({ rule }) => rule));
  const others = kept.filter((rule) => !covered.has(rule));
  const failed = rules.isError && !rules.data;
  if (rows.length + others.length === 0 && !failed) return null;
  const may = r.personal || mine || can(org, "approve_actions");
  const title = t("agentPage.access.always.title");
  const said = (change: Promise<() => Promise<unknown>>, word: "added" | "removed") =>
    void change.then(
      (undo) =>
        toast({
          title: t(`agentPage.access.always.${word}`, { name: agent?.name }),
          agentId,
          action: { label: t("agentPage.undo"), onPress: () => void undo().catch(refused) },
        }),
      refused,
    );

  const row = (key: string, label: string, rule: ApprovalRule | undefined, tool?: string) => {
    const switches = may && Boolean(rule || (tool && asks === "risky"));
    const on = Boolean(rule) || (keeping !== undefined && keeping === tool);
    const { connectionId } = r;
    const flip = () => {
      if (!on && tool && connectionId) said(keep({ connectionId, tool }), "added");
      else if (rule) said(takeOff(rule.id), "removed");
    };
    return (
      <GroupedRow
        key={key}
        label={label}
        labelLines={0}
        // Kept, but not read at this level: the switch alone would say it runs unasked.
        {...(switches && asks === "always" ? { sub: t("connectorUse.use.ask"), subLines: 0 } : {})}
        {...(switches
          ? { toggle: on, disabled: saving, onPress: flip }
          : {
              value: t(rule && asks !== "always" ? "agentPage.access.always.title" : "connectorUse.use.ask"),
              wholeValue: true,
            })}
      />
    );
  };
  return (
    <>
      <GroupedHeader hint={{ name: t("common.about", { label: title }), text: t("agentPage.access.always.help") }}>
        {title}
      </GroupedHeader>
      {failed ? <LoadFailed error={rules.error} onRetry={() => void rules.refetch()} /> : null}
      <GroupedList>
        {rows.map(({ tool, rule }) => row(tool.name, toolLabel(t, r, tool), rule, tool.rule))}
        {others.map((rule) => row(rule.id, approvalRuleWords(t, rule), rule))}
      </GroupedList>
    </>
  );
}
