import type { WikiGitSync } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { ORG_ID } from "../../test/fake-api";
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

const wiki = `/org/${ORG_ID}/wiki`;
const page = () => within(document.body);
const SYNC: WikiGitSync = {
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
  conflicts: [
    {
      id: "ab5722b3-d5b3-4a46-89ca-2730dc8ce262",
      path: "processes/onboarding.md",
      pageId: "23901805-0244-451a-b350-28638ceab3db",
      kind: "content",
      at: "2026-12-18T10:15:00.000Z",
      wikiBody: "# Onboarding\n\nRequest access in the team channel before your first deployment.",
      gitBody: "# Onboarding\n\nAsk your manager for access before the first deployment.",
    },
  ],
};

const syncStory = (sync: WikiGitSync): StoryObj =>
  screen(wiki, {
    state: (state) => {
      state.gitSync = sync;
      state.githubRepos = {
        connected: true,
        accounts: [
          {
            host: "github",
            hostLabel: "GitHub",
            prefix: "acme",
            login: "acme",
            type: "Organization",
            repositories: [
              {
                fullName: "acme/handbook",
                owner: "acme",
                name: "handbook",
                private: true,
                updatedAt: "2026-12-18T10:15:00.000Z",
              },
            ],
          },
        ],
        elsewhere: [],
        truncated: false,
      };
      return state;
    },
    play: async () => {
      const body = page();
      const more = await body.findByRole("button", { name: "More actions: Wiki" }, { timeout: 5000 });
      await userEvent.click(more);
      await userEvent.click(await body.findByRole("menuitem", { name: "Git sync" }, { timeout: 5000 }));
      await body.findByRole("dialog", { name: "Sync wiki with Git" }, { timeout: 5000 });
      await userEvent.click(await body.findByRole("combobox", { name: "Repository" }, { timeout: 5000 }));
      await userEvent.click(await body.findByRole("option", { name: "acme/handbook" }, { timeout: 5000 }));
      await userEvent.click(await body.findByRole("button", { name: "More options" }, { timeout: 5000 }));
      await body.findByRole("menuitem", { name: "Sync now" }, { timeout: 5000 });
      await userEvent.keyboard("{Escape}");
      if (sync.conflicts.length > 0) {
        await body.findByRole("button", { name: "Keep wiki version" }, { timeout: 5000 });
      }
    },
  });

/** The connected repository and its automatic cadence. */
export const ActiveSync: StoryObj = syncStory({ ...SYNC, conflicts: [] });

/** The two content versions a member can compare before resolving a conflict. */
export const ConflictReview: StoryObj = syncStory(SYNC);
