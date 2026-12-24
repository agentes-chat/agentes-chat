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
import { EmptyState, GroupedHeader, GroupedList, GroupedRow, rowFace, SkeletonList } from "@/ui";
import { router } from "@/ui/navigation";
import { EmailHealthNotice } from "../agents/AgentEmailScreen";
import { type DomainView, domainView } from "../agents/agent-email";
import { useFailed } from "../routines/hooks";
import { AgentFace } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useDirectory, useRefetchOnReturn } from "../shared/hooks";
import { Loaded } from "../shared/parts";
import { confirmAction, SettingsPage } from "./parts";

const openEmailDomain = () => router.push("/settings/email-domain");

/** The workspace's own domain in one row: how it stands, and what its addresses are for once they are on it. */
function domainRow(t: TFunction, domain: EmailDomain, view: DomainView) {
  switch (view) {
    case "making":
      return { sub: t("mobile.agentMail.domain.preparing") };
    case "records":
      return { value: t("mobile.agentMail.domain.waiting") };
    case "moving":
      return { sub: t("mobile.agentMail.domain.moving", { count: domain.moving }) };
    case "used":
      return {
        sub: t("mobile.agentMail.workspace.inUse"),
        value: t("mobile.agentMail.workspace.ready"),
        valueTone: "ok" as const,
      };
    case "ready":
      return { value: t("mobile.agentMail.workspace.ready"), valueTone: "ok" as const };
    case "broken":
      return { sub: t("mobile.agentMail.domain.missing"), subTone: "amber" as const };
    case "lost":
      return { sub: t("mobile.agentMail.domain.lostTitle", { domain: domain.domain }), subTone: "amber" as const };
    default:
      return { sub: t("mobile.agentMail.domain.expiredTitle", { domain: domain.domain }), subTone: "amber" as const };
  }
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
  const title = t("mobile.settings.section.email");
  if (!opens)
    return (
      <SettingsPage title={title}>
        <EmptyState size="page" icon="mail" title={t("common.gone")} />
      </SettingsPage>
    );
  if (!email.data)
    return (
      <SettingsPage title={title}>
        {email.isError ? <LoadFailed onRetry={() => void email.refetch()} /> : <SkeletonList rows={4} />}
      </SettingsPage>
    );
  // What is being saved shows at once.
  const saving = update.isPending ? update.variables : undefined;
  const isOn = (a: WorkspaceEmail["agents"][number]) =>
    saving?.enabled !== undefined && (saving.agentIds === "all" || saving.agentIds?.includes(a.agentId))
      ? saving.enabled
      : a.enabled;
  const { agents } = email.data;
  const newAgents = saving?.newAgents ?? email.data.newAgents;
  const all = agents.length > 0 && agents.every(isOn);
  const setAll = (enabled: boolean) => update.mutate({ agentIds: "all", enabled }, { onError: failed });
  const view = domainView(own.data);
  return (
    <SettingsPage
      title={title}
      frozen={settingsFrozen(org, "email")}
      locked={update.isPending}
      onRefresh={() => Promise.allSettled([email.refetch(), ...(ownDomain ? [own.refetch()] : [])])}
    >
      <Loaded>
        <EmailHealthNotice health={email.data.health} />
        <GroupedHeader>{t("mobile.agentMail.workspace.domain")}</GroupedHeader>
        <GroupedList>
          {own.data ? (
            <GroupedRow
              icon="globe"
              label={own.data.domain}
              labelLines={0}
              subLines={0}
              {...domainRow(t, own.data, view)}
              chevron
              onPress={openEmailDomain}
            />
          ) : null}
          <GroupedRow
            icon="mail"
            label={email.data.domain}
            labelLines={0}
            sub={own.data?.inUse ? t("mobile.agentMail.workspace.old") : t("mobile.agentMail.workspace.included")}
            subLines={0}
            {...(own.data?.inUse ? {} : { value: t("mobile.agentMail.workspace.ready"), valueTone: "ok" as const })}
          />
          {ownDomain && own.data === null ? (
            <GroupedRow
              icon="plus"
              accent
              label={t("mobile.agentMail.domain.own")}
              labelLines={0}
              onPress={openEmailDomain}
            />
          ) : null}
        </GroupedList>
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
          {agents.map((a) => {
            const on = isOn(a);
            const sub = !on
              ? null
              : a.state === "creating"
                ? t("mobile.agentMail.workspace.creating")
                : a.state === "failed"
                  ? t("mobile.agentMail.workspace.failed")
                  : a.address;
            return (
              <GroupedRow
                key={a.agentId}
                leading={<AgentFace agentId={a.agentId} size={rowFace(32)} live={false} />}
                label={dir.agentById.get(a.agentId)?.name ?? a.address ?? ""}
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
