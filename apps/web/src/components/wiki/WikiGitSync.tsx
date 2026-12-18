import type { Connection, WikiGitSync as WikiGitSyncState } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  FormStack,
  Input,
  MenuItem,
  MenuSeparator,
  MoreMenu,
  SearchSelect,
  Select,
} from "@agenteschat/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import "./wiki-git-sync.css";

const HOSTS = ["github", "gitlab", "bitbucket", "git"];
const teamGitConnections = (items: Connection[]) =>
  items.filter(
    (connection) => HOSTS.includes(connection.connector) && !connection.ownerUserId && !connection.revokedAt,
  );

export function WikiGitSyncDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const toast = useToast();
  const queryClient = useQueryClient();
  const stateKey = ["wiki", org.id, "git-sync"];
  const state = useQuery({ queryKey: stateKey, queryFn: () => api.wiki.gitSync(org.id) });
  const connections = useQuery({ queryKey: ["connectors", org.id], queryFn: () => api.connectors.list(org.id) });
  const choices = useMemo(() => teamGitConnections(connections.data ?? []), [connections.data]);
  const [connectionId, setConnectionId] = useState("");
  const [repoPath, setRepoPath] = useState("");
  const [branch, setBranch] = useState("main");
  const [directory, setDirectory] = useState("wiki");
  const [intervalMinutes, setIntervalMinutes] = useState(5);
  const [sync, setSync] = useState<WikiGitSyncState | null>(null);
  const [manualRepository, setManualRepository] = useState(false);
  const selectedConnection = choices.find((connection) => connection.id === connectionId);
  const repoListing = useQuery({
    queryKey: ["org", org.id, "github-repositories"],
    queryFn: () => api.githubApp.repositories(org.id),
    enabled: Boolean(selectedConnection && selectedConnection.connector !== "git"),
    staleTime: 60_000,
    retry: false,
  });
  useEffect(() => {
    if (!state.data) return;
    setSync(state.data);
    setConnectionId(state.data.connectionId);
    setRepoPath(state.data.repoPath);
    setBranch(state.data.branch);
    setDirectory(state.data.directory);
    setIntervalMinutes(state.data.intervalMinutes);
  }, [state.data]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: stateKey });
  const save = useMutation({
    mutationFn: () => api.wiki.configureGitSync(org.id, { connectionId, repoPath, branch, directory, intervalMinutes }),
    onSuccess: (saved) => {
      setSync(saved);
      toast.show(t("wiki.gitSync.saved"), "success");
      void refresh();
    },
    onError: (error) => toast.show(errorText(t, error), "error"),
  });
  const run = useMutation({
    mutationFn: () => api.wiki.runGitSync(org.id),
    onSuccess: (result) => {
      toast.show(
        t("wiki.gitSync.finished", { pulled: result.pulled, pushed: result.pushed, conflicts: result.conflicts }),
        "success",
      );
      void refresh();
      void queryClient.invalidateQueries({ queryKey: ["wiki", org.id] });
    },
    onError: (error) => {
      toast.show(errorText(t, error), "error");
      void refresh();
    },
  });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => api.wiki.setGitSyncEnabled(org.id, enabled),
    onSuccess: (updated) => {
      setSync(updated);
      void refresh();
    },
    onError: (error) => toast.show(errorText(t, error), "error"),
  });
  const resolve = useMutation({
    mutationFn: ({ id, choice }: { id: string; choice: "wiki" | "git" }) =>
      api.wiki.resolveGitConflict(org.id, id, choice),
    onSuccess: (updated) => {
      setSync(updated);
      void refresh();
      void queryClient.invalidateQueries({ queryKey: ["wiki", org.id] });
    },
    onError: (error) => toast.show(errorText(t, error), "error"),
  });
  const disconnect = useMutation({
    mutationFn: () => api.wiki.removeGitSync(org.id),
    onSuccess: () => {
      setSync(null);
      setConnectionId("");
      setRepoPath("");
      void refresh();
    },
    onError: (error) => toast.show(errorText(t, error), "error"),
  });
  const busy = save.isPending || run.isPending || toggle.isPending || resolve.isPending || disconnect.isPending;
  const connectionOptions = choices.map((connection) => ({
    value: connection.id,
    label: `${connection.label} · ${connection.connector}`,
    disabled: connection.status === "needs_reconnect",
  }));
  const repositories = useMemo(() => {
    const accounts = [...(repoListing.data?.accounts ?? []), ...(repoListing.data?.elsewhere ?? [])];
    return accounts
      .filter((account) => account.host === selectedConnection?.connector)
      .flatMap((account) =>
        account.repositories.map((repository) => ({
          value: repository.fullName,
          label: repository.fullName,
          group: account.hostLabel,
        })),
      );
  }, [repoListing.data, selectedConnection?.connector]);
  const repositoryOptions =
    repoPath && !repositories.some((repository) => repository.value === repoPath)
      ? [{ value: repoPath, label: repoPath }, ...repositories]
      : repositories;

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("wiki.gitSync.title")}
      description={t("wiki.gitSync.description")}
      size="md"
    >
      <DialogBody>
        <FormStack className="wiki-git-sync__form">
          {state.isLoading || connections.isLoading ? (
            <p className="muted">{t("common.loading")}</p>
          ) : (
            <>
              {choices.length === 0 && <p className="wiki-git-sync__notice">{t("wiki.gitSync.noConnection")}</p>}
              <Field label={t("wiki.gitSync.connection")}>
                <Select
                  value={connectionId}
                  onValueChange={(value) => {
                    setConnectionId(value);
                    setRepoPath("");
                    setManualRepository(false);
                  }}
                  options={connectionOptions}
                  placeholder={t("wiki.gitSync.chooseConnection")}
                  disabled={!choices.length || busy}
                />
              </Field>
              <Field label={t("wiki.gitSync.repository")} example={t("wiki.gitSync.repositoryExample")}>
                {repositoryOptions.length > 0 && !manualRepository ? (
                  <>
                    <SearchSelect
                      value={repoPath}
                      onValueChange={setRepoPath}
                      options={repositoryOptions}
                      disabled={busy}
                      placeholder={t("repos.search")}
                      labels={{
                        search: t("repos.search"),
                        searchPlaceholder: t("repos.search"),
                        noResults: t("repos.none"),
                        list: t("wiki.gitSync.repository"),
                      }}
                    />
                    <Button type="button" size="sm" variant="ghost" onClick={() => setManualRepository(true)}>
                      {t("wiki.gitSync.enterManually")}
                    </Button>
                  </>
                ) : (
                  <>
                    <Input
                      value={repoPath}
                      onChange={(event) => setRepoPath(event.target.value)}
                      placeholder="team/project"
                    />
                    {repositories.length > 0 && (
                      <Button type="button" size="sm" variant="ghost" onClick={() => setManualRepository(false)}>
                        {t("wiki.gitSync.chooseFromList")}
                      </Button>
                    )}
                  </>
                )}
              </Field>
              <div className="wiki-git-sync__pair">
                <Field label={t("wiki.gitSync.branch")}>
                  <Input value={branch} onChange={(event) => setBranch(event.target.value)} placeholder="main" />
                </Field>
                <Field label={t("wiki.gitSync.directory")} example={t("wiki.gitSync.directoryExample")}>
                  <Input value={directory} onChange={(event) => setDirectory(event.target.value)} placeholder="wiki" />
                </Field>
              </div>
              <Field label={t("wiki.gitSync.interval")}>
                <Select
                  value={String(intervalMinutes)}
                  onValueChange={(value) => setIntervalMinutes(Number(value))}
                  options={[1, 5, 15, 30, 60].map((minutes) => ({
                    value: String(minutes),
                    label: t("wiki.gitSync.minutes", { count: minutes }),
                  }))}
                  disabled={busy}
                />
              </Field>
              {sync && (
                <div className="wiki-git-sync__status" aria-live="polite">
                  <div className="wiki-git-sync__status-copy">
                    <span className="wiki-git-sync__dot" data-paused={!sync.enabled || undefined} />
                    <span>{sync.enabled ? t("wiki.gitSync.active") : t("wiki.gitSync.paused")}</span>
                    {sync.lastSyncedAt && (
                      <span className="muted">
                        {t("wiki.gitSync.lastSync", { date: new Date(sync.lastSyncedAt).toLocaleString() })}
                      </span>
                    )}
                    {sync.lastError && <span className="wiki-git-sync__error">{t("wiki.gitSync.syncFailed")}</span>}
                  </div>
                  <MoreMenu disabled={busy}>
                    <MenuItem icon="refresh" disabled={busy || !sync.enabled} onSelect={() => run.mutate()}>
                      {t("wiki.gitSync.syncNow")}
                    </MenuItem>
                    <MenuItem
                      icon={sync.enabled ? "pause" : "play"}
                      disabled={busy}
                      onSelect={() => toggle.mutate(!sync.enabled)}
                    >
                      {sync.enabled ? t("wiki.gitSync.pause") : t("wiki.gitSync.resume")}
                    </MenuItem>
                    <MenuSeparator />
                    <MenuItem icon="trash" danger disabled={busy} onSelect={() => disconnect.mutate()}>
                      {t("wiki.gitSync.disconnect")}
                    </MenuItem>
                  </MoreMenu>
                </div>
              )}
              {(sync?.conflicts.length ?? 0) > 0 && (
                <section className="wiki-git-sync__conflicts" aria-label={t("wiki.gitSync.conflicts")}>
                  <h3>{t("wiki.gitSync.conflicts")}</h3>
                  <p>{t("wiki.gitSync.conflictDescription")}</p>
                  {sync?.conflicts.map((conflict) => (
                    <div className="wiki-git-sync__conflict" key={conflict.id}>
                      <code>{conflict.path}</code>
                      <div className="wiki-git-sync__previews">
                        <div>
                          <strong>{t("wiki.gitSync.wikiVersion")}</strong>
                          <pre>{conflict.wikiBody}</pre>
                        </div>
                        <div>
                          <strong>{t("wiki.gitSync.gitVersion")}</strong>
                          {conflict.kind === "deleted" ? (
                            <p>{t("wiki.gitSync.gitDeletedPreview")}</p>
                          ) : (
                            <pre>{conflict.gitBody}</pre>
                          )}
                        </div>
                      </div>
                      {conflict.kind === "deleted" ? (
                        <div className="wiki-git-sync__choices">
                          <Button
                            size="sm"
                            disabled={busy}
                            onClick={() => resolve.mutate({ id: conflict.id, choice: "wiki" })}
                          >
                            {t("wiki.gitSync.keepWiki")}
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            disabled={busy}
                            onClick={() => resolve.mutate({ id: conflict.id, choice: "git" })}
                          >
                            {t("wiki.gitSync.acceptDeletion")}
                          </Button>
                        </div>
                      ) : (
                        <div className="wiki-git-sync__choices">
                          <Button
                            size="sm"
                            disabled={busy}
                            onClick={() => resolve.mutate({ id: conflict.id, choice: "wiki" })}
                          >
                            {t("wiki.gitSync.keepWiki")}
                          </Button>
                          <Button
                            size="sm"
                            disabled={busy}
                            onClick={() => resolve.mutate({ id: conflict.id, choice: "git" })}
                          >
                            {t("wiki.gitSync.keepGit")}
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                </section>
              )}
            </>
          )}
        </FormStack>
      </DialogBody>
      <DialogFooter>
        <Button
          variant="primary"
          disabled={busy || !connectionId || !repoPath || !branch || !directory}
          loading={save.isPending}
          onClick={() => save.mutate()}
        >
          {t("common.save")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
