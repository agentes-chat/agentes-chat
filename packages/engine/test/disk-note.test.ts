import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, schema } from "@agenteschat/db";
import { systemText } from "@agenteschat/providers";
import {
  buildRunContext,
  ensureRightHand,
  insertMessage,
  openPersonAgentDm,
  RIGHT_HAND,
  runPermissionPrompt,
  SPARE_COPIES,
  thisTurnText,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/** What agents read of a full disk (ADR 0115, addendum of 2026-12-29), and the check that names the copies to delete. */

let f: Fixture;
let machineId: string;
const ACCESS = {
  folders: [],
  tools: { claude: true, codex: true, commands: true, browser: true, desktop: true, terminal: true },
};
type Load = NonNullable<typeof schema.machines.$inferSelect.load>;

const machine = (set: Partial<typeof schema.machines.$inferInsert>) =>
  f.db.update(schema.machines).set(set).where(eq(schema.machines.id, machineId));

const disk = (over: Partial<Load> = {}) =>
  machine({
    load: {
      loadAvg: 0,
      loadPeak: 0,
      memoryAvg: 0,
      memoryPeak: 0,
      hours: 1,
      diskUse: 0.92,
      diskFreeGb: 30,
      diskGb: 400,
      at: new Date().toISOString(),
      ...over,
    },
  });

const agentRow = async (id: string) => {
  const [row] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, id));
  if (!row) throw new Error("no agent");
  return row;
};

/** What a turn of `agentId` reads, on `userId`'s message in their DM with it or in `channelId`. */
async function reads(
  agentId: string,
  userId: string,
  more: { channelId?: string; background?: boolean; routine?: boolean } = {},
) {
  const channelId = more.channelId ?? (await openPersonAgentDm(f.db, f.org.id, userId, agentId)).id;
  const trigger = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId,
    author: { type: "person", userId },
    body: "Run the tests again, please",
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId,
      channelId,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
      stretchId: trigger.id,
      background: more.background ?? false,
    })
    .returning();
  if (!run) throw new Error("no run");
  const { system } = await buildRunContext(f.db, run, await agentRow(agentId), {
    maxMessages: 10,
    toolsAvailable: true,
    routine: more.routine,
  });
  const all = systemText(system);
  return {
    all,
    /** The blocks outside "# This turn": the cached text. */
    settled: systemText(system.filter((b) => !(b as { turn?: boolean }).turn)),
    block: /#+ Disk of [\s\S]*?(?=\n\n#|$)/.exec(thisTurnText(system, new Date(), { found: true }))?.[0] ?? "",
  };
}

const SUGGESTS = "This once, you may raise it.";
const QUIET = "Don't bring the disk up";
const HABIT = "when a task is over delete the copies, builds and downloads you made only to do it";

describe("what agents read of their computer's disk", () => {
  let small: string;
  beforeEach(async () => {
    f = await setup({ machines: true });
    ({ machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { name: "Build box" }));
    await machine({ kind: "host", executors: { mode: "system" }, access: ACCESS as never });
    const [added] = await f.db
      .insert(schema.agents)
      .values({ ...(await agentRow(f.agent.id)), id: undefined, name: "Small", handle: "small" })
      .returning();
    small = added?.id as string;
    await f.db.update(schema.agents).set({ machineId }).where(eq(schema.agents.orgId, f.org.id));
    await disk({ diskAgents: { [f.agent.id]: 120, [small]: 19 } });
  });
  afterEach(() => f.close());

  test("under the line nothing is added, and the cached text is the same on both sides of it", async () => {
    await disk({ diskUse: 0.84, diskAgents: { [f.agent.id]: 120 } });
    const under = await reads(f.agent.id, f.owner.id);
    expect(under.block).toBe("");
    expect(under.settled).toContain(HABIT);
    await disk({ diskAgents: { [f.agent.id]: 120 } });
    const past = await reads(f.agent.id, f.owner.id);
    expect(past.block).toContain("It is 92% full, 30 GB free. Your home there held 120 GB");
    expect(past.settled).toBe(under.settled);
  });

  test("who holds 5% or more hears it and tidies its own; one suggestion for the whole computer", async () => {
    expect((await reads(small, f.owner.id)).block).toBe("");
    const first = await reads(f.agent.id, f.owner.id);
    expect(first.block).toContain(SPARE_COPIES);
    expect(first.block).toContain("Never open a volume or a database");
    expect(first.block).toContain(SUGGESTS);
    expect(first.block).not.toContain(QUIET);
    const again = await reads(f.agent.id, f.owner.id);
    expect(again.block).toContain(SPARE_COPIES);
    expect(again.block).toContain(QUIET);
    expect(again.block).not.toContain(SUGGESTS);
  });

  test("of two runs at once, one takes the suggestion", async () => {
    const both = await Promise.all([reads(f.agent.id, f.owner.id), reads(f.agent.id, f.owner.id)]);
    expect(both.filter((r) => r.block.includes(SUGGESTS))).toHaveLength(1);
  });

  test("it suggests only in the DM of someone who may decide, who just wrote there, and only the largest", async () => {
    const quiet = async (r: ReturnType<typeof reads>) => {
      const { block } = await r;
      expect(block).toContain(QUIET);
      expect(block).not.toContain(SUGGESTS);
    };
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    await f.db.update(schema.agents).set({ ownerUserId: f.owner.id }).where(eq(schema.agents.id, f.agent.id));
    await quiet(reads(f.agent.id, bia.id));
    await quiet(reads(f.agent.id, f.owner.id, { channelId: f.general.id }));
    await quiet(reads(f.agent.id, f.owner.id, { background: true }));
    await quiet(reads(f.agent.id, f.owner.id, { routine: true }));
    await disk({ diskAgents: { [f.agent.id]: 90, [small]: 100 } });
    await quiet(reads(f.agent.id, f.owner.id));
    // The agent's own owner may decide, whatever their role.
    await disk({ diskAgents: { [f.agent.id]: 120 } });
    await f.db.update(schema.agents).set({ ownerUserId: bia.id }).where(eq(schema.agents.id, f.agent.id));
    expect((await reads(f.agent.id, bia.id)).block).toContain(SUGGESTS);
  });

  test("where every command asks a person, no tidying: only the suggestion, as a sentence", async () => {
    await f.db.insert(schema.orgSandboxSettings).values({ orgId: f.org.id, requireApproval: true });
    const channel = await reads(f.agent.id, f.owner.id, { channelId: f.general.id });
    expect(channel.block).toBe("");
    expect(channel.all).toContain("Check the free space before putting more than 1 GB there.");
    expect(channel.all).not.toContain(HABIT);
    const dm = await reads(f.agent.id, f.owner.id);
    expect(dm.block).toContain(SUGGESTS);
    expect(dm.block).not.toContain("spare()");
    await f.db.delete(schema.orgSandboxSettings);
    await f.db.update(schema.agents).set({ approvalsLevel: "always" }).where(eq(schema.agents.id, f.agent.id));
    const always = await reads(f.agent.id, f.owner.id);
    expect(always.block).toBe("");
    expect(always.all).not.toContain(HABIT);
  });

  test("a person's own computer: the standing sentence, never its state", async () => {
    await machine({ kind: "connected", executors: {} });
    const own = await reads(f.agent.id, f.owner.id);
    expect(own.block).toBe("");
    expect(own.all).toContain(HABIT);
  });

  test("the right hand: who keeps the most and whom to ask, only for someone who sees that disk", async () => {
    await ensureRightHand(f.db, f.org.id);
    const [lodi] = await f.db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.builtin, RIGHT_HAND)));
    if (!lodi) throw new Error("no right hand");
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    expect((await reads(lodi.id, bia.id)).block).toBe("");
    expect((await reads(lodi.id, f.owner.id, { channelId: f.general.id })).block).toBe("");
    const handle = (await agentRow(f.agent.id)).handle;
    const first = (await reads(lodi.id, f.owner.id)).block;
    expect(first).toContain(`The agents keeping the most: @${handle} 120 GB.`);
    expect(first).toContain("tell_agent");
    expect(first).toContain(SUGGESTS);
    expect(first).not.toContain("spare()");
    expect((await reads(lodi.id, f.owner.id)).block).toContain(QUIET);
    expect((await reads(f.agent.id, f.owner.id)).block).toContain(QUIET);
    // Every agent one user there: no figure of each, so only the total.
    await machine({ executors: {} });
    await disk();
    const total = (await reads(lodi.id, f.owner.id)).block;
    expect(total).toContain("It is 92% full, 30 GB free. Each agent can clear only its own files");
    expect(total).toContain(SUGGESTS);
  });
});

describe("the check that names a repository's spare copies", () => {
  let home: string;
  const sh = (script: string, shell = "bash") => {
    const run = Bun.spawnSync([shell, "-c", script], {
      cwd: home,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: home,
        // The server is a folder of this test, reached the way git reaches any server over SSH.
        GIT_SSH_COMMAND: join(home, "ssh"),
        GIT_CONFIG_NOSYSTEM: "1",
        LC_ALL: "C",
      },
    });
    const out = run.stdout.toString();
    if (run.exitCode !== 0) throw new Error(`${script}\n${out}${run.stderr}`);
    return out;
  };

  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "spare-")));
    writeFileSync(join(home, "ssh"), '#!/bin/sh\nfor a; do :; done\nexec sh -c "$a"\n', { mode: 0o755 });
    sh(`
      git config --global user.name Ana; git config --global user.email ana@example.com
      git config --global init.defaultBranch main; git config --global advice.detachedHead false
      git config --global protocol.file.allow always
      git init -q --bare server.git; git init -q seed; cd seed
      printf 'node_modules/\\n.env\\ndata/\\n' > .gitignore; echo one > a.txt; git add .; git commit -qm one
      git remote add origin git@git.example.com:${home}/server.git; git push -q origin main
      git checkout -q -b fix; echo two > a.txt; git commit -qam two; git push -q origin fix:refs/pull/7/head
    `);
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  test("only copies whose server has everything in them are named", () => {
    const url = `git@git.example.com:${home}/server.git`;
    /** Each copy by name, and what is done to a fresh clone of it. */
    const copies: Record<string, string> = {
      ok_clean: "",
      ok_modules: "mkdir -p node_modules/x; echo 1 > node_modules/x/i.js",
      ok_pull: "git fetch -q origin pull/7/head; git checkout -q FETCH_HEAD",
      edited: "echo mine > a.txt",
      hidden_edit: "echo mine > a.txt; git update-index --assume-unchanged a.txt",
      untracked: "echo mine > new.txt",
      untracked_unseen: "echo mine > new.txt; git config status.showUntrackedFiles no",
      stashed: "echo mine > a.txt; git stash -q",
      unpushed: "echo mine > a.txt; git commit -qam mine",
      no_branch: "git checkout -q --detach; echo mine > a.txt; git commit -qam mine",
      left_behind: "git checkout -q --detach; echo mine > a.txt; git commit -qam mine; git checkout -q main",
      env: "echo KEY=fake > .env",
      data: "mkdir data; echo row > data/db",
      other_remote: `git init -q --bare ../elsewhere.git; echo mine > a.txt; git commit -qam mine; git remote add other ${"$HOME"}/elsewhere.git; git push -q other main; git reset -q --hard origin/main; git reflog expire --expire=now --all`,
      lent: "git clone -q --shared . ../borrower",
      lent_whole: `git clone -q --shared ${home}/lent_whole ../borrower2`,
      with_worktree: "git worktree add -q --detach ../ok_linked",
      gone_server: "git remote set-url origin git@git.example.com:/nowhere.git",
      from_folder: `git remote set-url origin ${home}/server.git`,
      no_server: "git remote remove origin",
      damaged: "echo nonsense > .git/HEAD",
      submodule: `git -c protocol.file.allow=always submodule --quiet add ${url} sub; git commit -qm sub; git push -q origin HEAD:refs/heads/sub`,
    };
    for (const [name, change] of Object.entries(copies)) {
      sh(`git clone -q ${url} ${name}; cd ${name}; ${change}`);
    }
    sh(`mkdir plain; git init -q empty; mkdir -p .worktrees; git clone -q ${url} .worktrees/task; mkdir ok_clean/sub`);
    sh(`find . -mindepth 1 -exec touch -h -t 202001010000 {} +`);
    sh(`git clone -q ${url} recent`);
    const listed = [...Object.keys(copies), "ok_linked", "plain", "empty", ".worktrees/task", "ok_clean/sub", "gone"];
    for (const shell of ["bash", "sh"]) {
      const named = sh(
        `${SPARE_COPIES}\nfor d in ${[...listed, "recent"].join(" ")}; do spare "$d" 2>/dev/null; done; true`,
        shell,
      );
      expect(named.trim().split("\n").sort()).toEqual(
        ["ok_clean", "ok_linked", "ok_modules", "ok_pull"].map((n) => join(home, n)).sort(),
      );
    }
  }, 60_000);

  test("an agent's own command rules let the whole check run", () => {
    const command = `${SPARE_COPIES}\nfor d in ~/copy-1 ~/copy-2; do spare "$d"; done`;
    for (const level of ["never", "risky"] as const) {
      const said = runPermissionPrompt(
        { tool_name: "Bash", input: { command } },
        { canRun: true, level: level as never },
      );
      expect(JSON.parse(said)).toMatchObject({ behavior: "allow" });
    }
  });
});
