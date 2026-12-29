import type { AppAudience, ConnectionAudience, OrgRole, Person } from "@agenteschat/client";
import { useAppAudiences, usePeople, useRoles, useSetAppAudience } from "@agenteschat/client";
import {
  type AudienceSubject,
  audienceText,
  inAudience,
  sameAudience,
  withInAudience,
} from "@agenteschat/client/lib/app-audience";
import { can } from "@agenteschat/client/lib/permissions";
import { isEveryone, sortRoles } from "@agenteschat/client/lib/roles";
import {
  type AccessBase,
  AccessDialog,
  type AccessLevel,
  type AccessSubject,
  Avatar,
  Icon,
  RoleMark,
  SettingRow,
} from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

const subjectOf = (id: string): AudienceSubject => ({ kind: id.startsWith("r:") ? "role" : "person", id: id.slice(2) });

/**
 * Who each team app is for (ADR 0350), with the names it is read by. Only who manages connectors reads it; `apps` stays
 * empty for anyone else, and with a server that has no lists.
 */
export function useAudiences() {
  const { org } = useOrg();
  const apps = useAppAudiences(org.id, can(org, "manage_connectors"));
  const roles = useRoles(org.id);
  const people = usePeople(org.id);
  const loading = apps.isLoading || roles.isLoading || people.isLoading;
  return { loading, apps: apps.data ?? [], roles: roles.data?.roles ?? [], people: people.data ?? [] };
}

/** "Pessoas com acesso", a row of the app's dialog and of connecting's last step: everyone, or some cargos and people. */
export function AudienceRow({ id }: { id: string }) {
  const { t } = useTranslation();
  const { loading, apps, roles, people } = useAudiences();
  const [open, setOpen] = useState(false);
  const app = apps.find((a) => a.id === id);
  if (loading || !app) return null;
  return (
    <>
      <SettingRow
        title={t("connectors.audience.people")}
        value={audienceText(t, app.audience, roles, people)}
        onOpen={() => setOpen(true)}
      />
      {open && <AppAudienceDialog app={app} roles={roles} people={people} onClose={() => setOpen(false)} />}
    </>
  );
}

type Level = "all" | "some";

/** "Quem pode usar {{app}}": everyone, or the cargos and the people on the list. */
function AppAudienceDialog({
  app,
  roles,
  people,
  onClose,
}: {
  app: Pick<AppAudience, "id" | "label" | "audience">;
  roles: OrgRole[];
  people: Person[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const toast = useToast();
  const save = useSetAppAudience(org.id);
  const cargos = sortRoles(roles.filter((r) => !isEveryone(r)));
  // A cargo deleted or a person gone since is no longer on the list, and saving takes them out for good.
  const [was] = useState<ConnectionAudience>(() => ({
    everyone: app.audience.everyone,
    roleIds: app.audience.roleIds.filter((id) => cargos.some((r) => r.id === id)),
    userIds: app.audience.userIds.filter((id) => people.some((p) => p.userId === id)),
  }));
  const [draft, setDraft] = useState(was);
  const level = (value: Level): AccessLevel<Level> => ({ value, label: t(`connectors.audience.${value}`) });
  const base: AccessBase<Level>[] = [
    {
      id: "everyone",
      name: t("connectors.audience.people"),
      lead: <Icon name="audienceEveryone" size={16} />,
      level: draft.everyone ? "all" : "some",
      levels: (["all", "some"] as const).map(level),
      onChange: (l) => setDraft((d) => ({ ...d, everyone: l === "all" })),
    },
  ];
  const subjects: AccessSubject[] = [
    ...cargos.map((r) => ({
      id: `r:${r.id}`,
      name: r.name,
      detail: t("skills.access.roleDetail", { count: r.people }),
      group: t("skills.access.roles"),
      lead: <RoleMark color={r.color} icon={r.icon} size={24} />,
    })),
    ...people.map((p) => ({
      id: `u:${p.userId}`,
      name: `${p.name}${p.userId === me.user.id ? t("common.youSuffix") : ""}`,
      detail: p.email,
      group: t("skills.access.people"),
      lead: <Avatar size="sm" name={p.name} imageUrl={p.avatarUrl ?? p.image} />,
    })),
  ];
  const submit = () => {
    if (sameAudience(was, draft)) return onClose();
    save.mutate(
      { id: app.id, audience: draft },
      {
        onSuccess: () => {
          toast.show(t("connectors.audience.saved", { name: app.label }));
          onClose();
        },
      },
    );
  };
  return (
    <AccessDialog<Level>
      title={t("connectors.audience.dialogTitle", { name: app.label })}
      description={t(draft.everyone ? "connectors.audience.open" : "connectors.audience.closed")}
      sections={{ title: t("connectors.audience.listed"), alone: draft.everyone }}
      base={base}
      subjects={subjects}
      levelOf={(s) => (inAudience(draft, subjectOf(s.id)) ? "some" : undefined)}
      levelsFor={() => [level("some")]}
      onLevelChange={(s, l) => setDraft((d) => withInAudience(d, subjectOf(s.id), l !== null))}
      labels={{
        add: t("skills.access.add"),
        addList: t("skills.access.add"),
        addSearch: t("skills.access.addSearch"),
        removeOf: (name) => t("common.removeName", { name }),
        levelOf: (name) => name,
        close: t("common.close"),
        cancel: t("common.cancel"),
        save: t("common.save"),
      }}
      saving={save.isPending}
      onSave={submit}
      onClose={onClose}
    />
  );
}
