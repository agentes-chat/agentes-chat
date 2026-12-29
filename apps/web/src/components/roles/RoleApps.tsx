import type { AppAudience, ConnectionAudience, OrgRole, Person } from "@agenteschat/client";
import { useAppAudiences, useCatalog, useSetAppAudience } from "@agenteschat/client";
import { type AudienceSubject, inAudience, sameAudience, withInAudience } from "@agenteschat/client/lib/app-audience";
import { namesText } from "@agenteschat/client/lib/format";
import { isEveryone, sortRoles } from "@agenteschat/client/lib/roles";
import {
  type AccessBase,
  AccessDialog,
  type AccessLevel,
  type AccessSubject,
  Avatar,
  Button,
  GroupHeading,
  HintLine,
  Icon,
  List,
  RoleMark,
} from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConnectorIcon } from "@/components/ConnectorIcon";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

/** Past this many apps the list opens folded, with a button for the rest. */
const APPS_SHOWN = 6;

const subjectOf = (id: string): AudienceSubject => ({ kind: id.startsWith("r:") ? "role" : "person", id: id.slice(2) });

/**
 * "Aplicativos", under the cargos (ADR 0349): every app the team connected with who may use it, one connected later
 * among them by itself. For who manages connectors.
 */
export function RoleApps({ roles, people }: { roles: OrgRole[]; people: Person[] }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const apps = useAppAudiences(org.id);
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const list = apps.data ?? [];
  const shown = all ? list : list.slice(0, APPS_SHOWN);
  const current = list.find((a) => a.id === open);
  if (list.length === 0) return null;
  return (
    <section className="section section--tight">
      <GroupHeading
        title={
          <HintLine name={t("common.about", { label: t("rolesPage.apps.title") })} hint={t("rolesPage.apps.hint")}>
            {t("rolesPage.apps.title")}
          </HintLine>
        }
        count={list.length}
      />
      <List className="roles-list roles-apps">
        {shown.map((a) => (
          <div key={a.id} className="roles-row">
            <span className="roles-row__slot" />
            <Button variant="bare" className="roles-row__open" onClick={() => setOpen(a.id)}>
              <span className="roles-row__mark">
                <AppIcon app={a} />
              </span>
              <span className="roles-row__name">{a.label}</span>
              <span className="roles-row__end">
                <Icon name="chevronRight" size={18} />
              </span>
              <span className="roles-reach">
                <span className="roles-reach__item">
                  <AppWho audience={a.audience} roles={roles} people={people} />
                </span>
              </span>
            </Button>
          </div>
        ))}
      </List>
      {shown.length < list.length && (
        <div>
          <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
            {t("rolesPage.apps.showAll", { count: list.length })}
          </Button>
        </div>
      )}
      {current && (
        <AppAudienceDialog key={current.id} app={current} roles={roles} people={people} onClose={() => setOpen(null)} />
      )}
    </section>
  );
}

function AppIcon({ app }: { app: AppAudience }) {
  const catalog = useCatalog();
  const def = catalog.data?.connectors.find((c) => c.id === app.connector) ?? null;
  return <ConnectorIcon def={def} image={app.icon} label={app.label} size="sm" />;
}

/** Who may use an app in a few words: "Todos", "Só Suporte e Ana", "Ninguém". */
export function AppWho({
  audience,
  roles,
  people,
}: {
  audience: ConnectionAudience;
  roles: OrgRole[];
  people: Person[];
}) {
  const { t } = useTranslation();
  if (audience.everyone) return <>{t("rolesPage.apps.all")}</>;
  const names = [
    ...roles.filter((r) => audience.roleIds.includes(r.id)).map((r) => r.name),
    ...people.filter((p) => audience.userIds.includes(p.userId)).map((p) => p.name),
  ];
  return (
    <>{names.length === 0 ? t("rolesPage.apps.nobody") : t("rolesPage.only", { names: namesText(t, names, 3) })}</>
  );
}

type Level = "all" | "some";

/** "Quem pode usar {{app}}": everyone, or the cargos and the people on the list. */
export function AppAudienceDialog({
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
  const level = (value: Level): AccessLevel<Level> => ({ value, label: t(`rolesPage.apps.${value}`) });
  const base: AccessBase<Level>[] = [
    {
      id: "everyone",
      name: t("rolesPage.apps.row"),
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
          toast.show(t("rolesPage.apps.saved", { name: app.label }));
          onClose();
        },
      },
    );
  };
  return (
    <AccessDialog<Level>
      title={t("rolesPage.apps.dialogTitle", { name: app.label })}
      description={t(draft.everyone ? "rolesPage.apps.open" : "rolesPage.apps.closed")}
      sections={{ title: t("rolesPage.apps.listed"), alone: draft.everyone }}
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
