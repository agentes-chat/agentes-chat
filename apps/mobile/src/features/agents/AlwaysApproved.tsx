import { useApprovalRules, useRemoveApprovalRule } from "@agenteschat/client";
import { approvalRuleServer, approvalRuleWords } from "@agenteschat/client/lib/approval-words";
import { WORKSPACE_APP } from "@agenteschat/client/lib/workspace-app-tools";
import { useTranslation } from "react-i18next";
import { GroupedFooter, GroupedHeader, GroupedList, GroupedRow, useToast } from "@/ui";
import { UsedAppIcon } from "../connectors/ConnectorIcon";
import { useConnectedById } from "../settings/hooks";
import { LoadFailed } from "../shared/FirstUse";
import { useDirectory, useErrorToast, useOrgId, useWhen } from "../shared/hooks";

/**
 * "Aprovado sempre", as on the web's Aplicativos: what the agent runs without asking, approved for good
 * from a request, by whom and when. Its owner and whoever decides approvals take one back with its ×, at once.
 * Shown only when there is something.
 */
export function AlwaysApproved({ agentId, name, mayRemove }: { agentId: string; name: string; mayRemove: boolean }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const toast = useToast();
  const failed = useErrorToast();
  const when = useWhen();
  const dir = useDirectory();
  const connected = useConnectedById();
  const rules = useApprovalRules(orgId, agentId);
  const remove = useRemoveApprovalRule(orgId, agentId);
  const list = rules.data ?? [];
  if (list.length === 0)
    return rules.isError ? (
      <>
        <GroupedHeader>{t("agentPage.access.always.title")}</GroupedHeader>
        <LoadFailed error={rules.error} onRetry={() => void rules.refetch()} />
      </>
    ) : null;
  return (
    <>
      <GroupedHeader>{t("agentPage.access.always.title")}</GroupedHeader>
      <GroupedList>
        {list.map((rule) => {
          const what = approvalRuleWords(t, rule);
          const who = rule.createdByUserId ? dir.memberById.get(rule.createdByUserId)?.name : undefined;
          const at = when.short(rule.createdAt);
          return (
            <GroupedRow
              key={rule.id}
              logo={
                <UsedAppIcon
                  made={rule.connector === WORKSPACE_APP}
                  connectionId={rule.connectionId}
                  item={rule.connectionId ? connected.get(rule.connectionId) : undefined}
                  label={approvalRuleServer(t, rule)}
                  size="row"
                />
              }
              label={what}
              sub={
                who
                  ? t("agentPage.access.always.by", { name: who, when: at })
                  : t("agentPage.access.always.byNobody", { when: at })
              }
              subLines={2}
              // Its × takes it back at once (gone while a removal is on its way).
              {...(mayRemove && !remove.isPending
                ? {
                    remove: {
                      label: t("agentPage.access.always.remove", { what }),
                      onPress: () =>
                        remove.mutate(rule.id, {
                          onSuccess: () => toast({ title: t("agentPage.access.always.removed", { name }), agentId }),
                          onError: failed,
                        }),
                    },
                  }
                : {})}
            />
          );
        })}
      </GroupedList>
      <GroupedFooter>{t("agentPage.access.always.help")}</GroupedFooter>
    </>
  );
}
