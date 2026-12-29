import type { AppAudience, ConnectionAudience, OrgRole, Person } from "@agenteschat/client";
import { useAppAudiences, useCatalog, useSetAppAudience } from "@agenteschat/client";
import { type AudienceSubject, inAudience, sameAudience, withInAudience } from "@agenteschat/client/lib/app-audience";
import { namesText } from "@agenteschat/client/lib/format";
import { isEveryone, sortRoles } from "@agenteschat/client/lib/roles";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  GROUPED_ROW,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  Locked,
  RoleMark,
  SheetFoot,
  SheetTitle,
  Text,
  useSheetWay,
  useToast,
} from "@/ui";
import { ConnectorIcon } from "../connectors/ConnectorIcon";
import { useUnsavedGuard } from "../settings/parts";
import { AccessList, type AccessListRow } from "../shared/AccessList";
import { Face } from "../shared/Face";
import { useHoldWhileBusy } from "../shared/hold-screen";
import { useMeId, useOrgId } from "../shared/hooks";
import { pickSeveral } from "../shared/PickerSheet";
import { successHaptic, Tile } from "../shared/parts";
import { inGroup } from "../shared/pick-options";
import { useSheet } from "../shared/SheetHost";
import { useFail } from "./parts";

/** Past this many apps the list opens folded, with a row for the rest. */
const APPS_SHOWN = 6;

/** Who may use an app in a few words: "Todos", "Só Suporte e Ana", "Ninguém". */
function whoUses(t: TFunction, a: ConnectionAudience, roles: OrgRole[], people: Person[]) {
  if (a.everyone) return t("rolesPage.apps.all");
  const names = [
    ...roles.filter((r) => a.roleIds.includes(r.id)).map((r) => r.name),
    ...people.filter((p) => a.userIds.includes(p.userId)).map((p) => p.name),
  ];
  return names.length === 0 ? t("rolesPage.apps.nobody") : t("rolesPage.only", { names: namesText(t, names, 3) });
}

/** "Aplicativos" under the cargos, the web's list (ADR 0349): each of the team's apps with who may use it. */
export function RoleApps({ roles, people }: { roles: OrgRole[]; people: Person[] }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const sheet = useSheet();
  const catalog = useCatalog().data?.connectors;
  const list = useAppAudiences(orgId).data ?? [];
  const [all, setAll] = useState(false);
  if (list.length === 0) return null;
  const shown = all ? list : list.slice(0, APPS_SHOWN);
  return (
    <>
      <GroupedHeader
        note={String(list.length)}
        hint={{ name: t("common.about", { label: t("rolesPage.apps.title") }), text: t("rolesPage.apps.hint") }}
      >
        {t("rolesPage.apps.title")}
      </GroupedHeader>
      <GroupedList>
        {shown.map((a) => (
          <GroupedRow
            key={a.id}
            leading={
              <ConnectorIcon
                def={catalog?.find((d) => d.id === a.connector) ?? null}
                image={a.icon}
                label={a.label}
                size={GROUPED_ROW.lead}
              />
            }
            label={a.label}
            labelLines={0}
            sub={whoUses(t, a.audience, roles, people)}
            subLines={2}
            media
            chevron
            onPress={() => sheet.open(<AppAudienceTray app={a} roles={roles} people={people} />)}
          />
        ))}
        {shown.length < list.length ? (
          <GroupedRow label={t("rolesPage.apps.showAll", { count: list.length })} onPress={() => setAll(true)} />
        ) : null}
      </GroupedList>
    </>
  );
}

type Level = "all" | "some" | "remove";

const keyOf = (s: AudienceSubject) => `${s.kind === "role" ? "r" : "u"}:${s.id}`;
const subjectOf = (key: string): AudienceSubject => ({
  kind: key.startsWith("r:") ? "role" : "person",
  id: key.slice(2),
});

/** "Quem pode usar {{app}}": everyone, or the cargos and the people on the list. Saved together. */
function AppAudienceTray({ app, roles, people }: { app: AppAudience; roles: OrgRole[]; people: Person[] }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const me = useMeId();
  const { close } = useSheetWay();
  const toast = useToast();
  const fail = useFail();
  const save = useSetAppAudience(orgId);
  const cargos = sortRoles(roles.filter((r) => !isEveryone(r)));
  // A cargo deleted or a person gone since is no longer on the list, and saving takes them out for good.
  const [was] = useState<ConnectionAudience>(() => ({
    everyone: app.audience.everyone,
    roleIds: app.audience.roleIds.filter((id) => cargos.some((r) => r.id === id)),
    userIds: app.audience.userIds.filter((id) => people.some((p) => p.userId === id)),
  }));
  const [draft, setDraft] = useState(was);
  const dirty = !sameAudience(was, draft);
  const leave = useUnsavedGuard(dirty);
  const saved = useHoldWhileBusy(save.isPending);
  const said = (p: Person) => `${p.name}${p.userId === me ? t("common.youSuffix") : ""}`;
  const face = (p: Person) => <Face who={{ type: "person", id: p.userId }} size={GROUPED_ROW.lead} live={false} />;
  const subjects = [
    ...cargos.map((r) => ({
      key: keyOf({ kind: "role", id: r.id }),
      label: r.name,
      sub: t("skills.access.roleDetail", { count: r.people }),
      leading: <RoleMark color={r.color} icon={r.icon} />,
    })),
    ...people.map((p) => ({
      key: keyOf({ kind: "person", id: p.userId }),
      label: said(p),
      sub: p.email,
      leading: face(p),
    })),
  ];
  const listed = subjects.filter((s) => inAudience(draft, subjectOf(s.key)));
  const base: AccessListRow<Level> = {
    key: "everyone",
    icon: "members",
    leading: <Tile icon="members" size={GROUPED_ROW.lead} />,
    label: t("rolesPage.apps.row"),
    level: draft.everyone ? "all" : "some",
    levels: ["all", "some"],
    onChange: (l) => setDraft((d) => ({ ...d, everyone: l === "all" })),
  };
  const rows = listed.map(
    (s): AccessListRow<Level> => ({
      key: s.key,
      icon: "person",
      leading: s.leading,
      label: s.label,
      level: "some",
      levels: ["some", "remove"],
      action: t("rolesPage.remove"),
      onChange: () => setDraft((d) => withInAudience(d, subjectOf(s.key), false)),
    }),
  );
  const options = (kind: AudienceSubject["kind"]) =>
    subjects
      .filter((s) => subjectOf(s.key).kind === kind)
      .map(({ leading, ...s }) => ({ ...s, leading: { kind: "node" as const, node: leading } }));
  const add = () =>
    void pickSeveral({
      title: t("skills.access.add"),
      values: listed.map((s) => s.key),
      options: [
        ...inGroup(t("skills.access.roles"), options("role")),
        ...inGroup(t("skills.access.people"), options("person")),
      ],
      apply: (keys) =>
        setDraft((d) => subjects.reduce((a, s) => withInAudience(a, subjectOf(s.key), keys.includes(s.key)), d)),
    });
  const submit = () =>
    void save.mutateAsync({ id: app.id, audience: draft }).then(() => {
      successHaptic();
      toast({ title: t("rolesPage.apps.saved", { name: app.label }), icon: "check" });
      leave();
      saved(close);
    }, fail);
  const levelName = (l: Level) => (l === "remove" ? t("rolesPage.remove") : t(`rolesPage.apps.${l}`));
  return (
    <>
      <SheetTitle title={t("rolesPage.apps.dialogTitle", { name: app.label })} />
      <Locked when={save.isPending}>
        <Text variant="small" tone="muted">
          {t(draft.everyone ? "rolesPage.apps.open" : "rolesPage.apps.closed")}
        </Text>
        <AccessList levelName={levelName} rows={[base]} />
        {draft.everyone ? null : (
          <>
            <AccessList title={t("rolesPage.apps.listed")} levelName={levelName} rows={rows} />
            <GroupedList>
              <GroupedRow icon="plus" label={t("skills.access.add")} onPress={add} />
            </GroupedList>
          </>
        )}
      </Locked>
      <SheetFoot>
        <Button
          variant="primary"
          wide
          label={t("common.save")}
          loading={save.isPending}
          disabled={!save.isPending && !dirty}
          onPress={submit}
        />
      </SheetFoot>
    </>
  );
}
