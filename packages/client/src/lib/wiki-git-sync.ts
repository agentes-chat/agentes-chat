import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useApi } from "../api/context";
import { keys } from "../api/keys";
import { useConnections, useGitHubRepos, useSettled } from "../api/queries";
import type {
  Connection,
  GitHubRepositories,
  WikiGitBranches,
  WikiGitConflictDetail,
  WikiGitFolder,
  WikiGitResolution,
  WikiGitSync,
  WikiGitSyncInput,
} from "../api/types";
import { errorCode } from "./errors";
import { numberFormat } from "./format";

const hosts = ["github", "gitlab", "bitbucket", "git"];
export const syncIntervals = [1, 5, 15, 30, 60];

export function teamGitAccounts(connections: Connection[]) {
  return connections.filter(
    (account) =>
      hosts.includes(account.connector) &&
      !account.ownerUserId &&
      !account.revokedAt &&
      account.status !== "needs_reconnect",
  );
}

export function gitAccountName(account: Connection) {
  return account.accountLabel && account.label !== account.accountLabel
    ? `${account.label} · ${account.accountLabel}`
    : account.label;
}

/** Only list repositories from the selected host. Its API may return host-prefixed paths. */
export function syncRepositories(host: string | undefined, listing?: GitHubRepositories) {
  if (!host || host === "git" || !listing) return [];
  const paths = new Set<string>();
  for (const account of [...listing.accounts, ...(listing.elsewhere ?? [])]) {
    if ((account.host ?? "github") !== host) continue;
    for (const { fullName } of account.repositories) {
      paths.add(fullName.startsWith(`${host}:`) ? fullName.slice(host.length + 1) : fullName);
    }
  }
  return [...paths].sort((a, b) => a.localeCompare(b));
}

/** The most Markdown files one folder may hold to be synced, as the server counts them. */
const MAX_SYNC_FILES = 2_000;
export const REPOSITORY_ROOT = ".";
const DEFAULT_BRANCH = "main";
const DEFAULT_FOLDER = "wiki";

/** The branch the repository opens on, then the others by name. */
export function syncBranches({ defaultBranch, branches }: WikiGitBranches) {
  const others = branches.filter((name) => name !== defaultBranch).sort((a, b) => a.localeCompare(b));
  return defaultBranch ? [defaultBranch, ...others] : others;
}

const among = (name: string, known: readonly string[]) =>
  known.some((other) => other.toLowerCase() === name.toLowerCase());

/** What Git refuses in a branch's name, as the server does. */
const NOT_A_BRANCH = /[\s~^:?*[\\\p{Cc}]|\.\.|@\{|\/\/|^[/.-]|\/\.|[/.]$|\.lock(\/|$)|^refs\/|^(HEAD|@)$/u;

/** The branch that typing this name would make. None when Git wouldn't take it or one reads the same. */
export function branchToCreate(typed: string, known: readonly string[]) {
  const name = typed.trim();
  return name && name.length <= 200 && !NOT_A_BRANCH.test(name) && !among(name, known) ? name : undefined;
}

/** The folder that typing this path would make, its outer slashes aside. Hidden ones never sync. */
export function folderToCreate(typed: string, known: readonly string[]) {
  const path = typed.trim().replace(/^\/+|\/+$/g, "");
  const valid =
    path.length <= 500 && !/[\\\p{Cc}]/u.test(path) && path.split("/").every((part) => part && !part.startsWith("."));
  return valid && !among(path, known) ? path : undefined;
}

/** What a folder in the list would bring in, and whether it is more than a sync takes. */
export function syncFolderNote(t: TFunction, locale: string, { notes, new: isNew }: WikiGitFolder & { new?: boolean }) {
  const tooMany = notes > MAX_SYNC_FILES;
  const note = isNew
    ? t("wiki.gitSync.folderNew")
    : tooMany
      ? t("wiki.gitSync.folderTooMany", { files: numberFormat(locale).format(notes) })
      : notes
        ? t("wiki.gitSync.folderFiles", { count: notes })
        : t("wiki.gitSync.folderNoFiles");
  return { note, tooMany };
}

/**
 * Where the wiki goes, read from the repository itself: its branches as soon as one is chosen, then the folders of
 * the branch. A branch or a folder that isn't there yet can still be named, and is known to be new.
 */
function useSyncTarget(orgId: string, repository: { connectionId: string; repoPath: string }, enabled: boolean) {
  const { wiki } = useApi();
  const { connectionId, repoPath } = repository;
  const [branch, setBranch] = useState<string>();
  const [directory, setDirectory] = useState<string>();
  const branches = useQuery({
    queryKey: keys.wikiGitBranches(orgId, connectionId, repoPath),
    queryFn: () => wiki.gitBranches(orgId, repository),
    enabled,
    retry: false,
    staleTime: 60_000,
  });
  const known = branches.data ? syncBranches(branches.data) : [];
  const chosen = branch ?? branches.data?.defaultBranch ?? DEFAULT_BRANCH;
  const newBranch = known.length > 0 && !known.includes(chosen);
  // A new branch starts as a copy of the default one, so its folders are that one's.
  const read = newBranch ? (branches.data?.defaultBranch ?? "") : chosen;
  const folders = useQuery({
    queryKey: keys.wikiGitFolders(orgId, connectionId, repoPath, read),
    queryFn: () => wiki.gitFolders(orgId, repository, read),
    enabled: enabled && known.length > 0,
    retry: false,
    staleTime: 60_000,
  });
  const folder = directory ?? DEFAULT_FOLDER;
  return {
    branches,
    /** The branches there are, the default one first. */
    known,
    emptyRepository: !!branches.data && !known.length,
    branch: chosen,
    setBranch,
    newBranch,
    folders,
    folder,
    setFolder: setDirectory,
    newFolder: !!folders.data && !folders.data.some(({ path }) => path === folder),
    reset: () => {
      setBranch(undefined);
      setDirectory(undefined);
    },
  };
}
export type SyncTarget = ReturnType<typeof useSyncTarget>;

/** The folders to pick from: the root first, and the chosen one even before it exists. */
export function syncFolders(folders: WikiGitFolder[] | undefined, chosen: string): (WikiGitFolder & { new?: true })[] {
  const listed = folders?.length ? folders : [{ path: REPOSITORY_ROOT, notes: 0 }];
  return listed.some(({ path }) => path === chosen) ? listed : [...listed, { path: chosen, notes: 0, new: true }];
}

export function useWikiGitSetup(orgId: string) {
  const connections = useConnections(orgId);
  const accounts = teamGitAccounts(connections.data ?? []);
  const [selected, setSelected] = useState("");
  const [repoPath, setRepoPath] = useState("");
  const [interval, setInterval] = useState(5);
  const connectionId = selected || (accounts.length === 1 ? accounts[0]?.id : "") || "";
  const account = accounts.find((item) => item.id === connectionId);
  const listing = useGitHubRepos(orgId, !!account && account.connector !== "git");
  const repositories = syncRepositories(account?.connector, listing.data);
  // One picked from the list is asked for at once, a typed one when the typing stops.
  const path = repoPath.trim();
  const still = useSettled(path, 600) === path || repositories.includes(path);
  const whole = !!account && !!path && (account.connector === "git" || path.includes("/"));
  const target = useSyncTarget(orgId, { connectionId, repoPath: path }, whole && still);
  const input: WikiGitSyncInput = {
    connectionId,
    repoPath: path,
    branch: target.branch,
    createBranch: target.newBranch || undefined,
    directory: target.folder,
    intervalMinutes: interval || 5,
    enabled: interval > 0,
  };
  const ready = whole && still && target.branches.isSuccess && !!target.branch.trim() && !!target.folder.trim();
  return {
    accounts,
    connections,
    account,
    repositories,
    listing,
    input,
    ready,
    target,
    repoPath,
    setRepoPath: (value: string) => {
      setRepoPath(value);
      target.reset();
    },
    interval,
    setInterval,
    selectAccount: (id: string) => {
      setSelected(id);
      setRepoPath("");
      target.reset();
    },
  };
}

export type WikiGitAction =
  | { type: "connect"; input: WikiGitSyncInput }
  | { type: "run" }
  | { type: "interval"; sync: WikiGitSync; minutes: number }
  | { type: "toggle"; enabled: boolean }
  | { type: "resolve"; id: string; resolution: WikiGitResolution }
  | { type: "disconnect" };

export function useWikiGitStatus(orgId: string, enabled = true) {
  const { wiki } = useApi();
  return useQuery({
    queryKey: keys.wikiGitSync(orgId),
    queryFn: () => wiki.gitSync(orgId),
    enabled,
    retry: false,
    refetchInterval: (query) => (query.state.data?.running ? 2_000 : query.state.data ? 30_000 : false),
  });
}
export function useWikiGitSync(orgId: string, enabled = true) {
  const { wiki } = useApi();
  const cache = useQueryClient();
  const queryKey = keys.wikiGitSync(orgId);
  const config = useWikiGitStatus(orgId, enabled);
  const action = useMutation({
    mutationFn: async (command: WikiGitAction) => {
      switch (command.type) {
        case "connect":
          cache.setQueryData(queryKey, await wiki.configureGitSync(orgId, command.input));
          return wiki.runGitSync(orgId);
        case "run":
          return wiki.runGitSync(orgId);
        case "interval": {
          const { connectionId, repoPath, branch, directory } = command.sync;
          cache.setQueryData(
            queryKey,
            await wiki.configureGitSync(orgId, {
              connectionId,
              repoPath,
              branch,
              directory,
              intervalMinutes: command.minutes,
            }),
          );
          return;
        }
        case "toggle":
          cache.setQueryData(queryKey, await wiki.setGitSyncEnabled(orgId, command.enabled));
          return;
        case "disconnect":
          await wiki.removeGitSync(orgId);
          cache.setQueryData(queryKey, null);
          cache.removeQueries({ queryKey: ["org", orgId, "wiki-git-conflict"] });
          return;
        case "resolve":
          cache.setQueryData(queryKey, await wiki.resolveGitConflict(orgId, command.id, command.resolution));
          if (command.resolution.choice !== "git") return wiki.runGitSync(orgId);
          return;
      }
    },
    onError: async (error, command) => {
      if (command.type === "resolve" && errorCode(error) === "wiki.git_conflict_changed") {
        await cache.invalidateQueries({ queryKey: keys.wikiGitConflict(orgId, command.id) });
      }
      // It was there when the list was read.
      if (command.type === "connect" && errorCode(error) === "wiki.git_branch_missing") {
        const { connectionId, repoPath } = command.input;
        await cache.invalidateQueries({ queryKey: keys.wikiGitBranches(orgId, connectionId, repoPath) });
      }
    },
    onSettled: async (_result, _error, command) => {
      // A rejected push may still have brought in other pages. Refresh both the status and the wiki in that case.
      const changed = ["connect", "run", "resolve"].includes(command.type);
      await cache.invalidateQueries({ queryKey: changed ? keys.wiki(orgId) : queryKey });
    },
  });
  return { config, action, busy: action.isPending || !!config.data?.running };
}

export function useWikiGitConflict(orgId: string, id: string) {
  const { wiki } = useApi();
  return useQuery({
    queryKey: keys.wikiGitConflict(orgId, id),
    queryFn: () => wiki.gitConflict(orgId, id),
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

/** A choice only applies to the revision the reviewer saw. Preserve their draft after a stale response, but
 * never turn "keep repository version" into approval to trash a page when a newer snapshot is a deletion. */
export function useWikiGitResolution(conflict: WikiGitConflictDetail) {
  const [selected, setSelected] = useState<Pick<WikiGitResolution, "choice" | "revision">>();
  const [draft, setDraft] = useState<string>();
  const { revision, wikiBody } = conflict;
  const choice = selected?.revision === revision ? selected.choice : undefined;
  const body = draft ?? wikiBody;
  const resolution: WikiGitResolution | undefined = !choice
    ? undefined
    : choice === "merge"
      ? { choice, revision, body }
      : { choice, revision };
  return {
    body,
    choice,
    resolution,
    dirty: body !== wikiBody,
    setChoice: (choice: WikiGitResolution["choice"]) => setSelected({ choice, revision }),
    setBody: (text: string) => setDraft(text === wikiBody ? undefined : text),
  };
}
