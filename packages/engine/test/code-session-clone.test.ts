import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { GitSyncRepo, MachineRequest } from "@agenteschat/adapters";
import {
  type ConnectorDeps,
  connectorGrantValidator,
  createApiKeyConnection,
  prepareCodeSession,
  setAgentScopes,
} from "../src";
import { agentOn, BASE_SHA, codeSession, fakeHub, pairedComputer, sessionNow } from "./code-session-helpers";
import { type Fixture, SECRET, setup } from "./fixtures";

/**
 * A code session's checkout (ADR 0215 §3, ADR 0116): the repository is cloned on the computer before the worktree, and
 * what the computer says about that clone decides whether the worktree is asked for at all.
 */

setDefaultTimeout(30_000);

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

type Sync = Extract<MachineRequest, { op: "git.sync" }>;
type Worktree = Extract<MachineRequest, { op: "mission.worktree" }>;

const PUBLIC_URL = "https://agentes.test";
/** What the runner answers to `mission.worktree`: the worktree made, as the close tests have it. */
const ensured = (req: Worktree) => ({
  path: req.path,
  branch: req.branch,
  baseBranch: "main",
  baseSha: BASE_SHA,
  created: true,
  dirty: false,
  setupCommand: null,
  copied: [],
});

/**
 * A GitHub connection the agent may read through, the agent on a computer, and a session of `acme/app` waiting for its
 * worktree. `answer` is how the computer replies to `git.sync`.
 */
async function world(answer: (req: Sync) => GitSyncRepo) {
  f = await setup();
  const machineId = await pairedComputer(f);
  await agentOn(f, machineId);
  const connectors: ConnectorDeps = { db: f.db, keyWrappers: [f.keyWrapper], publicUrl: PUBLIC_URL };
  const connection = await createApiKeyConnection(connectors, f.owner.id, f.org.id, {
    connector: "github",
    apiKey: "ghp_secret_123456",
  });
  await setAgentScopes(
    f.db,
    f.owner.id,
    f.org.id,
    f.agent.id,
    [{ connectionId: connection.id, scope: "github:git.read" }],
    connectorGrantValidator,
  );
  const { hub, calls } = fakeHub(f, {
    answer: (req) => {
      if (req.op === "git.sync") return { repos: [answer(req)] };
      if (req.op === "mission.worktree") return ensured(req);
      return {};
    },
  });
  const session = await codeSession(f, { machineId, worktreeState: "preparing" });
  const syncs = () => calls.map((c) => c.req).filter((r): r is Sync => r.op === "git.sync");
  const worktrees = () => calls.map((c) => c.req).filter((r): r is Worktree => r.op === "mission.worktree");
  const deps = { db: f.db, pubsub: f.pubsub, hub, git: { publicUrl: PUBLIC_URL, secret: SECRET } };
  return { session, deps, syncs, worktrees };
}

const DIR = "repos/acme/app";

describe("a clone that didn't leave a checkout", () => {
  test("fails the session with the computer's own words and asks for no worktree", async () => {
    const reason = "fatal: unable to access 'https://agentes.test/api/git/x/acme/app.git/': Could not resolve host";
    const w = await world(() => ({ repo: "acme/app", dir: DIR, status: "failed", message: reason }));

    await prepareCodeSession(w.deps, w.session.id);

    const after = await sessionNow(f, w.session.id);
    expect(after.worktreeState).toBe("failed");
    expect(after.worktreeError).toBe(`acme/app couldn't be cloned on the computer: ${reason}`);
    expect(w.syncs()).toHaveLength(1);
    expect(w.worktrees()).toHaveLength(0);
  });

  test("a repository that isn't on the computer fails it the same way", async () => {
    const w = await world(() => ({ repo: "acme/app", dir: DIR, status: "missing" }));

    await prepareCodeSession(w.deps, w.session.id);

    const after = await sessionNow(f, w.session.id);
    expect(after.worktreeState).toBe("failed");
    expect(after.worktreeError).toBe("acme/app isn't on the computer: it wasn't cloned.");
    expect(w.worktrees()).toHaveLength(0);
  });

  test("a checkout that is there carries on, even when its update failed", async () => {
    const w = await world(() => ({
      repo: "acme/app",
      dir: DIR,
      status: "failed",
      branch: "main",
      head: "abc1234",
      message: "fatal: unable to access: offline",
    }));

    await prepareCodeSession(w.deps, w.session.id);

    expect((await sessionNow(f, w.session.id)).worktreeState).toBe("ready");
    expect(w.worktrees()).toHaveLength(1);
  });
});
