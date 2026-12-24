import {
  type EmailDomain,
  useAgentEmailMutations,
  useEmailDomain,
  useWorkspaceEmail,
  type WorkspaceEmail,
} from "@agenteschat/client";
import { settingsFrozen } from "@agenteschat/client/lib/deletion";
import { can } from "@agenteschat/client/lib/permissions";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { EmptyState, GroupedHeader, GroupedList, GroupedRow, rowFace, SkeletonList, useRevealCount } from "@/ui";
import { router } from "@/ui/navigation";
import { EmailHealthNotice } from "../agents/AgentEmailScreen";
import { domainLine, domainStage } from "../agents/agent-email";
import { useFailed } from "../routines/hooks";
import { AgentFace } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useDirectory, useRefetchOnReturn } from "../shared/hooks";
import { Loaded } from "../shared/parts";
import { confirmAction, SettingsPage } from "./parts";

const openEmailDomain = () => router.push("/settings/email-domain");

/** The workspace's own domain in one row: a word for how it is, and the sentence for where it stands. */
function domainRow(t: TFunction, domain: EmailDomain) {
  const stage = domainStage(domain);
  const sub = domainLine(t, domain);
  if (stage === "ready" || stage === "used")
    return { sub, value: t("mobile.agentMail.workspace.ready"), valueTone: "ok" as const };
  const waits = stage === "making" || (stage === "records" && !domain.records?.some((r) => r.conflict));
  return waits
    ? { sub, value: t("mobile.agentMail.domain.waiting") }
    : { sub, value: t("mobile.agentMail.domain.attention"), valueTone: "amber" as const };
}

/**
 * Settings › Email (ADR 0333), as the web's: the domain the agents' addresses are on, the workspace's own where it may
 * have one, whether new agents get an address, and each agent's own switch. For who configures the workspace.
 */
export function EmailSettingsScreen() {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const dir = useDirectory();
  const failed = useFailed();
  const mail = org?.agentMail;
  const opens = Boolean(mail) && can(org, "configure");
  const email = useWorkspaceEmail(orgId, opens);
  const ownDomain = opens && mail?.ownDomain === true;
  const own = useEmailDomain(orgId, { enabled: ownDomain });
  const { updateWorkspace: update } = useAgentEmailMutations(orgId);
  useRefetchOnReturn(email.refetch);
  const reveal = useRevealCount();
  const title = t("mobile.settings.section.email");
  if (!opens)
    return (
      <SettingsPage title={title}>
        <EmptyState size="page" icon="mail" title={t("common.gone")} />
      </SettingsPage>
    );
  if (!email.data || dir.loading)
    return (
      <SettingsPage title={title}>
        {!email.data && email.isError ? <LoadFailed onRetry={() => void email.refetch()} /> : <SkeletonList rows={4} />}
      </SettingsPage>
    );
  // What is being saved shows at once.
  const saving = update.isPending ? update.variables : undefined;
  const isOn = (a: WorkspaceEmail["agents"][number]) =>
    saving?.enabled !== undefined && (saving.agentIds === "all" || saving.agentIds?.includes(a.agentId))
      ? saving.enabled
      : a.enabled;
  const { agents } = email.data;
  const emailOf = new Map(agents.map((a) => [a.agentId, a]));
  const newAgents = saving?.newAgents ?? email.data.newAgents;
  const all = agents.length > 0 && agents.every(isOn);
  const setAll = (enabled: boolean) => update.mutate({ agentIds: "all", enabled }, { onError: failed });
  return (
    <SettingsPage
      title={title}
      frozen={settingsFrozen(org, "email")}
      locked={update.isPending}
      onRefresh={() => Promise.allSettled([email.refetch(), ...(ownDomain ? [own.refetch()] : [])])}
    >
      <Loaded>
        <EmailHealthNotice health={email.data.health} gap />
        <GroupedHeader>{t("mobile.agentMail.workspace.domain")}</GroupedHeader>
        {!ownDomain || own.data !== undefined ? (
          <GroupedList>
            {own.data ? (
              <GroupedRow
                icon="globe"
                label={own.data.domain}
                labelLines={0}
                subLines={0}
                {...domainRow(t, own.data)}
                chevron
                onPress={openEmailDomain}
              />
            ) : null}
            <GroupedRow
              icon="mail"
              label={email.data.domain}
              labelLines={0}
              sub={
                own.data?.inUse ? t("mobile.agentMail.workspace.oldStill") : t("mobile.agentMail.workspace.included")
              }
              subLines={0}
              {...(own.data?.inUse ? {} : { value: t("mobile.agentMail.workspace.ready"), valueTone: "ok" as const })}
            />
            {ownDomain && own.data === null ? (
              <GroupedRow
                icon="plus"
                accent
                label={t("mobile.agentMail.domain.use")}
                labelLines={0}
                onPress={openEmailDomain}
              />
            ) : null}
          </GroupedList>
        ) : own.isError ? (
          <LoadFailed size="inline" onRetry={() => void own.refetch()} />
        ) : (
          <SkeletonList rows={1} />
        )}
        <GroupedHeader>{t("mobile.agentMail.workspace.agents")}</GroupedHeader>
        <GroupedList>
          <GroupedRow
            icon="plus"
            label={t("mobile.agentMail.workspace.newAgents")}
            labelLines={0}
            toggle={newAgents}
            onPress={() => update.mutate({ newAgents: !newAgents }, { onError: failed })}
          />
          {agents.length > 0 ? (
            <GroupedRow
              icon="members"
              label={t("mobile.agentMail.workspace.all")}
              labelLines={0}
              toggle={all}
              onPress={() =>
                all
                  ? confirmAction({
                      title: t("mobile.agentMail.workspace.offTitle"),
                      text: t("mobile.agentMail.workspace.offText"),
                      action: t("mobile.agentMail.workspace.offAction"),
                      cancel: t("common.cancel"),
                      onConfirm: () => setAll(false),
                    })
                  : setAll(true)
              }
            />
          ) : null}
          {dir.agents.slice(0, reveal).map((agent) => {
            const a = emailOf.get(agent.id);
            if (!a) return null;
            const on = isOn(a);
            const sub = !on
              ? null
              : a.state === "creating"
                ? t("mobile.agentMail.workspace.settingUp")
                : a.state === "failed"
                  ? t("mobile.agentMail.workspace.notReady")
                  : a.address;
            return (
              <GroupedRow
                key={a.agentId}
                leading={<AgentFace agentId={a.agentId} size={rowFace(32)} live={false} />}
                label={agent.name}
                labelLines={2}
                {...(sub ? { sub, subLines: 0 } : {})}
                toggle={on}
                onPress={() => update.mutate({ agentIds: [a.agentId], enabled: !on }, { onError: failed })}
              />
            );
          })}
        </GroupedList>
      </Loaded>
    </SettingsPage>
  );
}
