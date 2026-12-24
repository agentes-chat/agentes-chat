import {
  type AgentEmailFilter,
  type AgentEmailHealth,
  type AgentEmailThread,
  useAgentEmail,
  useAgentEmailMutations,
  useAgentEmailSettings,
  useSettled,
} from "@agenteschat/client";
import { editsAgent } from "@agenteschat/client/lib/audience";
import { clockHour, dateFormat } from "@agenteschat/client/lib/format";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Button,
  Chip,
  EmptyState,
  Filters,
  IconButton,
  LIST_AVATAR,
  LineIcon,
  ListRow,
  Notice,
  PersonAvatar,
  RefreshControl,
  SCREEN_X,
  SearchField,
  SkeletonList,
  Text,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { openAgentAi } from "../ai/AgentAiScreen";
import { useFailed } from "../routines/hooks";
import { LoadFailed, NoResults } from "../shared/FirstUse";
import { useColors, useDirectory, usePullRefresh, useRefetchOnReturn, useWhen } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { PushedLargeTitle } from "../shared/PushedLargeTitle";
import { copyText, Tile } from "../shared/parts";
import { openAgentEmailSettings } from "./AgentEmailSettingsScreen";
import { openAgentEmailThread } from "./AgentEmailThreadScreen";
import { type EmailNames, healthNotice, threadMark } from "./agent-email";

/** How long the search waits for the typing to rest before it asks the server. */
const SEARCH_AFTER_MS = 300;

const FILTERS: readonly AgentEmailFilter[] = ["all", "waiting", "held"];

/** Opens an agent's email. */
export const openAgentEmail = (id: string) => router.push({ pathname: "/agent-email/[id]", params: { id } });

/** Copies an email address, and says so where the system doesn't. */
export function useCopyAddress() {
  const { t } = useTranslation();
  const toast = useToast();
  return (address: string) =>
    void copyText(address, { confirm: () => toast({ title: t("mobile.agentMail.copied"), icon: "check" }) });
}

/** Many of the workspace's emails come back or are marked as spam, or sending stopped for it. */
export function EmailHealthNotice({ health }: { health: AgentEmailHealth | undefined }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const locale = i18n.language;
  const notice = healthNotice(t, locale, health, org?.name ?? "", (iso) =>
    dateFormat(locale, { weekday: "long", hour: clockHour(locale), minute: "2-digit" }).format(new Date(iso)),
  );
  if (!notice) return null;
  return (
    <Notice icon="info" tone={notice.paused ? "danger" : "neutral"} style={styles.notice}>
      <Text variant="small" tone="ink" style={styles.strong}>
        {notice.title}
      </Text>
      <Text variant="small" tone="ink2">
        {notice.text}
      </Text>
    </Notice>
  );
}

/**
 * An agent's own email (ADR 0333), as the web's Email tab: its address, what stops it from answering, and its
 * conversations with the filters and the search; the address on its way, off or refused in their place. For who edits
 * the agent (the server refuses the rest). A conversation held for safety is only named: nobody opens it.
 */
export function AgentEmailScreen({ id }: { id: string }) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const dir = useDirectory();
  const failed = useFailed();
  const agent = dir.agentById.get(id);
  const reads = Boolean(agent?.email) && editsAgent(agent);
  const settings = useAgentEmailSettings(orgId, id, reads);
  const { update } = useAgentEmailMutations(orgId);
  const copyAddress = useCopyAddress();
  const [filter, setFilter] = useState<AgentEmailFilter>("all");
  const [q, setQ] = useState("");
  const search = useSettled(q, SEARCH_AFTER_MS).trim();
  const state = settings.data?.state ?? agent?.email?.state;
  const address = settings.data?.address ?? agent?.email?.address ?? "";
  const coming = state === "creating" || state === "failed";
  const list = useAgentEmail(orgId, id, { filter, q: search, enabled: reads && !coming });
  useRefetchOnReturn(list.refetch);
  const pull = usePullRefresh(() => Promise.allSettled([settings.refetch(), ...(coming ? [] : [list.refetch()])]));
  const threads = useMemo(() => list.data?.pages.flatMap((p) => p.threads) ?? [], [list.data]);
  const first = list.data?.pages[0];
  const title = t("mobile.agentMail.title");

  if (!agent || !reads) {
    return (
      <PushedLargeTitle title={title}>
        <EmptyState size="page" icon="mail" title={t("common.gone")} />
      </PushedLargeTitle>
    );
  }

  const names: EmailNames = { name: agent.name, workspace: org?.name ?? "", writers: settings.data?.writers };
  const facts = { ...names, address };
  const turnOn = (label: string) => (
    <Button
      variant="primary"
      size="sm"
      wrap
      label={label}
      loading={update.isPending}
      onPress={() => update.mutate({ agentId: id, enabled: true }, { onError: failed })}
    />
  );
  const plain = filter === "all" && !search;
  const nothing = list.isSuccess && threads.length === 0;
  const off = state === "off";

  return (
    <PushedLargeTitle
      title={title}
      keyboard
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
      actions={[
        {
          icon: "filter",
          sf: "slider.horizontal.3",
          label: t("mobile.agentMail.settings"),
          onPress: () => openAgentEmailSettings(id),
        },
      ]}
    >
      <ListRow
        leading={<Tile icon="mail" size={LIST_AVATAR} />}
        title={address}
        titleLines={0}
        opens={false}
        accessibilityLabel={`${t("mobile.agentMail.copy")}, ${address}`}
        trailing={<IconButton icon="copy" label={t("mobile.agentMail.copy")} onPress={() => copyAddress(address)} />}
        onPress={() => copyAddress(address)}
      />
      {coming ? (
        <EmptyState
          size="panel"
          agent={agentLook(agent)}
          mood="deal"
          title={t(`mobile.agentMail.${state}.title`, facts)}
          subtitle={t(`mobile.agentMail.${state}.text`, facts)}
          {...(state === "failed" ? { action: turnOn(t("common.retry")) } : {})}
        />
      ) : (
        <>
          <EmailHealthNotice health={first?.health} />
          {first?.notice === "plan" ? (
            <Notice
              icon="info"
              style={styles.notice}
              action={{ label: t("mobile.agentMail.notice.planAction"), onPress: () => openAgentAi(id) }}
            >
              <Text variant="small" tone="ink2">
                {t("mobile.agentMail.notice.plan", facts)}
              </Text>
            </Notice>
          ) : first?.notice === "workspace_paused" ? (
            <Notice icon="info" style={styles.notice}>
              <Text variant="small" tone="ink2">
                {t("mobile.agentMail.notice.workspace", facts)}
              </Text>
            </Notice>
          ) : null}
          {plain && nothing ? null : (
            <>
              <View style={styles.search}>
                <SearchField
                  value={q}
                  onChangeText={setQ}
                  placeholder={t("mobile.agentMail.search")}
                  accessibilityLabel={t("mobile.agentMail.search")}
                  returnKeyType="search"
                />
              </View>
              <Filters
                items={FILTERS.map((key) => ({
                  key,
                  label: t(`mobile.agentMail.filter.${key}`),
                  ...(key !== "all" && first?.counts[key] ? { count: first.counts[key] } : {}),
                }))}
                value={filter}
                onChange={(key) => setFilter(key as AgentEmailFilter)}
              />
            </>
          )}
          {off && threads.length > 0 ? (
            <Notice
              icon="mail"
              style={styles.notice}
              action={{
                label: t("mobile.agentMail.off.action"),
                loading: update.isPending,
                onPress: () => update.mutate({ agentId: id, enabled: true }, { onError: failed }),
              }}
            >
              <Text variant="small" tone="ink2">
                {t("mobile.agentMail.off.title", facts)}
              </Text>
            </Notice>
          ) : null}
          {list.isPending ? <SkeletonList rows={5} /> : null}
          {list.isError && !list.data ? <LoadFailed onRetry={() => void list.refetch()} /> : null}
          {!nothing ? null : search ? (
            <NoResults
              title={t("mobile.agentMail.empty.noMatch", { q: search })}
              label={t("filters.clearSearch")}
              onPress={() => setQ("")}
            />
          ) : filter === "waiting" ? (
            <EmptyState size="panel" icon="check" title={t("mobile.agentMail.empty.waiting")} />
          ) : filter === "held" ? (
            <EmptyState
              size="panel"
              icon="shield"
              title={t("mobile.agentMail.empty.held")}
              subtitle={t("mobile.agentMail.empty.heldText", facts)}
            />
          ) : off ? (
            <EmptyState
              size="panel"
              agent={agentLook(agent)}
              mood="wave"
              title={t("mobile.agentMail.off.title", facts)}
              subtitle={t("mobile.agentMail.off.text", facts)}
              action={turnOn(t("mobile.agentMail.off.action"))}
            />
          ) : (
            <EmptyState
              size="panel"
              agent={agentLook(agent)}
              mood="deal"
              title={t("mobile.agentMail.empty.title")}
              {...(names.writers ? { subtitle: t(`mobile.agentMail.empty.${names.writers}`, facts) } : {})}
            />
          )}
          {threads.map((thread, i) => (
            <ThreadRow
              key={thread.id}
              thread={thread}
              names={names}
              divider={i > 0}
              onOpen={() => openAgentEmailThread(id, thread.id)}
            />
          ))}
          {list.hasNextPage ? (
            <View style={styles.more}>
              <Button
                variant="secondary"
                size="sm"
                label={t("audit.loadMore")}
                loading={list.isFetchingNextPage}
                onPress={() => void list.fetchNextPage()}
              />
            </View>
          ) : null}
        </>
      )}
    </PushedLargeTitle>
  );
}

/** One conversation: who it is with, its subject, and how it stands or how its last email starts. */
function ThreadRow({
  thread,
  names,
  divider,
  onOpen,
}: {
  thread: AgentEmailThread;
  names: EmailNames;
  divider: boolean;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const when = useWhen();
  const who = thread.name?.trim() || thread.address;
  const mark = threadMark(t, thread, names);
  const held = thread.state === "held";
  return (
    <ListRow
      divider={divider}
      leading={<PersonAvatar name={who} size={LIST_AVATAR} />}
      title={who}
      time={when.short(thread.at)}
      sub={
        <View style={styles.lines}>
          <Text variant="small" tone="ink2" numberOfLines={2}>
            {thread.subject || t("mobile.agentMail.thread.noSubject")}
          </Text>
          {mark ? (
            <>
              <View style={styles.chip}>
                <Chip icon={mark.icon} label={mark.text} tone={mark.tone === "wait" ? "wait" : "neutral"} />
              </View>
              {mark.why ? <Text variant="small">{mark.why}</Text> : null}
            </>
          ) : thread.snippet ? (
            <View style={styles.last}>
              {thread.lastIsOurs ? <LineIcon name="replyTo" variant="small" size={14} color={c.muted} /> : null}
              <Text variant="small" numberOfLines={1} style={styles.shrink}>
                {thread.snippet}
              </Text>
            </View>
          ) : null}
        </View>
      }
      {...(held ? { opens: false, disabled: true } : { onPress: onOpen })}
    />
  );
}

const styles = StyleSheet.create({
  search: { paddingHorizontal: SCREEN_X, paddingTop: SPACE[2], paddingBottom: SPACE[1] },
  notice: { marginHorizontal: SCREEN_X, marginTop: SPACE[2] },
  strong: { fontWeight: "600" },
  lines: { gap: SPACE[1] },
  chip: { flexDirection: "row" },
  last: { flexDirection: "row", gap: SPACE[1] },
  shrink: { flexShrink: 1 },
  more: { alignItems: "center", paddingTop: SPACE[4] },
});
