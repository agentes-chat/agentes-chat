import { useArchiveMemories, useMemory } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { filterMemories, MEMORY_TABS, type MemoryTab } from "@agenteschat/client/lib/memories";
import { memoryLine } from "@agenteschat/client/lib/proposals";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import { useDeferredValue, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Button,
  EmptyState,
  Filters,
  GroupedList,
  GroupedRow,
  SCREEN_X,
  SearchField,
  SkeletonList,
  Text,
  useRevealCount,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { AgentMissing } from "../agents/AgentMissing";
import { canEditMemories } from "../agents/logic";
import { useMemoryRowOrigin } from "../agents/useMemoryOriginText";
import { Gap, SettingsPage } from "../settings/parts";
import { LoadFailed, NoMatch } from "../shared/FirstUse";
import { useDirectory, useMeId, useMyRoleIds, useOrgId } from "../shared/hooks";
import { successHaptic } from "../shared/parts";

/** Everything an agent knows, on a page of its own. */
export const openAgentMemories = (id: string) => router.push(`/agent-memories/${id}`);

/** Above this many memories the page gets its search. */
const SEARCH_FROM = 6;

/**
 * All an agent knows, as the web's memory page: its facts, its lessons and what was archived, each row opening its
 * memory. "Select" turns a list's rows into choices, archived or restored together with Undo; the ones that didn't
 * change stay picked.
 */
export function AgentMemoriesScreen({ agentId }: { agentId: string }) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const { org } = useOrg();
  const meId = useMeId();
  const roleIds = useMyRoleIds();
  const toast = useToast();
  const agent = useDirectory().agentById.get(agentId);
  const memory = useMemory(orgId, agentId);
  const many = useArchiveMemories(orgId, agentId);
  const rowOrigin = useMemoryRowOrigin();
  const [tab, setTab] = useState<MemoryTab>("known");
  const [q, setQ] = useState("");
  const query = useDeferredValue(q);
  // Null while the rows open their pages.
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const reveal = useRevealCount();
  const title = t("memory.title", agentGrammar(agent?.name ?? ""));
  if (!agent || !memory.data) {
    return (
      <SettingsPage title={title}>
        {!agent ? (
          <AgentMissing />
        ) : memory.isError ? (
          <LoadFailed error={memory.error} onRetry={() => void memory.refetch()} size="page" />
        ) : (
          <SkeletonList rows={4} />
        )}
      </SettingsPage>
    );
  }
  const all = memory.data;
  const shown = filterMemories(all, tab, query);
  const chosen = picked ? shown.filter((m) => picked.has(m.id)).map((m) => m.id) : [];
  const archives = tab !== "archived";
  const editable = canEditMemories(agent, { id: meId, org, roleIds });
  const toggle = (id: string) =>
    setPicked((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const change = (ids: readonly string[], archived: boolean, undoes = false) =>
    void many.mutateAsync({ ids, archived }).then(({ done, failed, error }) => {
      if (!undoes) setPicked(failed.length > 0 ? new Set(failed) : null);
      const left = t("memory.manyFailed", { count: failed.length });
      const why = failed.length > 0 ? errorText(t, error, i18n.language) : "";
      if (done.length === 0) return toast({ title: left, subtitle: why, icon: "x" });
      successHaptic();
      toast({
        title: t(archived ? "memory.archivedMany" : "memory.restoredMany", { count: done.length }),
        // One notice says both: a second one would take Undo's place.
        ...(why ? { subtitle: t("common.joinSentences", { a: left, b: why }) } : {}),
        icon: archived ? "archive" : "check",
        ...(undoes ? {} : { action: { label: t("agentGroups.undo"), onPress: () => change(done, !archived, true) } }),
      });
    });
  return (
    <SettingsPage
      title={title}
      locked={many.isPending}
      onRefresh={memory.refetch}
      {...(picked
        ? {
            action: { label: t("common.cancel"), onPress: () => setPicked(null) },
            bottom: (
              <View style={styles.bar}>
                <Text variant="subhead" tone="muted">
                  {t("drive.selected", { count: chosen.length })}
                </Text>
                <View style={styles.grow}>
                  <Button
                    variant="secondary"
                    wide
                    label={t(archives ? "memory.archive" : "memory.restore")}
                    loading={many.isPending}
                    disabled={chosen.length === 0 || many.isPending}
                    onPress={() => change(chosen, archives)}
                  />
                </View>
              </View>
            ),
          }
        : editable && shown.length > 0
          ? {
              actions: [
                {
                  icon: "checkc",
                  sf: "checkmark.circle",
                  label: t("vault.bulk.select"),
                  onPress: () => setPicked(new Set()),
                },
              ],
            }
          : {})}
    >
      {all.length === 0 ? (
        <EmptyState
          size="page"
          icon="brain"
          title={t("memory.emptyTitle", { name: agent.name })}
          subtitle={t(isRightHand(agent) ? "memory.emptyTextPersonal" : modeKey(org, "memory.emptyText"))}
        />
      ) : (
        <>
          {all.length > SEARCH_FROM ? (
            <View style={styles.search}>
              <SearchField
                value={q}
                onChangeText={setQ}
                placeholder={t("memory.search")}
                accessibilityLabel={t("memory.search")}
              />
            </View>
          ) : (
            <Gap />
          )}
          {/* The chips scroll to the screen's edges; the first one starts where the groups do. */}
          <View style={styles.bleed}>
            <Filters
              items={MEMORY_TABS.map((key) => ({ key, label: t(`memory.tabs.${key}`) }))}
              value={tab}
              onChange={(key) => {
                setTab(key as MemoryTab);
                setPicked(null);
              }}
            />
          </View>
          <Gap />
          {shown.length === 0 ? (
            query.trim() ? (
              <NoMatch q={query} onClear={() => setQ("")} />
            ) : (
              <EmptyState size="panel" icon="brain" title={t("memory.emptyTab")} />
            )
          ) : (
            <>
              {picked && shown.length > 1 && chosen.length < shown.length ? (
                <>
                  <GroupedList>
                    <GroupedRow
                      icon="checkc"
                      label={t("vault.bulk.selectAll", { count: shown.length })}
                      onPress={() => setPicked(new Set(shown.map((m) => m.id)))}
                    />
                  </GroupedList>
                  <Gap />
                </>
              ) : null}
              <GroupedList>
                {shown.slice(0, reveal).map((m) => (
                  <GroupedRow
                    key={m.id}
                    label={m.summary ?? memoryLine(t, m)}
                    labelLines={4}
                    sub={rowOrigin(m)}
                    {...(picked
                      ? { many: true, checked: picked.has(m.id), onPress: () => toggle(m.id) }
                      : archives
                        ? { chevron: true, onPress: () => router.push(`/memory/${m.id}`) }
                        : editable
                          ? { action: { label: t("memory.restore"), onPress: () => change([m.id], false) } }
                          : {})}
                  />
                ))}
              </GroupedList>
            </>
          )}
        </>
      )}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", gap: SPACE[3] },
  grow: { flex: 1, minWidth: 0 },
  search: { paddingVertical: SPACE[3] },
  bleed: { marginHorizontal: -SCREEN_X },
});
