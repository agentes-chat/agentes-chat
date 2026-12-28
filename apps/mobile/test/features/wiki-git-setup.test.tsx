import { expect, test } from "bun:test";
import { asked, press, pressable, seedState, show, type, words } from "../render";

const { WikiGitSyncScreen } = await import("../../src/features/wiki/WikiGitSyncScreen");

async function setup() {
  const repositories = [{ name: "handbook", owner: "acme", fullName: "acme/handbook", private: true, updatedAt: null }];
  const state = seedState({
    githubRepos: {
      connected: true,
      truncated: false,
      accounts: [{ login: "acme", host: "github", type: "Organization", repositories }],
    },
    gitBranches: {
      trunk: [
        { path: ".", notes: 4 },
        { path: "docs", notes: 3 },
      ],
      next: [{ path: ".", notes: 1 }],
    },
  });
  await show(<WikiGitSyncScreen />, { state });
  await press(/^Repository/);
  await press("acme/handbook");
  return state;
}
const sent = (state: ReturnType<typeof seedState>) => asked(state, "wiki.configureGitSync")[0]?.[1];

test("the branch and the folder start from what the repository has and are picked from it", async () => {
  const state = await setup();
  expect(words()).toContain("trunk");
  await press(/^Folder/);
  expect(words()).toContain("3 Markdown files");
  await press(/^docs/);
  await press(/^Branch/);
  await press("next");
  await press("Connect and sync");
  expect(sent(state)).toMatchObject({ branch: "next", directory: "docs" });
  expect(sent(state)).not.toHaveProperty("createBranch");
});

test("a new branch is named by hand, waits for its name, and says where it starts", async () => {
  const state = await setup();
  await press(/^Branch/);
  await press("New branch");
  expect(pressable("Connect and sync")).toBeNull();
  await type("New branch", "wiki");
  expect(words()).toContain("acme/handbook has no branch wiki yet. It starts from trunk when you connect.");
  await press("Connect and sync");
  expect(sent(state)).toMatchObject({ branch: "wiki", createBranch: true });
});
