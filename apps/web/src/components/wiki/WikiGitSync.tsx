import type { WikiGitConflictDetail, WikiGitResolution, WikiGitSync } from "@agenteschat/client";
import { errorText, wikiGitError } from "@agenteschat/client/lib/errors";
import { relativeTime } from "@agenteschat/client/lib/format";
import {
  branchToCreate,
  folderToCreate,
  gitAccountName,
  REPOSITORY_ROOT,
  type SyncTarget,
  syncFolderNote,
  syncFolders,
  syncIntervals,
  useWikiGitConflict,
  useWikiGitResolution,
  useWikiGitSetup,
  useWikiGitStatus,
  useWikiGitSync,
  type WikiGitAction,
} from "@agenteschat/client/lib/wiki-git-sync";
import {
  Alert,
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  Disclosure,
  diffLines,
  EmptyState,
  Field,
  FormStack,
  Icon,
  type IconName,
  Input,
  Locked,
  MenuItem,
  MenuSeparator,
  MoreMenu,
  SearchSelect,
  Select,
  type SelectOption,
  Textarea,
} from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AppOnlyRepos } from "@/components/AppOnlyRepos";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import "./wiki-git-sync.css";

type Panel = "status" | "disconnect" | "interval" | { review: string };
type Controls = { busy: boolean; submit: (command: WikiGitAction) => void; back: () => void };

/**
 * The sync at the foot of the wiki's list: how it is in a word, the repository and when it last ran. With none, the way
 * to connect one.
 */
export function WikiGitSyncStatus({ orgId, onOpen }: { orgId: string; onOpen: () => void }) {
  const { t, i18n } = useTranslation();
  const { data: sync } = useWikiGitStatus(orgId);
  if (sync === undefined) return null;
  const review = sync?.conflicts.length ?? 0;
  const [word, icon, bad]: [string, IconName, boolean?] = !sync
    ? [t("wiki.gitSync.connectGit"), "gitPull"]
    : sync.running
      ? [t("wiki.gitSync.running"), "refresh"]
      : sync.lastError
        ? [t("wiki.gitSync.stopped"), "alert", true]
        : review > 0
          ? [t("wiki.gitSync.toResolve", { count: review }), "alert", true]
          : !sync.enabled
            ? [t("wiki.gitSync.paused"), "pause"]
            : sync.pendingCount > 0
              ? [t("wiki.gitSync.pending", { count: sync.pendingCount }), "gitPull"]
              : [t("wiki.gitSync.active"), "check"];
  const about = sync && [sync.repoPath, sync.lastSyncedAt && relativeTime(t, i18n.language, sync.lastSyncedAt)];
  return (
    <Button
      variant="bare"
      className="wiki-tree__row"
      onClick={onOpen}
      title={sync?.lastError ? wikiGitError(t, sync.lastError) : undefined}
    >
      <Icon name={icon} size={14} tone={bad ? "warn" : "faint"} />
      <span className="wiki-tree__t">
        {word}
        {about && <small>{about.filter(Boolean).join(" · ")}</small>}
      </span>
    </Button>
  );
}

export function WikiGitSyncDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const { config, action, busy } = useWikiGitSync(org.id);
  const [panel, setPanel] = useState<Panel>("status");
  const sync = config.data;
  const [unsaved, setUnsaved] = useState(false);
  const back = () => {
    setUnsaved(false);
    setPanel("status");
  };
  const controls: Controls = {
    busy,
    back,
    submit: (command) =>
      action.mutate(command, {
        onSuccess: (result) => {
          back();
          if (result)
            toast.show(
              t("wiki.gitSync.finished", { pulled: result.pulled, pushed: result.pushed, conflicts: result.conflicts }),
              result.conflicts ? "info" : "success",
            );
        },
        onError: (error) => toast.show(errorText(t, error), "error"),
      }),
  };
  const review = typeof panel === "object" && sync?.conflicts.find((item) => item.id === panel.review);
  const title = review
    ? t("wiki.gitSync.resolve")
    : panel === "disconnect" && sync
      ? t("wiki.gitSync.disconnect")
      : panel === "interval" && sync
        ? t("wiki.gitSync.interval")
        : sync
          ? t("wiki.gitSync.open")
          : t("wiki.gitSync.title");
  return (
    <Dialog
      open
      unsaved={!!review && unsaved}
      closable={!review || !unsaved}
      onOpenChange={(open) => !open && onClose()}
      title={title}
      size={review ? "lg" : sync ? "sm" : "md"}
    >
      {config.isPending ? (
        <DialogBody>
          <LoadingList count={3} avatar={false} />
        </DialogBody>
      ) : config.isError && !sync ? (
        <DialogBody>
          <ErrorState error={config.error} onRetry={() => void config.refetch()} />
        </DialogBody>
      ) : !sync ? (
        <Setup orgId={org.id} {...controls} back={onClose} />
      ) : review ? (
        <Review key={review.id} orgId={org.id} id={review.id} setUnsaved={setUnsaved} {...controls} />
      ) : panel === "interval" ? (
        <ChangeInterval sync={sync} {...controls} />
      ) : panel === "disconnect" ? (
        <>
          <DialogBody>
            <FormStack>
              <strong className="wiki-git__path">{sync.repoPath}</strong>
              <p className="muted">{t("wiki.gitSync.disconnectHint")}</p>
            </FormStack>
          </DialogBody>
          <DialogFooter>
            <Button onClick={back}>{t("common.cancel")}</Button>
            <Button
              variant="danger"
              loading={action.isPending}
              disabled={busy}
              onClick={() => controls.submit({ type: "disconnect" })}
            >
              {t("wiki.gitSync.disconnect")}
            </Button>
          </DialogFooter>
        </>
      ) : (
        <Status sync={sync} open={setPanel} {...controls} />
      )}
    </Dialog>
  );
}

function Frequency({
  minutes,
  set,
  manual = false,
}: {
  minutes: number;
  set: (value: number) => void;
  manual?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Field label={t("wiki.gitSync.interval")}>
      <Select
        value={String(minutes)}
        onValueChange={(n) => set(Number(n))}
        options={[
          ...syncIntervals.map((count) => ({ value: String(count), label: t("wiki.gitSync.minutes", { count }) })),
          ...(manual ? [{ value: "0", label: t("wiki.gitSync.manual") }] : []),
        ]}
      />
    </Field>
  );
}

function Setup({ orgId, busy, submit, back }: Controls & { orgId: string }) {
  const { t } = useTranslation();
  const form = useWikiGitSetup(orgId);
  const [manual, setManual] = useState(false);
  if (form.connections.isPending)
    return (
      <DialogBody>
        <LoadingList count={3} avatar={false} />
      </DialogBody>
    );
  if (form.connections.isError)
    return (
      <DialogBody>
        <ErrorState error={form.connections.error} onRetry={() => void form.connections.refetch()} />
      </DialogBody>
    );
  if (!form.accounts.length)
    return (
      <DialogBody>
        <EmptyState
          icon="link"
          title={t("wiki.gitSync.noConnection")}
          actions={
            <Link
              className="ac-link"
              to="/org/$orgId/settings/$section"
              params={{ orgId, section: "connectors" }}
              onClick={back}
            >
              {t("settings.section.connectors")}
            </Link>
          }
        />
      </DialogBody>
    );
  const choose = !!form.repositories.length && !manual;
  return (
    <>
      <DialogBody>
        <Locked when={busy}>
          <FormStack>
            <p className="muted wiki-git__intro">{t("wiki.gitSync.description")}</p>
            <Field label={t("wiki.gitSync.connection")}>
              <Select
                value={form.input.connectionId}
                placeholder={t("wiki.gitSync.chooseConnection")}
                onValueChange={(id) => {
                  form.selectAccount(id);
                  setManual(false);
                }}
                options={form.accounts.map((account) => ({ value: account.id, label: gitAccountName(account) }))}
              />
            </Field>
            <Field
              label={t("wiki.gitSync.repository")}
              labelAside={
                !choose &&
                form.repositories.length > 0 && (
                  <Button
                    variant="link"
                    onClick={() => {
                      setManual(false);
                      form.setRepoPath("");
                    }}
                  >
                    {t("wiki.gitSync.chooseFromList")}
                  </Button>
                )
              }
              example={!choose && (form.listing.isFetching ? t("common.loading") : t("wiki.gitSync.repositoryExample"))}
              error={form.target.branches.isError && errorText(t, form.target.branches.error)}
            >
              {choose ? (
                <SearchSelect
                  value={form.repoPath || undefined}
                  onValueChange={form.setRepoPath}
                  options={form.repositories.map((path) => ({ value: path, label: path }))}
                  placeholder={t("wiki.gitSync.choose")}
                  labels={{
                    search: t("repos.search"),
                    searchPlaceholder: t("repos.search"),
                    empty: t("repos.none"),
                    list: t("wiki.gitSync.repository"),
                  }}
                  footer={(close) => (
                    <Button
                      block
                      variant="ghost"
                      icon="edit"
                      onClick={() => {
                        close();
                        setManual(true);
                      }}
                    >
                      {t("wiki.gitSync.enterManually")}
                    </Button>
                  )}
                />
              ) : (
                <Input
                  autoCapitalize="none"
                  spellCheck={false}
                  disabled={!form.account}
                  value={form.repoPath}
                  onChange={(event) => {
                    setManual(true);
                    form.setRepoPath(event.target.value);
                  }}
                />
              )}
            </Field>
            {form.account?.connector === "github" && <AppOnlyRepos />}
            <Target target={form.target} repository={form.input.repoPath} />
            <Frequency minutes={form.interval} set={form.setInterval} manual />
          </FormStack>
        </Locked>
      </DialogBody>
      <DialogFooter>
        <Button onClick={back}>{t("common.cancel")}</Button>
        <Button
          icon="refresh"
          variant="primary"
          disabled={busy || !form.ready}
          loading={busy}
          onClick={() => submit({ type: "connect", input: form.input })}
        >
          {t("wiki.gitSync.connect")}
        </Button>
      </DialogFooter>
    </>
  );
}

/** The branch and the folder, picked from what the repository has. A new name is offered as something to create. */
function Target({ target, repository }: { target: SyncTarget; repository: string }) {
  const { t, i18n } = useTranslation();
  const { branch, known, folder, folders, branches } = target;
  const listed = branches.isSuccess;
  const waiting = branches.isFetching ? t("common.loading") : undefined;
  const branchOption = (name: string): SelectOption => ({ value: name, label: name });
  const branchOptions = known.map((name, i) => ({
    ...branchOption(name),
    group: known.length > 1 ? t(i ? "wiki.gitSync.otherBranches" : "wiki.gitSync.defaultBranch") : undefined,
  }));
  const folderName = (path: string) => (path === REPOSITORY_ROOT ? t("wiki.gitSync.folderRoot") : path);
  const folderOptions = syncFolders(folders.data, folder).map((item): SelectOption => {
    const { note, tooMany } = syncFolderNote(t, i18n.language, item);
    return { value: item.path, label: folderName(item.path), description: note, disabled: tooMany };
  });
  const plus = <Icon name="plus" size={16} />;
  return (
    <>
      <div className="wiki-git__pair">
        <Field label={t("wiki.gitSync.branch")}>
          <SearchSelect
            disabled={!listed}
            value={listed ? branch : undefined}
            onValueChange={target.setBranch}
            options={known.includes(branch) ? branchOptions : [...branchOptions, branchOption(branch)]}
            create={(typed) => {
              const name = branchToCreate(typed, [...known, branch]);
              return name
                ? { value: name, label: t("wiki.gitSync.createBranch", { branch: name }), leading: plus }
                : undefined;
            }}
            placeholder={waiting ?? t("wiki.gitSync.chooseBranch")}
            labels={{
              search: t("wiki.gitSync.searchBranch"),
              searchPlaceholder: t("wiki.gitSync.searchBranch"),
              list: t("wiki.gitSync.branch"),
            }}
          />
        </Field>
        <Field label={t("wiki.gitSync.directory")}>
          <SearchSelect
            disabled={!listed}
            value={listed ? folder : undefined}
            onValueChange={target.setFolder}
            options={folderOptions}
            create={(typed) => {
              const path = folderToCreate(
                typed,
                folderOptions.map((option) => option.value),
              );
              return path
                ? {
                    value: path,
                    label: t("wiki.gitSync.createFolder", { folder: path }),
                    description: t("wiki.gitSync.folderNew"),
                    leading: plus,
                  }
                : undefined;
            }}
            placeholder={waiting ?? t("wiki.gitSync.chooseFolder")}
            labels={{
              search: t("wiki.gitSync.searchFolder"),
              searchPlaceholder: t("wiki.gitSync.searchFolder"),
              list: t("wiki.gitSync.directory"),
            }}
          />
        </Field>
      </div>
      {(target.newBranch || target.emptyRepository) && (
        <p className="muted wiki-git__new ac-iconline">
          {plus}
          <span>
            {target.emptyRepository
              ? t("wiki.gitSync.repositoryIsEmpty", { branch })
              : t("wiki.gitSync.branchIsNew", { repository, branch, from: branches.data?.defaultBranch })}
          </span>
        </p>
      )}
    </>
  );
}

function ChangeInterval({ sync, busy, submit, back }: Controls & { sync: WikiGitSync }) {
  const { t } = useTranslation();
  const [minutes, setMinutes] = useState(sync.intervalMinutes);
  return (
    <>
      <DialogBody>
        <Locked when={busy}>
          <Frequency minutes={minutes} set={setMinutes} />
        </Locked>
      </DialogBody>
      <DialogFooter>
        <Button onClick={back}>{t("common.cancel")}</Button>
        <Button
          variant="primary"
          loading={busy}
          disabled={busy || minutes === sync.intervalMinutes}
          onClick={() => submit({ type: "interval", sync, minutes })}
        >
          {t("common.save")}
        </Button>
      </DialogFooter>
    </>
  );
}

function Status({ sync, busy, submit, open }: Controls & { sync: WikiGitSync; open: (panel: Panel) => void }) {
  const { t, i18n } = useTranslation();
  const reviewing = sync.conflicts.length > 0;
  const current = sync.lastSyncedAt && !sync.lastError && !sync.pendingCount && !reviewing;
  return (
    <>
      <DialogBody>
        <FormStack>
          <div className="wiki-git__repo ac-faceline">
            <div className="wiki-git__mark">
              <Icon name="gitPull" size={20} />
            </div>
            <div className="wiki-git__identity">
              <strong className="wiki-git__path ac-captop">{sync.repoPath}</strong>
              <div className="wiki-git__meta">
                <span title={t("wiki.gitSync.branch")}>{sync.branch}</span>
                <span title={t("wiki.gitSync.directory")}>
                  <Icon name="drive" size={16} />
                  {sync.directory}
                </span>
              </div>
            </div>
            <div className="ac-captail ac-captop">
              <MoreMenu disabled={busy}>
                <MenuItem icon="clock" onSelect={() => open("interval")}>
                  {t("wiki.gitSync.frequency")}
                </MenuItem>
                <MenuItem
                  icon={sync.enabled ? "pause" : "play"}
                  onSelect={() => submit({ type: "toggle", enabled: !sync.enabled })}
                >
                  {sync.enabled ? t("wiki.gitSync.pause") : t("wiki.gitSync.resume")}
                </MenuItem>
                <MenuSeparator />
                <MenuItem icon="trash" danger onSelect={() => open("disconnect")}>
                  {t("wiki.gitSync.disconnect")}
                </MenuItem>
              </MoreMenu>
            </div>
          </div>
          <div className="wiki-git__activity" aria-live="polite">
            <div className="wiki-git__state">
              <strong className="ac-iconline">
                <Icon
                  name={busy ? "refresh" : !sync.enabled ? "pause" : current ? "check" : "clock"}
                  tone={current && sync.enabled && !busy ? "ok" : "muted"}
                />
                {busy
                  ? t("wiki.gitSync.running")
                  : !sync.enabled
                    ? t("wiki.gitSync.paused")
                    : current
                      ? t("wiki.gitSync.active")
                      : t("wiki.gitSync.interval")}
              </strong>
              {sync.enabled && !busy && (
                <span className="muted">{t("wiki.gitSync.minutes", { count: sync.intervalMinutes })}</span>
              )}
            </div>
            {sync.lastSyncedAt && (
              <div className="wiki-git__meta">
                <span>
                  {t("wiki.gitSync.lastSync", {
                    date: new Date(sync.lastSyncedAt).toLocaleString(i18n.language, {
                      dateStyle: "short",
                      timeStyle: "short",
                    }),
                  })}
                </span>
                {sync.lastCommit && <code title={sync.lastCommit}>{sync.lastCommit.slice(0, 7)}</code>}
              </div>
            )}
          </div>
          {sync.lastError && !busy && <Alert>{wikiGitError(t, sync.lastError)}</Alert>}
          {reviewing && (
            <section className="wiki-git__conflicts" aria-label={t("wiki.gitSync.conflicts")}>
              <strong className="ac-iconline">
                <Icon name="alert" tone="warn" />
                {t("wiki.gitSync.conflicts")}
              </strong>
              {sync.conflicts.map((conflict) => (
                <Button
                  key={conflict.id}
                  variant="bare"
                  className="wiki-git__item"
                  onClick={() => open({ review: conflict.id })}
                  disabled={busy}
                >
                  <span>{conflict.path}</span>
                  <Icon name="chevronRight" tone="muted" size={16} />
                </Button>
              ))}
            </section>
          )}
          {!!sync.pendingCount && (
            <Disclosure summary={t("wiki.gitSync.pending", { count: sync.pendingCount })}>
              <ul className="wiki-git__pending">
                {sync.pending.map((page) => (
                  <li key={page.id}>{[page.folder, page.title].filter(Boolean).join("/")}</li>
                ))}
              </ul>
            </Disclosure>
          )}
        </FormStack>
      </DialogBody>
      <DialogFooter>
        <Button variant="primary" icon="refresh" loading={busy} disabled={busy} onClick={() => submit({ type: "run" })}>
          {t("wiki.gitSync.syncNow")}
        </Button>
      </DialogFooter>
    </>
  );
}

type ReviewControls = Controls & { setUnsaved: (dirty: boolean) => void };
function Review({ orgId, id, ...controls }: ReviewControls & { orgId: string; id: string }) {
  const detail = useWikiGitConflict(orgId, id);
  if (detail.isPending)
    return (
      <DialogBody>
        <LoadingList count={3} avatar={false} />
      </DialogBody>
    );
  if (detail.isError)
    return (
      <DialogBody>
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
      </DialogBody>
    );
  return <Resolve conflict={detail.data} {...controls} />;
}

function Comparison({ conflict }: { conflict: WikiGitConflictDetail }) {
  const { t } = useTranslation();
  const { wikiBody, gitBody, kind } = conflict;
  const lines = useMemo(() => {
    if (kind === "deleted") return null;
    const left = wikiBody.split("\n");
    const right = gitBody.split("\n");
    // Keep the complete text without building an unbounded diff matrix or a DOM node per line of a huge note.
    if (left.length * right.length > 500_000 || left.length + right.length > 3000) return null;
    return diffLines(left, right).map((line, number) => ({ ...line, number }));
  }, [wikiBody, gitBody, kind]);
  const side = (version: "wiki" | "git") => {
    const label = version === "wiki" ? t("wiki.gitSync.wikiVersion") : t("wiki.gitSync.gitVersion");
    const deleted = kind === "deleted" && version === "git";
    return (
      <div className="wiki-git__version">
        <strong>{label}</strong>
        {deleted ? (
          <Alert tone="neutral" iconTone="warn">
            {t("wiki.gitSync.gitDeletedPreview")}
          </Alert>
        ) : (
          <pre className="wiki-git__text">
            {lines
              ? lines
                  .filter((line) => line.kind !== (version === "wiki" ? "add" : "del"))
                  .map((line) => (
                    <span key={line.number} data-changed={line.kind !== "same" || undefined}>
                      {line.text}
                      {"\n"}
                    </span>
                  ))
              : version === "wiki"
                ? wikiBody
                : gitBody}
          </pre>
        )}
      </div>
    );
  };
  return (
    <div className="wiki-git__pair">
      {side("wiki")}
      {side("git")}
    </div>
  );
}

function Resolve({ conflict, busy, submit, back, setUnsaved }: ReviewControls & { conflict: WikiGitConflictDetail }) {
  const { t } = useTranslation();
  const { choice, setChoice, body, setBody, resolution, dirty } = useWikiGitResolution(conflict);
  const [discard, setDiscard] = useState(false);
  const deleted = conflict.kind === "deleted";
  const discarding = deleted && choice === "git";
  const resolve = () => {
    if (!resolution) return;
    submit({ type: "resolve", id: conflict.id, resolution });
  };
  return (
    <>
      <DialogBody>
        <Locked when={busy}>
          <FormStack>
            <div>
              <strong className="wiki-git__path">{conflict.path}</strong>
              <p className="muted wiki-git__hint">{t("wiki.gitSync.conflictDescription")}</p>
            </div>
            <Comparison conflict={conflict} />
            {conflict.baseBody !== null && (
              <Disclosure summary={t("wiki.gitSync.base")}>
                <pre className="wiki-git__text">{conflict.baseBody}</pre>
              </Disclosure>
            )}
            <Field label={t("wiki.gitSync.resolution")}>
              <Select<WikiGitResolution["choice"]>
                key={conflict.revision}
                value={choice}
                onValueChange={setChoice}
                placeholder={t("wiki.gitSync.chooseVersion")}
                options={[
                  { value: "wiki", label: t("wiki.gitSync.keepWiki") },
                  { value: "git", label: deleted ? t("wiki.gitSync.acceptDeletion") : t("wiki.gitSync.keepGit") },
                  ...(!deleted ? [{ value: "merge" as const, label: t("wiki.gitSync.merge") }] : []),
                ]}
              />
            </Field>
            {(choice === "merge" || (!choice && dirty)) && (
              <Field label={t("wiki.gitSync.finalVersion")}>
                <Textarea
                  className="wiki-git__edit"
                  rows={5}
                  value={body}
                  onChange={(event) => {
                    setBody(event.target.value);
                    setUnsaved(event.target.value !== conflict.wikiBody);
                  }}
                />
              </Field>
            )}
          </FormStack>
        </Locked>
      </DialogBody>
      <DialogFooter>
        {discard ? (
          <>
            <span>{t("common.discardChanges")}</span>
            <Button autoFocus onClick={() => setDiscard(false)}>
              {t("common.keepEditing")}
            </Button>
            <Button variant="danger" onClick={back}>
              {t("common.discard")}
            </Button>
          </>
        ) : (
          <>
            <Button onClick={() => (dirty ? setDiscard(true) : back())}>{t("common.cancel")}</Button>
            <Button
              variant={discarding ? "danger" : "primary"}
              disabled={busy || !choice}
              loading={busy}
              onClick={resolve}
            >
              {discarding ? t("wiki.gitSync.acceptDeletion") : t("wiki.gitSync.resolve")}
            </Button>
          </>
        )}
      </DialogFooter>
    </>
  );
}
