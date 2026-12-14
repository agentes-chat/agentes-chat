import type { ChannelOverviewRow } from "@agenteschat/client";
import { useArchiveChannel, useChannelOverview, useUnarchiveChannel } from "@agenteschat/client";
import {
  CHANNEL_OVERVIEW_FILTERS,
  type ChannelOverviewFilters,
  channelOverviewActions,
  channelOverviewCounts,
  channelOverviewFacts,
  channelOverviewKind,
  filterChannelOverview,
} from "@agenteschat/client/lib/channel-overview";
import { errorText } from "@agenteschat/client/lib/errors";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  GroupedFooter,
  GroupedList,
  GroupedRow,
  type IconName,
  SearchField,
  Segmented,
  SkeletonList,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { channelMembersHrefs } from "../chat/members";
import { chatHref } from "../links/logic";
import { LoadFailed } from "../shared/FirstUse";
import { errorHaptic, Loaded, successHaptic } from "../shared/parts";
import { chooseAction, confirmAction, SettingsPage } from "./parts";

const KIND_ICON: Record<ReturnType<typeof channelOverviewKind>, IconName> = {
  chat: "hash",
  forum: "list",
  alerts: "bell",
  voice: "mic",
};

/**
 * Configurações › Canais (ADR 0309), as the web's, for who manages channels: every channel with its type, who can
 * join, who is in it and its last activity, searchable, active or archived. Each row's actions are the ones the phone
 * already has: opening the channel, its members and settings screen (name, topic, who can join), archiving and
 * restoring. A layout and an alerts channel's rules are changed on the web.
 */
export function ChannelsScreen() {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const { orgId } = useOrg();
  const overview = useChannelOverview(orgId);
  const archive = useArchiveChannel(orgId);
  const unarchive = useUnarchiveChannel(orgId);
  const [filters, setFilters] = useState<ChannelOverviewFilters>(CHANNEL_OVERVIEW_FILTERS);
  const title = t("settings.section.channels");
  if (!overview.data) {
    return (
      <SettingsPage title={title} largeTitle>
        {overview.isError ? <LoadFailed onRetry={() => void overview.refetch()} /> : <SkeletonList rows={5} />}
      </SettingsPage>
    );
  }
  const rows = overview.data;
  const counts = channelOverviewCounts(rows);
  const shown = filterChannelOverview(rows, filters);
  const failed = (err: unknown) => {
    errorHaptic();
    toast({ title: errorText(t, err, i18n.language), icon: "x" });
  };
  const act = (c: ChannelOverviewRow) => {
    const can = channelOverviewActions(c);
    chooseAction(
      `#${c.name}`,
      [
        ...(can.includes("open")
          ? [{ label: t("channelsAdmin.open"), onPress: () => router.push(chatHref(c.id)) }]
          : []),
        ...(can.includes("members")
          ? [{ label: t("channelsAdmin.members"), onPress: () => router.push(channelMembersHrefs.list(c.id)) }]
          : []),
        ...(can.includes("unarchive")
          ? [
              {
                label: t("channel.restore"),
                onPress: () =>
                  unarchive.mutate(c.id, {
                    onSuccess: () => {
                      successHaptic();
                      toast({ title: t("channel.restored", { channel: c.name }), icon: "check" });
                    },
                    onError: failed,
                  }),
              },
            ]
          : []),
        ...(can.includes("archive")
          ? [
              {
                label: t("channel.archive"),
                destructive: true,
                onPress: () =>
                  confirmAction({
                    title: t("channelsAdmin.archiveTitle", { name: c.name }),
                    text: t("channelsAdmin.archiveText"),
                    action: t("channel.archive"),
                    cancel: t("common.cancel"),
                    onConfirm: () =>
                      archive.mutate(c.id, {
                        onSuccess: () => {
                          successHaptic();
                          toast({ title: t("channel.archived", { channel: c.name }), icon: "check" });
                        },
                        onError: failed,
                      }),
                  }),
              },
            ]
          : []),
      ],
      t("common.cancel"),
    );
  };
  return (
    <SettingsPage title={title} largeTitle keyboard onRefresh={overview.refetch}>
      <Loaded>
        <GroupedFooter>{t("settings.sectionText.channels")}</GroupedFooter>
        <View style={styles.search}>
          <SearchField
            value={filters.query}
            onChangeText={(query) => setFilters({ ...filters, query })}
            placeholder={t("channelsAdmin.search")}
            accessibilityLabel={t("channelsAdmin.search")}
            autoCorrect={false}
            autoCapitalize="none"
          />
        </View>
        <View style={styles.state}>
          <Segmented
            wide
            items={[
              { key: "active", label: `${t("channelsAdmin.states.active")} ${counts.active}` },
              { key: "archived", label: `${t("channelsAdmin.states.archived")} ${counts.archived}` },
            ]}
            value={filters.state === "archived" ? "archived" : "active"}
            onChange={(k) => setFilters({ ...filters, state: k === "archived" ? "archived" : "active" })}
          />
        </View>
        {shown.length === 0 ? (
          <GroupedFooter>{t("channelsAdmin.emptyTitle")}</GroupedFooter>
        ) : (
          <GroupedList>
            {shown.map((c) => {
              const kind = channelOverviewKind(c);
              const facts = channelOverviewFacts(t, i18n.language, c);
              const kindName = t(kind === "voice" ? "channelsAdmin.types.voice" : `forum.${kind}`);
              const visibility = t(
                c.visibility === "private" ? "channel.visibilityPrivate" : "channel.visibilityPublic",
              );
              return (
                <GroupedRow
                  key={c.id}
                  icon={c.visibility === "private" ? "lock" : KIND_ICON[kind]}
                  label={`#${c.name}`}
                  labelLines={2}
                  belowText={`${kindName} · ${visibility} · ${facts}`}
                  more
                  disabled={archive.isPending || unarchive.isPending}
                  onPress={() => act(c)}
                />
              );
            })}
          </GroupedList>
        )}
        <GroupedFooter>{t("channelsAdmin.privacyNote")}</GroupedFooter>
      </Loaded>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  search: { paddingTop: 4, paddingBottom: 8 },
  state: { paddingBottom: 8 },
});
