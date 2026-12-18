import { useApi, useConnections, useGitHubRepos } from "@agenteschat/client";
import { can } from "@agenteschat/client/lib/permissions";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, TextInput, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Button,
  GroupedField,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  SearchField,
  Text,
  useToast,
} from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { SettingsPage } from "../settings/parts";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useOrgId } from "../shared/hooks";

const HOSTS = ["github", "gitlab", "bitbucket", "git"];

export function WikiGitSyncScreen() {
  const { t } = useTranslation();
  const api = useApi();
  const toast = useToast();
  const c = useColors();
  const orgId = useOrgId();
  const { org } = useOrg();
  const queryClient = useQueryClient();
  const writable = can(org, "manage_connectors") && can(org, "edit_wiki");
  const syncKey = ["wiki", orgId, "git-sync"];
  const sync = useQuery({ queryKey: syncKey, queryFn: () => api.wiki.gitSync(orgId) });
  const connectionsQuery = useConnections(orgId, writable);
  const connections = useMemo(
    () => (connectionsQuery.data ?? []).filter((x) => HOSTS.includes(x.connector) && !x.ownerUserId && !x.revokedAt),
    [connectionsQuery.data],
  );
  const [connectionId, setConnectionId] = useState("");
  const [repoPath, setRepoPath] = useState("");
  const [branch, setBranch] = useState("main");
  const [directory, setDirectory] = useState("wiki");
  const [interval, setInterval] = useState(5);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const selectedConnection = connections.find((connection) => connection.id === connectionId);
  const repoListing = useGitHubRepos(
    orgId,
    Boolean(writable && selectedConnection && selectedConnection.connector !== "git"),
  );
  const repositories = useMemo(
    () =>
      [...(repoListing.data?.accounts ?? []), ...(repoListing.data?.elsewhere ?? [])]
        .filter((account) => account.host === selectedConnection?.connector)
        .flatMap((account) => account.repositories),
    [repoListing.data, selectedConnection?.connector],
  );
  const suggestions = repoPath.trim()
    ? repositories
        .filter((repo) => repo.fullName.toLocaleLowerCase().includes(repoPath.trim().toLocaleLowerCase()))
        .slice(0, 8)
    : [];
  const form = sync.data;

  useEffect(() => {
    if (!form) return;
    setConnectionId(form.connectionId);
    setRepoPath(form.repoPath);
    setBranch(form.branch);
    setDirectory(form.directory);
    setInterval(form.intervalMinutes);
  }, [form]);

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: syncKey }),
      queryClient.invalidateQueries({ queryKey: ["wiki", orgId] }),
    ]);
  };
  const act = async (run: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setError(false);
    try {
      await run();
      await refresh();
      if (done) toast({ title: done, icon: "check" });
    } catch {
      setError(true);
      toast({ title: t("wiki.gitSync.syncFailed"), icon: "info" });
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    act(
      () =>
        api.wiki.configureGitSync(orgId, {
          connectionId,
          repoPath: repoPath.trim(),
          branch: branch.trim(),
          directory: directory.trim(),
          intervalMinutes: interval,
        }),
      t("wiki.gitSync.saved"),
    );

  const action = writable
    ? {
        label: t("common.save"),
        onPress: () => void save(),
        disabled: busy || !connectionId || !repoPath || !branch || !directory,
      }
    : undefined;

  return (
    <SettingsPage title={t("wiki.gitSync.title")} subtitle={t("wiki.gitSync.description")} action={action}>
      {sync.isError || connectionsQuery.isError ? (
        <LoadFailed onRetry={() => void Promise.all([sync.refetch(), connectionsQuery.refetch()])} />
      ) : (
        <>
          <GroupedHeader>{t("wiki.gitSync.connection")}</GroupedHeader>
          {connections.length ? (
            <GroupedList>
              {connections.map((connection) => (
                <GroupedRow
                  key={connection.id}
                  label={`${connection.label} · ${connection.connector}`}
                  checked={connectionId === connection.id}
                  disabled={busy || connection.status === "needs_reconnect"}
                  onPress={() => {
                    if (connection.id !== connectionId) setRepoPath("");
                    setConnectionId(connection.id);
                  }}
                />
              ))}
            </GroupedList>
          ) : (
            <GroupedFooter>{t("wiki.gitSync.noConnection")}</GroupedFooter>
          )}
          <GroupedHeader>{t("wiki.gitSync.repository")}</GroupedHeader>
          <GroupedList>
            <GroupedField label={t("wiki.gitSync.repository")}>
              <SearchField
                value={repoPath}
                onChangeText={setRepoPath}
                editable={writable && !busy}
                placeholder={t("repos.search")}
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel={t("wiki.gitSync.repository")}
              />
            </GroupedField>
            {suggestions.length > 0 && (
              <GroupedList>
                {suggestions.map((repository) => (
                  <GroupedRow
                    key={repository.fullName}
                    label={repository.fullName}
                    checked={repoPath === repository.fullName}
                    disabled={busy || !writable}
                    onPress={() => setRepoPath(repository.fullName)}
                  />
                ))}
              </GroupedList>
            )}
            <GroupedField label={t("wiki.gitSync.branch")}>
              <TextInput
                value={branch}
                onChangeText={setBranch}
                editable={writable && !busy}
                placeholder="main"
                placeholderTextColor={c.faint}
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel={t("wiki.gitSync.branch")}
                style={[styles.input, { color: c.ink }]}
              />
            </GroupedField>
            <GroupedField label={t("wiki.gitSync.directory")}>
              <TextInput
                value={directory}
                onChangeText={setDirectory}
                editable={writable && !busy}
                placeholder="wiki"
                placeholderTextColor={c.faint}
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel={t("wiki.gitSync.directory")}
                style={[styles.input, { color: c.ink }]}
              />
            </GroupedField>
          </GroupedList>
          <GroupedHeader>{t("wiki.gitSync.interval")}</GroupedHeader>
          <GroupedList>
            {[1, 5, 15, 30, 60].map((minutes) => (
              <GroupedRow
                key={minutes}
                label={t("wiki.gitSync.minutes", { count: minutes })}
                checked={interval === minutes}
                disabled={busy || !writable}
                onPress={() => setInterval(minutes)}
              />
            ))}
          </GroupedList>
          {form && (
            <>
              <GroupedHeader>{t("wiki.gitSync.active")}</GroupedHeader>
              <GroupedList>
                <GroupedRow
                  label={form.enabled ? t("wiki.gitSync.pause") : t("wiki.gitSync.resume")}
                  onPress={() => void act(() => api.wiki.setGitSyncEnabled(orgId, !form.enabled))}
                  disabled={busy || !writable}
                />
                <GroupedRow
                  label={t("wiki.gitSync.syncNow")}
                  onPress={() => void act(() => api.wiki.runGitSync(orgId))}
                  disabled={busy || !form.enabled || !writable}
                />
                <GroupedRow
                  label={t("wiki.gitSync.disconnect")}
                  danger
                  onPress={() => void act(() => api.wiki.removeGitSync(orgId))}
                  disabled={busy || !writable}
                />
              </GroupedList>
              {form.lastSyncedAt && (
                <GroupedFooter>
                  {t("wiki.gitSync.lastSync", { date: new Date(form.lastSyncedAt).toLocaleString() })}
                </GroupedFooter>
              )}
              {form.conflicts.map((conflict) => (
                <View key={conflict.id} style={styles.conflict}>
                  <Text variant="title3">{conflict.path}</Text>
                  <Text variant="body" tone="muted">
                    {t("wiki.gitSync.conflictDescription")}
                  </Text>
                  <View style={[styles.preview, { backgroundColor: c.raised }]}>
                    <Text variant="label">{t("wiki.gitSync.wikiVersion")}</Text>
                    <Text variant="small" numberOfLines={8} selectable>
                      {conflict.wikiBody}
                    </Text>
                  </View>
                  <View style={[styles.preview, { backgroundColor: c.raised }]}>
                    <Text variant="label">{t("wiki.gitSync.gitVersion")}</Text>
                    {conflict.kind === "deleted" ? (
                      <Text variant="small">{t("wiki.gitSync.gitDeletedPreview")}</Text>
                    ) : (
                      <Text variant="small" numberOfLines={8} selectable>
                        {conflict.gitBody}
                      </Text>
                    )}
                  </View>
                  <Button
                    label={t("wiki.gitSync.keepWiki")}
                    variant="secondary"
                    disabled={busy}
                    onPress={() => void act(() => api.wiki.resolveGitConflict(orgId, conflict.id, "wiki"))}
                  />
                  <Button
                    label={conflict.kind === "deleted" ? t("wiki.gitSync.acceptDeletion") : t("wiki.gitSync.keepGit")}
                    variant="secondary"
                    disabled={busy}
                    onPress={() => void act(() => api.wiki.resolveGitConflict(orgId, conflict.id, "git"))}
                  />
                </View>
              ))}
            </>
          )}
          {error && <GroupedFooter>{t("wiki.gitSync.syncFailed")}</GroupedFooter>}
          {form?.lastError && <GroupedFooter>{t("wiki.gitSync.syncFailed")}</GroupedFooter>}
          {busy && <GroupedFooter>{t("common.loading")}</GroupedFooter>}
        </>
      )}
      <View style={styles.end} />
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  input: { paddingHorizontal: SPACE[3] },
  conflict: { gap: SPACE[3], paddingHorizontal: SPACE[4], paddingVertical: SPACE[4] },
  preview: { gap: SPACE[1], padding: SPACE[2], borderRadius: SPACE[2] },
  end: { height: SPACE[6] },
});
