import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { createRoutine, fireGitHubAppRoutines, githubRoutineEventOf, signedBody } from "../src";
import { type Fixture, setup } from "./fixtures";
import { routineDeps } from "./routine-fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const SLUG = "agentes-chat";
const base = {
  installation: { id: 7 },
  repository: { full_name: "acme/app" },
  sender: { id: 5, login: "ana", type: "User" },
};
const pull = {
  number: 12,
  title: "Fix login",
  html_url: "https://github.com/acme/app/pull/12",
  user: { login: "ana" },
};
const issue = {
  number: 3,
  title: "Crash",
  html_url: "https://github.com/acme/app/issues/3",
  body: "It crashes",
  labels: [{ name: "bug" }],
};

describe("a GitHub App delivery as a routine's event", () => {
  const of = (event: string, payload: Record<string, unknown>) =>
    githubRoutineEventOf(event, { ...base, ...payload }, SLUG);

  test("a review submitted; what upstream's pull request routines cover starts nothing here", () => {
    expect(
      of("pull_request_review", {
        action: "submitted",
        pull_request: pull,
        review: { state: "APPROVED", body: "ship it", html_url: "https://github.com/acme/app/pull/12#r1" },
      }),
    ).toMatchObject({
      installationId: 7,
      event: "github.pr_review_submitted",
      summary: "ana reviewed PR #12 in acme/app (approved)",
      data: { repo: "acme/app", number: 12, url: pull.html_url, state: "approved", body: "ship it", by: "ana" },
    });
    // Merged, closed and commented on are `github.pr_closed` and `github.pr_comment` (github-routines.ts).
    expect(of("pull_request", { action: "closed", pull_request: { ...pull, merged: true } })).toBeNull();
    expect(of("pull_request", { action: "opened", pull_request: pull })).toBeNull();
    expect(
      of("pull_request_review_comment", { action: "created", pull_request: pull, comment: { body: "why?" } }),
    ).toBeNull();
    expect(
      of("issue_comment", { action: "created", issue: { ...issue, pull_request: {} }, comment: { body: "lgtm" } }),
    ).toBeNull();
  });

  test("an issue opened, and a comment on an issue", () => {
    expect(of("issues", { action: "opened", issue })).toMatchObject({
      event: "github.issue_opened",
      summary: "Issue #3 opened in acme/app: Crash",
      data: { number: 3, labels: ["bug"], body: "It crashes" },
    });
    expect(of("issues", { action: "closed", issue })).toBeNull();
    expect(of("issue_comment", { action: "created", issue, comment: { body: "me too" } })).toMatchObject({
      event: "github.issue_comment",
      summary: "ana commented on issue #3 in acme/app",
      data: { number: 3, body: "me too" },
    });
  });

  test("a failed check, a push to a branch and a published release", () => {
    const run = {
      name: "test",
      head_sha: "1a2b3c4d5e",
      html_url: "https://github.com/acme/app/runs/1",
      check_suite: { head_branch: "main" },
    };
    expect(of("check_run", { action: "completed", check_run: { ...run, conclusion: "failure" } })).toMatchObject({
      event: "github.ci_failed",
      data: { check: "test", branch: "main", sha: "1a2b3c4d5e" },
    });
    expect(of("check_run", { action: "completed", check_run: { ...run, conclusion: "timed_out" } })?.event).toBe(
      "github.ci_failed",
    );
    expect(of("check_run", { action: "completed", check_run: { ...run, conclusion: "success" } })).toBeNull();
    expect(
      of("check_run", { action: "completed", check_run: { ...run, conclusion: "failure", app: { slug: SLUG } } }),
    ).toBeNull();

    expect(
      of("push", {
        ref: "refs/heads/main",
        after: "abc",
        commits: [{}, {}],
        head_commit: { message: "Fix it" },
        compare: "https://x",
      }),
    ).toMatchObject({
      event: "github.push",
      summary: "ana pushed 2 commits to main in acme/app",
      data: { branch: "main", commits: 2 },
    });
    expect(of("push", { ref: "refs/tags/v1", commits: [{}] })).toBeNull();
    expect(of("push", { ref: "refs/heads/gone", deleted: true, commits: [] })).toBeNull();

    expect(
      of("release", {
        action: "published",
        release: { tag_name: "v1.2.0", name: "Spring", html_url: "https://x/r", body: "Notes" },
      }),
    ).toMatchObject({ event: "github.release_published", data: { tag: "v1.2.0", name: "Spring", body: "Notes" } });
    expect(of("release", { action: "created", release: { tag_name: "v1.2.0" } })).toBeNull();
  });

  test("what the app or an agent did starts nothing, and an event of no installation is dropped", () => {
    const bot = { id: 9, login: `${SLUG}[bot]`, type: "Bot" };
    expect(of("issue_comment", { action: "created", issue, comment: { body: "hi" }, sender: bot })).toBeNull();
    expect(of("issue_comment", { action: "created", issue, comment: { body: signedBody("hi", "Dev") } })).toBeNull();
    expect(of("push", { ref: "refs/heads/main", commits: [{}], sender: bot })).toBeNull();
    expect(
      githubRoutineEventOf(
        "issues",
        { action: "opened", issue, repository: base.repository, sender: base.sender },
        SLUG,
      ),
    ).toBeNull();
    expect(githubRoutineEventOf("star", { ...base, action: "created" }, SLUG)).toBeNull();
  });
});

describe("a delivery starts its routines once", () => {
  async function routineOn(event: "github.pr_review_submitted" | "github.issue_opened" | "github.ci_failed") {
    return createRoutine(routineDeps(f), f.owner.id, f.org.id, {
      agentId: f.agent.id,
      prompt: "Handle it.",
      target: { type: "channel", channelId: f.general.id },
      trigger: { type: "event", event },
    });
  }
  const runsOf = (routineId: string) =>
    f.db.select().from(schema.routineRuns).where(eq(schema.routineRuns.routineId, routineId));

  test("each trigger fires its own routine, and a redelivery fires nothing", async () => {
    f = await setup();
    await f.db.insert(schema.githubAppInstallations).values({
      orgId: f.org.id,
      installationId: 7,
      accountLogin: "acme",
      accountType: "Organization",
      createdByUserId: f.owner.id,
    });
    const reviewed = await routineOn("github.pr_review_submitted");
    const opened = await routineOn("github.issue_opened");
    const failed = await routineOn("github.ci_failed");
    const deliver = (event: string, delivery: string | null, payload: Record<string, unknown>) =>
      fireGitHubAppRoutines(f.db, { event, delivery, payload: { ...base, ...payload }, slug: SLUG });
    const review = { action: "submitted", pull_request: pull, review: { state: "APPROVED", body: "ship it" } };

    expect(await deliver("pull_request_review", "d-1", review)).toBe(1);
    expect(await deliver("pull_request_review", "d-1", review)).toBe(0);
    expect(await runsOf(reviewed.id)).toHaveLength(1);
    expect((await runsOf(reviewed.id))[0]?.dedupeKey).toBe("github:d-1");
    expect(await runsOf(opened.id)).toHaveLength(0);

    expect(await deliver("issues", "d-2", { action: "opened", issue })).toBe(1);
    expect(await deliver("issues", "d-2", { action: "opened", issue })).toBe(0);
    expect(await runsOf(opened.id)).toHaveLength(1);

    const check = { action: "completed", check_run: { name: "test", head_sha: "1a2b3c4d5e", conclusion: "failure" } };
    expect(await deliver("check_run", "d-3", check)).toBe(1);
    expect(await deliver("check_run", "d-3", check)).toBe(0);
    expect(await runsOf(failed.id)).toHaveLength(1);

    // An installation no workspace has bound, and an event nobody listens to, start nothing.
    expect(
      await fireGitHubAppRoutines(f.db, {
        event: "pull_request_review",
        delivery: "d-4",
        payload: { ...base, ...review, installation: { id: 99 } },
        slug: SLUG,
      }),
    ).toBe(0);
    expect(await deliver("release", "d-5", { action: "published", release: { tag_name: "v1" } })).toBe(0);
  });
});
