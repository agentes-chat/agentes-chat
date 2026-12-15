import { type SharingPolicy, type SharingSettings, useApi } from "@agenteschat/client";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  SearchField,
  SkeletonList,
  Text,
  useToast,
} from "@/ui";
import { Page } from "../me/parts";
import { chooseAction } from "../settings/parts";
import { useDirectory, useErrorToast, useMeId, useOrgId } from "../shared/hooks";

export function SharingScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi().dataSharing,
    org = useOrgId(),
    me = useMeId();
  const { t } = useTranslation();
  const settings = useQuery({
    queryKey: ["org", org, "sharing", me, id],
    queryFn: () => api.get(org, id),
    retry: false,
    gcTime: 0,
  });
  const save = useMutation({
    mutationFn: (input: { policy: SharingPolicy | null; source?: string; limit?: boolean }) => {
      const data = settings.data;
      if (!data) throw new Error();
      const { policy, source, limit } = input;
      if (limit) return api.saveLimit(org, id, { revision: data.revision, limit: policy });
      const overrides = { ...data.overrides };
      if (source) {
        if (policy) overrides[source] = policy;
        else delete overrides[source];
      }
      return api.save(org, id, {
        revision: data.revision,
        policy: source ? data.policy : (policy ?? data.policy),
        overrides,
      });
    },
    onError: useErrorToast(),
    onSettled: async () => {
      await settings.refetch();
    },
  });
  return (
    <Page title={t("dataSharing.title")} locked={save.isPending} onRefresh={settings.refetch}>
      {settings.isError ? (
        <Button variant="primary" label={t("common.retry")} onPress={() => void settings.refetch()} />
      ) : !settings.data ? (
        <SkeletonList rows={3} />
      ) : (
        <SharingEditor
          data={settings.data}
          update={(policy, source, limit) => save.mutate({ policy, source, limit })}
        />
      )}
    </Page>
  );
}
function SharingEditor({
  data,
  update,
}: {
  data: SharingSettings;
  update: (p: SharingPolicy | null, source?: string, limit?: boolean) => void;
}) {
  const { t } = useTranslation();
  const [q, search] = useState("");
  const [editing, edit] = useState<{ label: string; channels: string[]; source?: string; limit: boolean } | null>(null);
  const choose = (label: string, current: SharingPolicy | null, source?: string, limit = false) => {
    const options = (["private", "ask", "trusted", "anywhere"] as const).map((mode) => ({
      label: t(`dataSharing.${mode}`),
      onPress: () =>
        mode === "trusted"
          ? edit({ label, channels: current?.channelIds ?? [], source, limit })
          : update({ mode, channelIds: [] }, source, limit),
    }));
    chooseAction(
      label,
      [
        ...options,
        ...(source || limit
          ? [
              {
                label: t(limit ? "dataSharing.noLimit" : "dataSharing.inherit"),
                onPress: () => update(null, source, limit),
              },
            ]
          : []),
      ],
      t("mobile.common.cancel"),
    );
  };
  if (editing)
    return (
      <>
        <GroupedHeader>{editing.label}</GroupedHeader>
        <GroupedList>
          {data.channels.map((c) => (
            <GroupedRow
              key={c.id}
              label={`#${c.name}`}
              icon={editing.channels.includes(c.id) ? "check" : "hash"}
              onPress={() =>
                edit({
                  ...editing,
                  channels: editing.channels.includes(c.id)
                    ? editing.channels.filter((id) => id !== c.id)
                    : [...editing.channels, c.id],
                })
              }
            />
          ))}
        </GroupedList>
        <Button
          variant="primary"
          disabled={!editing.channels.length}
          label={t("dataSharing.save")}
          onPress={() => {
            update({ mode: "trusted", channelIds: editing.channels }, editing.source, editing.limit);
            edit(null);
          }}
        />
        <Button variant="text" label={t("mobile.common.cancel")} onPress={() => edit(null)} />
      </>
    );
  const label = (p: SharingPolicy) =>
    p.mode === "trusted"
      ? [
          t("dataSharing.trusted"),
          ...data.channels.filter((c) => p.channelIds.includes(c.id)).map((c) => `#${c.name}`),
        ].join(" · ")
      : t(`dataSharing.${p.mode}`);
  return (
    <>
      <GroupedFooter>{t("dataSharing.description")}</GroupedFooter>
      <GroupedList>
        {data.canEdit ? (
          <GroupedRow
            label={t("dataSharing.defaultPolicy")}
            value={label(data.policy)}
            onPress={() => choose(t("dataSharing.defaultPolicy"), data.policy)}
          />
        ) : null}
        <GroupedRow
          label={t("dataSharing.limit")}
          value={data.limit ? label(data.limit) : t("dataSharing.noLimit")}
          onPress={data.canLimit ? () => choose(t("dataSharing.limit"), data.limit, undefined, true) : undefined}
        />
      </GroupedList>
      {data.canEdit ? (
        <>
          <GroupedHeader>{t("dataSharing.sources")}</GroupedHeader>
          <SearchField
            value={q}
            onChangeText={search}
            accessibilityLabel={t("dataSharing.sources")}
            placeholder={t("mobile.tabs.search")}
          />
          <GroupedList>
            {data.sources
              .filter((s) => s.title.toLowerCase().includes(q.trim().toLowerCase()))
              .map((s) => (
                <GroupedRow
                  label={s.title}
                  key={s.id}
                  sub={s.parentId ? data.sources.find((p) => p.id === s.parentId)?.title : undefined}
                  value={data.overrides[s.id] ? label(data.overrides[s.id]) : t("dataSharing.inherit")}
                  onPress={() => choose(s.title, data.overrides[s.id] ?? null, s.id)}
                />
              ))}
          </GroupedList>
        </>
      ) : null}
    </>
  );
}
export function SharingInbox() {
  const org = useOrgId(),
    api = useApi().dataSharing,
    me = useMeId(),
    dir = useDirectory();
  const { t } = useTranslation(),
    toast = useToast();
  const pending = useQuery({
    queryKey: ["org", org, "sharing-inbox", me],
    queryFn: () => api.pending(org),
    enabled: !!me && !!api,
    retry: false,
    refetchInterval: 30000,
    gcTime: 0,
  });
  const decide = useMutation({
    mutationFn: ({ id, action }: { id: string; action: "share" | "dm" | "cancel" }) => api.decide(org, id, action),
    onSuccess: (r) => {
      if (r.status === "changed") toast({ title: t("dataSharing.changed"), icon: "x" });
    },
    onError: useErrorToast(),
    onSettled: async () => {
      await pending.refetch();
    },
  });
  if (pending.isError || !pending.data?.length) return null;
  return (
    <>
      {pending.data.map((p) => (
        <GroupedList key={p.id}>
          <GroupedHeader>{t("dataSharing.preview")}</GroupedHeader>
          <GroupedRow label={dir.agentName(p.agentId) ?? t("dataSharing.preview")} value={`#${p.channelName}`} />
          <Text selectable>{p.content}</Text>
          <GroupedFooter>{`${t("dataSharing.audience")} · ${p.audience.map((id) => dir.memberById.get(id)?.name ?? id).join(", ")}`}</GroupedFooter>
          {(["share", "dm", "cancel"] as const).map((action) => (
            <GroupedRow
              key={action}
              label={t(`dataSharing.${action}`)}
              disabled={decide.isPending}
              onPress={() => decide.mutate({ id: p.id, action })}
            />
          ))}
        </GroupedList>
      ))}
    </>
  );
}
