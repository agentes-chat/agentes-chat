import type { NoticeFrom } from "@agenteschat/client";
import { useRoles, useSetNoticeFrom } from "@agenteschat/client";
import {
  coveredByAll,
  inNoticeFrom,
  NOTICE_FROM_NOBODY,
  type NoticeFromKey,
  noticesNobody,
  presentFrom,
  sameNoticeFrom,
  withNoticeFrom,
} from "@agenteschat/client/lib/notice-from";
import { isEveryone, sortRoles } from "@agenteschat/client/lib/roles";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  GROUPED_ROW,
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
import { useUnsavedGuard } from "../settings/parts";
import { AccessList, type AccessListRow } from "../shared/AccessList";
import { Face } from "../shared/Face";
import { useHoldWhileBusy } from "../shared/hold-screen";
import { useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { type PickOption, pickSeveral } from "../shared/PickerSheet";
import { successHaptic, Tile } from "../shared/parts";
import { inGroup } from "../shared/pick-options";

interface NoticeSubject {
  key: NoticeFromKey;
  name: string;
  sub?: string;
  group: string;
  leading: ReactNode;
}

/** Everyone a person may hear from: all people, all agents, then each role, person and agent. Undefined while loading. */
export function useNoticeSubjects(): NoticeSubject[] | undefined {
  const { t } = useTranslation();
  const dir = useDirectory();
  const me = useMeId();
  const roles = useRoles(useOrgId());
  if (dir.loading || roles.isPending) return undefined;
  const people = t("skills.access.people");
  const agents = t("noticePrefs.group.agents");
  const face = (type: "person" | "agent", id: string) => (
    <Face who={{ type, id }} size={GROUPED_ROW.lead} live={false} />
  );
  return [
    {
      key: "people",
      name: t("noticePrefs.from.allPeople"),
      group: people,
      leading: <Tile icon="members" size={GROUPED_ROW.lead} />,
    },
    ...[...dir.memberById.values()]
      .filter((m) => m.userId !== me)
      .map((m) => ({
        key: `u:${m.userId}` as const,
        name: m.name,
        sub: m.email,
        group: people,
        leading: face("person", m.userId),
      })),
    ...sortRoles((roles.data?.roles ?? []).filter((r) => !isEveryone(r))).map((r) => ({
      key: `r:${r.id}` as const,
      name: r.name,
      sub: t("skills.access.roleDetail", { count: r.people }),
      group: t("skills.access.roles"),
      leading: <RoleMark color={r.color} icon={r.icon} />,
    })),
    {
      key: "agents",
      name: t("noticePrefs.from.allAgents"),
      group: agents,
      leading: <Tile icon="agent" size={GROUPED_ROW.lead} />,
    },
    ...dir.agents.map((a) => ({
      key: `a:${a.id}` as const,
      name: a.name,
      sub: a.role,
      group: agents,
      leading: face("agent", a.id),
    })),
  ];
}

/** "Receber notificações de", the web's dialog: whose notifications I want, picked by name (ADR 0071 §8). */
export function NoticeFromTray({
  from,
  chosen,
  subjects,
}: {
  from: NoticeFrom | null | undefined;
  /** They decide already: with nothing changed there is nothing to save. */
  chosen: boolean;
  subjects: NoticeSubject[];
}) {
  const { t } = useTranslation();
  const { close } = useSheetWay();
  const toast = useToast();
  const save = useSetNoticeFrom(useOrgId());
  const [was] = useState(() => presentFrom(from ?? NOTICE_FROM_NOBODY, new Set(subjects.map((s) => s.key))));
  const [draft, setDraft] = useState(was);
  const dirty = !sameNoticeFrom(was, draft);
  const leave = useUnsavedGuard(dirty);
  const saved = useHoldWhileBusy(save.isPending);
  const listed = subjects.filter((s) => inNoticeFrom(draft, s.key));
  const rows = listed.map(
    (s): AccessListRow<"on" | "remove"> => ({
      key: s.key,
      icon: "person",
      leading: s.leading,
      label: s.name,
      level: "on",
      levels: ["on", "remove"],
      action: t("rolesPage.remove"),
      onChange: () => setDraft((d) => withNoticeFrom(d, s.key, false)),
    }),
  );
  const offered = subjects.filter((s) => !coveredByAll(draft, s.key));
  const options = [...new Set(offered.map((s) => s.group))].flatMap((group) =>
    inGroup(
      group,
      offered
        .filter((s) => s.group === group)
        .map(
          (s): PickOption => ({
            key: s.key,
            label: s.name,
            ...(s.sub?.trim() ? { sub: s.sub.trim() } : {}),
            leading: { kind: "node", node: s.leading },
          }),
        ),
    ),
  );
  const add = () =>
    void pickSeveral({
      title: t("noticePrefs.from.add"),
      values: listed.map((s) => s.key),
      options,
      apply: (keys, before) => {
        const changed = [...before.filter((k) => !keys.includes(k)), ...keys.filter((k) => !before.includes(k))];
        // Everyone, or every agent, last: whoever was picked beside them is heard with them already.
        const ordered = changed.sort((a, b) => Number(!a.includes(":")) - Number(!b.includes(":")));
        setDraft((d) => ordered.reduce((a, k) => withNoticeFrom(a, k as NoticeFromKey, keys.includes(k)), d));
      },
    });
  const submit = () =>
    void save.mutateAsync(draft).then(
      () => {
        successHaptic();
        toast({ title: t("common.saved"), icon: "check" });
        leave();
        saved(close);
      },
      () => toast({ title: t("noticePrefs.failed"), icon: "x" }),
    );
  return (
    <>
      <SheetTitle title={t("noticePrefs.from.title")} />
      <Locked when={save.isPending}>
        <Text variant="small" tone="muted">
          {t("noticePrefs.level.help")}
        </Text>
        <AccessList
          title={t("noticePrefs.level.chosen")}
          levelName={(l) => t(l === "remove" ? "rolesPage.remove" : "noticePrefs.level.chosen")}
          rows={rows}
        />
        <GroupedList>
          <GroupedRow icon="plus" label={t("noticePrefs.from.add")} labelLines={0} onPress={add} />
        </GroupedList>
      </Locked>
      <SheetFoot>
        <Button
          variant="primary"
          wide
          label={t("common.save")}
          loading={save.isPending}
          disabled={!save.isPending && ((!dirty && chosen) || noticesNobody(draft))}
          onPress={submit}
        />
      </SheetFoot>
    </>
  );
}
