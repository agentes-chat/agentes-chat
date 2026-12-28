import type { WikiGitConflictDetail, WikiGitFolder, WikiGitSync } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, waitFor, within } from "storybook/test";
import { ORG_ID } from "../../test/fake-api";
import { storyI18n } from "../app";
import { onPage } from "../plays";
import { filesScreen as screen } from "./page";

const meta = {
  title: "Web/Files/Wiki Git sync",
  parameters: {
    covers: {
      route: "/org/$orgId/wiki",
      files: ["pages/WikiPage.tsx", "components/wiki/WikiGitSync.tsx"],
    },
  },
} satisfies Meta;
export default meta;

const conflict: WikiGitConflictDetail = {
  id: "ab5722b3-d5b3-4a46-89ca-2730dc8ce262",
  path: "processes/onboarding.md",
  pageId: "23901805-0244-451a-b350-28638ceab3db",
  kind: "content",
  at: "2026-12-18T10:15:00.000Z",
  revision: "4".repeat(64),
  baseBody: "# Onboarding\n\nRequest access before your first deployment.",
  wikiBody:
    "# Onboarding\n\nRequest access in the team channel.\n\n## First deployment\n\nFollow the release checklist.",
  gitBody: "# Onboarding\n\nAsk your manager for access.\n\n## First deployment\n\nFollow the release checklist.",
};
const active: WikiGitSync = {
  id: "f1320e55-d166-4d1e-ae01-7e0ea0bf0862",
  connectionId: "conn-gh",
  host: "github",
  repoPath: "acme/handbook",
  branch: "main",
  directory: "docs/wiki",
  enabled: true,
  intervalMinutes: 5,
  lastSyncedAt: "2026-12-18T10:15:00.000Z",
  lastCommit: "c20df235a01f34645",
  lastError: null,
  running: false,
  pendingCount: 0,
  pending: [],
  conflicts: [],
};

/** What acme/handbook has, its default branch first. */
const branches: Record<string, WikiGitFolder[]> = {
  main: [
    { path: ".", notes: 214 },
    { path: "docs", notes: 143 },
    { path: "docs/wiki", notes: 86 },
    { path: "docs/wiki/processes", notes: 31 },
    { path: "examples", notes: 2480 },
    { path: "src", notes: 0 },
  ],
  "docs/wiki-review": [{ path: ".", notes: 12 }],
  "release/2026-12": [{ path: ".", notes: 214 }],
};

type Step =
  | "app"
  | "repositories"
  | "branches"
  | "newBranch"
  | "folders"
  | "newFolder"
  | "emptyRepository"
  | "noRepository"
  | "review"
  | "menu"
  | "disconnect"
  | "merge";

/** The setup's own moments: the repository picked, then what each list says. */
async function setup(step: Step | undefined, t: ReturnType<typeof storyI18n>["t"], dialog: ReturnType<typeof within>) {
  const body = within(document.body);
  const wait = { timeout: 8000 };
  const repository = await dialog.findByRole("combobox", { name: t("wiki.gitSync.repository") }, wait);
  if (step === "app") await dialog.findByRole("button", { name: t("githubApp.connectAccount") }, wait);
  if (!step || step === "app") return;
  await userEvent.click(repository);
  const handbook = await body.findByRole("option", { name: "acme/handbook" }, wait);
  if (step === "repositories") return;
  await userEvent.click(handbook);
  if (step === "noRepository") {
    await dialog.findByText(t("wiki.gitSync.repositoryUnavailable"), undefined, wait);
    return;
  }
  const branch = dialog.getByRole("combobox", { name: t("wiki.gitSync.branch") });
  await waitFor(() => {
    if (!branch.textContent?.includes("main")) throw new Error("the branches are still loading");
  }, wait);
  if (step === "emptyRepository") return;
  const folder = step === "folders" || step === "newFolder";
  await userEvent.click(folder ? dialog.getByRole("combobox", { name: t("wiki.gitSync.directory") }) : branch);
  if (step === "folders") await body.findByRole("option", { name: /docs\/wiki\/processes/ }, wait);
  if (step === "newBranch" || step === "newFolder") {
    const name = folder ? "docs/handbook" : "wiki";
    const search = t(folder ? "wiki.gitSync.searchFolder" : "wiki.gitSync.searchBranch");
    await userEvent.type(await body.findByRole("combobox", { name: search }, wait), name);
    const create = t(folder ? "wiki.gitSync.createFolder" : "wiki.gitSync.createBranch", {
      folder: name,
      branch: name,
    });
    const option = await body.findByRole("option", { name: new RegExp(create) }, wait);
    if (step === "newBranch") await userEvent.click(option);
  }
}

function flow(sync: WikiGitSync | null, step?: Step): StoryObj {
  return screen(`/org/${ORG_ID}/wiki`, {
    state: (state) => {
      state.gitSync = sync;
      state.gitConflict = conflict;
      state.gitBranches = step === "noRepository" ? null : step === "emptyRepository" ? {} : branches;
      const github = state.connections.find((c) => c.connector === "github");
      if (step === "app" && github) github.authType = "github_app";
      state.githubRepos = {
        connected: true,
        truncated: false,
        accounts: [
          {
            host: "github",
            hostLabel: "GitHub",
            prefix: "acme",
            login: "acme",
            type: "Organization",
            repositories: ["handbook", "design-system", "engineering", "product-notes"].map((name) => ({
              name,
              owner: "acme",
              fullName: `acme/${name}`,
              private: true,
              updatedAt: "2026-12-18T10:15:00.000Z",
            })),
          },
        ],
        elsewhere: [],
      };
      return state;
    },
    play: async (context) => {
      const { t } = storyI18n(context);
      const body = within(document.body);
      const wait = { timeout: 8000 };
      // The sync's row at the foot of the list, which a narrow screen keeps in a drawer.
      await body.findByRole("heading", { name: t("wiki.homeTitle", { org: "Acme" }) }, wait);
      if (window.matchMedia("(max-width: 900px)").matches)
        await userEvent.click(body.getByRole("button", { name: t("wiki.tree") }));
      await userEvent.click(await onPage(".wiki-tree__foot button"));
      const dialog = within(
        await body.findByRole("dialog", { name: t(sync ? "wiki.gitSync.open" : "wiki.gitSync.title") }, wait),
      );
      if (!sync) {
        await setup(step, t, dialog);
        return;
      }
      await dialog.findByRole("button", { name: t("wiki.gitSync.syncNow") }, wait);
      if (step === "menu" || step === "disconnect") {
        await userEvent.click(await dialog.findByRole("button", { name: t("common.more") }, wait));
        const disconnect = await body.findByRole("menuitem", { name: t("wiki.gitSync.disconnect") }, wait);
        if (step === "disconnect") {
          await userEvent.click(disconnect);
          await body.findByRole("button", { name: t("wiki.gitSync.disconnect") }, wait);
        }
      }
      if (step === "review" || step === "merge") {
        await userEvent.click(await dialog.findByRole("button", { name: conflict.path }, wait));
        const resolution = await body.findByRole("combobox", { name: t("wiki.gitSync.resolution") }, wait);
        if (step === "merge") {
          await userEvent.click(resolution);
          await userEvent.click(await body.findByRole("option", { name: t("wiki.gitSync.merge") }, wait));
          await body.findByRole("textbox", { name: t("wiki.gitSync.finalVersion") }, wait);
        }
      }
    },
  });
}
export const Setup = flow(null);
export const Repositories = flow(null, "repositories");
/** The branches the repository has, its default one first. */
export const Branches = flow(null, "branches");
/** A name the repository doesn't have: the form says where the branch starts. */
export const NewBranch: StoryObj = { ...flow(null, "newBranch"), tags: ["narrow", "long-text"] };
/** The folders of the branch, each with the files that would come in. One over the limit can't be picked. */
export const Folders = flow(null, "folders");
export const NewFolder = flow(null, "newFolder");
export const EmptyRepository = flow(null, "emptyRepository");
export const RepositoryUnavailable = flow(null, "noRepository");
/** GitHub through the app alone: why others are missing, and the way to an account that has them. */
export const ThroughTheApp = flow(null, "app");
export const ActiveSync = flow(active);
export const Actions = flow(active, "menu");
export const Paused = flow({ ...active, enabled: false });
export const Pending = flow({
  ...active,
  pendingCount: 2,
  pending: [
    { id: "one", folder: "Processes", title: "Deploy" },
    { id: "two", folder: "", title: "Overview" },
  ],
});
export const FailedPush: StoryObj = {
  ...flow({ ...active, lastError: "wiki.git_push_failed" }),
  tags: ["narrow", "long-text"],
};
export const NeedsReview = flow({ ...active, conflicts: [conflict] });
export const ConflictReview = flow({ ...active, conflicts: [conflict] }, "review");
export const ManualMerge = flow({ ...active, conflicts: [conflict] }, "merge");
export const Disconnect = flow(active, "disconnect");
