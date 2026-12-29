import type { NoticeFrom } from "@agenteschat/client";
import { useRoles, useSetNoticeFrom } from "@agenteschat/client";
import {
  coveredByAll,
  inNoticeFrom,
  NOTICE_FROM_NOBODY,
  type NoticeFromKey,
  noticesNobody,
  presentFrom,
  withNoticeFrom,
} from "@agenteschat/client/lib/notice-from";
import { isEveryone, sortRoles } from "@agenteschat/client/lib/roles";
import { AccessDialog, type AccessSubject, Avatar, Icon, RoleMark } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";

/** Everyone a person may hear from: all people, all agents, then each role, person and agent. Undefined while loading. */
export function useNoticeSubjects(): (AccessSubject & { id: NoticeFromKey })[] | undefined {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const roles = useRoles(org.id);
  if (dir.loading || roles.isPending) return undefined;
  const people = t("skills.access.people");
  const agents = t("noticePrefs.group.agents");
  return [
    {
      id: "people",
      name: t("noticePrefs.from.allPeople"),
      group: people,
      lead: <Icon name="members" size={20} />,
    },
    ...dir.members
      .filter((m) => m.userId !== me.user.id)
      .map((m) => ({
        id: `u:${m.userId}` as const,
        name: m.name,
        detail: m.email,
        group: people,
        lead: <Avatar size="sm" name={m.name} imageUrl={m.avatarUrl ?? m.image} />,
      })),
    ...sortRoles((roles.data?.roles ?? []).filter((r) => !isEveryone(r))).map((r) => ({
      id: `r:${r.id}` as const,
      name: r.name,
      detail: t("skills.access.roleDetail", { count: r.people }),
      group: t("skills.access.roles"),
      lead: <RoleMark color={r.color} icon={r.icon} size={24} />,
    })),
    {
      id: "agents",
      name: t("noticePrefs.from.allAgents"),
      group: agents,
      lead: <Icon name="agent" size={20} />,
    },
    ...dir.agents.map((a) => ({
      id: `a:${a.id}` as const,
      name: a.name,
      detail: a.role,
      group: agents,
      lead: <AgentAvatar agentId={a.id} name={a.name} size="sm" />,
    })),
  ];
}

/** "Receber notificações de": the people, roles and agents whose notifications I want, picked by name (ADR 0071 §8). */
export function NoticeFromDialog({
  from,
  subjects,
  onClose,
}: {
  from: NoticeFrom | null | undefined;
  subjects: NonNullable<ReturnType<typeof useNoticeSubjects>>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const save = useSetNoticeFrom(org.id);
  const [draft, setDraft] = useState(() => presentFrom(from ?? NOTICE_FROM_NOBODY, new Set(subjects.map((s) => s.id))));
  const submit = () =>
    save.mutate(draft, {
      onSuccess: () => {
        toast.show(t("common.saved"), "success");
        onClose();
      },
      onError: () => toast.show(t("noticePrefs.failed"), "error"),
    });
  return (
    <AccessDialog<"on">
      title={t("noticePrefs.from.title")}
      description={t("noticePrefs.level.help")}
      sections={{ title: t("noticePrefs.level.chosen") }}
      base={[]}
      subjects={subjects}
      levelOf={(s) => (inNoticeFrom(draft, s.id as NoticeFromKey) ? "on" : undefined)}
      levelsFor={(s) =>
        coveredByAll(draft, s.id as NoticeFromKey) ? [] : [{ value: "on", label: t("noticePrefs.level.chosen") }]
      }
      onLevelChange={(s, l) => setDraft((d) => withNoticeFrom(d, s.id as NoticeFromKey, l !== null))}
      labels={{
        add: t("noticePrefs.from.add"),
        addList: t("noticePrefs.from.add"),
        addSearch: t("noticePrefs.from.addSearch"),
        removeOf: (name) => t("common.removeName", { name }),
        levelOf: (name) => name,
        close: t("common.close"),
        cancel: t("common.cancel"),
        save: t("common.save"),
      }}
      unset={noticesNobody(draft)}
      saving={save.isPending}
      onSave={submit}
      onClose={onClose}
    />
  );
}
