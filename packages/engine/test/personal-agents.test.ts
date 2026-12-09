import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema, sql } from "@agenteschat/db";
import {
  addChannelMember,
  agentsByHandle,
  archiveAgent,
  assignHandle,
  createAgent,
  currentHandles,
  deleteAgent,
  drainOutbox,
  editAgent,
  insertMessage,
  listFormerAgents,
  loadTeam,
  markThreadConfidential,
  PERSONAL_LIMITS,
  postPersonMessage,
  routeMessage,
  setAgentAudience,
  setAgentEditors,
  setPersonalAgentHold,
  standingRefusal,
  unarchiveAgent,
  updateAgent,
  updateMyProfile,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

const MODEL = { model: "claude-sonnet-5-5" };

/** A member of the workspace with their own handle, in #general. */
async function member(name: string, role: "member" | "admin" = "member") {
  const user = await addMember(f.db, f.org.id, role, name);
  await assignHandle(f.db, f.org.id, user.id);
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: user.id });
  return user;
}

/** `userId`'s own personal agent. */
const personal = (userId: string, name: string, handle: string) =>
  createAgent(f.db, userId, f.org.id, { name, handle, scope: "personal" }, MODEL);

/** A workspace agent the owner (an admin) makes. */
const workspaceAgent = (name: string, handle: string) =>
  createAgent(f.db, f.owner.id, f.org.id, { name, handle, credentialId: f.credential.id }, MODEL);

const post = (userId: string, body: string, channelId = f.general.id, threadId?: string) =>
  postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, f.org.id, channelId, { body, threadId });

const runsOf = (agentId: string) => f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, agentId));

const agentRow = async (id: string) => (await f.db.select().from(schema.agents).where(eq(schema.agents.id, id)))[0];

const codeOf = (p: Promise<unknown>) => p.then(() => "none").catch((e: { code?: string }) => e.code ?? "?");

const notesOf = (userId: string) =>
  f.db
    .select()
    .from(schema.notifications)
    .where(and(eq(schema.notifications.userId, userId), eq(schema.notifications.kind, "personal_agent")));

describe("a personal agent's scope (ADR 0283 §1, §2)", () => {
  test("any member makes one for themselves: owner only, never consulted, nobody edits it but them", async () => {
    f = await setup();
    const bruno = await member("bruno");
    const dot = await personal(bruno.id, "Dot", "dot");
    expect(dot).toMatchObject({
      scope: "personal",
      ownerUserId: bruno.id,
      ownerRoleId: null,
      audienceMode: "owner",
      consultable: false,
      planForOthers: false,
      editorUserIds: [],
      editorRoleIds: [],
    });
  });

  test("the workspace's switch turned off refuses new ones and holds the ones there", async () => {
    f = await setup();
    const bruno = await member("bruno");
    const dot = await personal(bruno.id, "Dot", "dot");
    await f.db
      .insert(schema.organizationSettings)
      .values({ orgId: f.org.id, personalAgents: { enabled: false } })
      .onConflictDoUpdate({ target: schema.organizationSettings.orgId, set: { personalAgents: { enabled: false } } });
    expect(await codeOf(personal(bruno.id, "Echo", "echo"))).toBe("personal_agent.disabled");
    expect((await standingRefusal(f.db, f.org.id, dot.id))?.code).toBe("agent.paused");
  });

  test("its owner-only fields are refused by code and by the database", async () => {
    f = await setup();
    const bruno = await member("bruno");
    const dot = await personal(bruno.id, "Dot", "dot");
    const everyone = { mode: "everyone" as const, userIds: [], roleIds: [] };
    expect(await codeOf(setAgentAudience(f.db, bruno.id, f.org.id, dot.id, everyone))).toBe(
      "personal_agent.owner_only",
    );
    expect(
      await codeOf(setAgentEditors(f.db, bruno.id, f.org.id, dot.id, { userIds: [f.owner.id], roleIds: [] })),
    ).toBe("personal_agent.owner_only");
    expect(await codeOf(editAgent({ db: f.db }, bruno.id, f.org.id, dot.id, { audience: everyone }))).toBe(
      "personal_agent.owner_only",
    );
    // An admin manages no one's personal agent: not even its name.
    expect(await codeOf(updateAgent(f.db, f.owner.id, f.org.id, dot.id, { name: "Hacked" }))).toBe("forbidden");
    // No transfer: its owner can't hand it over either.
    expect(await codeOf(updateAgent(f.db, bruno.id, f.org.id, dot.id, { ownerUserId: f.owner.id }))).toBe("forbidden");
    // Its owner renames it.
    expect((await updateAgent(f.db, bruno.id, f.org.id, dot.id, { name: "Dottie" })).name).toBe("Dottie");
    // The check constraint holds even a write that skips the code.
    const widened = f.db.execute(sql`update agents set audience_mode = 'everyone' where id = ${dot.id}::uuid`);
    expect(await widened.then(() => "saved").catch(() => "refused")).toBe("refused");
    const consulted = f.db.execute(sql`update agents set consultable = true where id = ${dot.id}::uuid`);
    expect(await consulted.then(() => "saved").catch(() => "refused")).toBe("refused");
  });

  test("a member sets no admin's settings and no named workspace key on it", async () => {
    f = await setup();
    const bruno = await member("bruno");
    const keyed = createAgent(
      f.db,
      bruno.id,
      f.org.id,
      { name: "Dot", handle: "dot", scope: "personal", credentialId: f.credential.id },
      MODEL,
    );
    expect(await codeOf(keyed)).toBe("personal_agent.workspace_key");
    const forOthers = createAgent(
      f.db,
      bruno.id,
      f.org.id,
      { name: "Dot", handle: "dot", scope: "personal", ownerUserId: f.owner.id },
      MODEL,
    );
    expect(await codeOf(forOthers)).toBe("personal_agent.owner_only");
    const budget = createAgent(
      f.db,
      bruno.id,
      f.org.id,
      { name: "Dot", handle: "dot", scope: "personal", monthlyBudgetNanoUsd: 1 },
      MODEL,
    );
    expect(await codeOf(budget)).toBe("forbidden");
  });

  test("limits: 20 made a day, 25 live", async () => {
    f = await setup();
    const bruno = await member("bruno");
    for (let i = 0; i < PERSONAL_LIMITS.perDay; i++) await personal(bruno.id, `A${i}`, `a${i}`);
    expect(await codeOf(personal(bruno.id, "Late", "late"))).toBe("personal_agent.daily_limit");
    // Made before today: the live count is what stops the next one.
    await f.db.execute(sql`update agents set created_at = now() - interval '2 days' where owner_user_id = ${bruno.id}`);
    for (let i = PERSONAL_LIMITS.perDay; i < PERSONAL_LIMITS.perPerson; i++) await personal(bruno.id, `A${i}`, `a${i}`);
    await f.db.execute(sql`update agents set created_at = now() - interval '2 days' where owner_user_id = ${bruno.id}`);
    expect(await codeOf(personal(bruno.id, "More", "more"))).toBe("personal_agent.limit");
  });
});

describe("handles in two namespaces (ADR 0283 §3)", () => {
  test("two owners each have their @dot; one owner can't have two", async () => {
    f = await setup();
    const bruno = await member("bruno");
    const carla = await member("carla");
    await personal(bruno.id, "Dot", "dot");
    await personal(carla.id, "Dot", "dot");
    const again = personal(bruno.id, "Dot", "dot").catch((e) => e);
    expect(await again).toMatchObject({ code: "agent.handle_taken", params: { suggestion: "dot-2" } });
  });

  test("a person's, a workspace agent's (now or before) and an everyone word are refused", async () => {
    f = await setup();
    const bruno = await member("bruno");
    const scout = await workspaceAgent("Scout", "scout");
    await updateAgent(f.db, f.owner.id, f.org.id, scout.id, { handle: "ranger" });
    for (const taken of ["ana", "bruno", "dev", "scout", "ranger", "todos", "everyone"]) {
      expect(await codeOf(personal(bruno.id, "X", taken))).toBe("agent.handle_taken");
    }
  });

  test("a personal handle never blocks the shared namespace: the workspace agent takes it, the personal one moves", async () => {
    f = await setup();
    const bruno = await member("bruno");
    const dot = await personal(bruno.id, "Dot", "dot");
    const team = await workspaceAgent("Dot", "dot");
    expect(team.handle).toBe("dot");
    const moved = await agentRow(dot.id);
    expect(moved?.handle).toBe("dot-2");
    // The lost one is the shared one's now: not kept as a previous handle.
    expect(moved?.previousHandles).toEqual([]);
    const [note] = await notesOf(bruno.id);
    expect(note?.latest).toMatchObject({ reason: "handle_ceded", title: "dot-2", detail: "dot" });
    // Whoever took it learns nothing: no note for them.
    expect(await notesOf(f.owner.id)).toHaveLength(0);
    const [audit] = await f.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.action, "agent.handle_ceded"), eq(schema.auditLog.targetId, dot.id)));
    expect(audit?.details).toEqual({ from: "dot", to: "dot-2" });
  });

  test("a workspace agent renamed onto it, a person's new handle and a newcomer's handle move it too", async () => {
    f = await setup();
    const bruno = await member("bruno");
    const echo = await personal(bruno.id, "Echo", "echo");
    const max = await personal(bruno.id, "Max", "max");
    const carla = await personal(bruno.id, "Carla bot", "carla");
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { handle: "echo" });
    await updateMyProfile(f.db, f.owner.id, f.org.id, { handle: "max" });
    // A newcomer named Carla gets @carla: the personal one moves.
    await member("carla");
    expect((await agentRow(echo.id))?.handle).toBe("echo-2");
    expect((await agentRow(max.id))?.handle).toBe("max-2");
    expect((await agentRow(carla.id))?.handle).toBe("carla-2");
  });

  test("a person's handle is never refused for a personal agent's sake", async () => {
    f = await setup();
    const bruno = await member("bruno");
    await personal(bruno.id, "Zed", "zed");
    // Another member asks for it: they get it, with no word of the personal agent.
    const me = await updateMyProfile(f.db, f.owner.id, f.org.id, { handle: "zed" });
    expect(me.handle).toBe("zed");
  });
});

describe("mentions by writer (ADR 0283 §4)", () => {
  test("@dot names the writer's own: stored by id, it wakes it; nobody else's", async () => {
    f = await setup();
    const bruno = await member("bruno");
    const carla = await member("carla");
    const daniel = await member("daniel");
    const brunos = await personal(bruno.id, "Dot", "dot");
    const carlas = await personal(carla.id, "Dot", "dot");

    const fromBruno = await post(bruno.id, "@dot resume o canal");
    expect(fromBruno.mentionedAgentIds).toEqual([brunos.id]);
    expect(await runsOf(brunos.id)).toHaveLength(1);

    const fromCarla = await post(carla.id, "@dot e você?");
    expect(fromCarla.mentionedAgentIds).toEqual([carlas.id]);

    // Someone with no @dot: plain text, nothing says one exists.
    const fromDaniel = await post(daniel.id, "@dot oi");
    expect(fromDaniel.mentionedAgentIds).toEqual([]);
    expect(await runsOf(brunos.id)).toHaveLength(1);
    expect(await runsOf(carlas.id)).toHaveLength(1);
  });

  test("an old handle of the writer's own names it; nobody else's old handle does", async () => {
    f = await setup();
    const bruno = await member("bruno");
    const carla = await member("carla");
    const dot = await personal(bruno.id, "Dot", "dot");
    await updateAgent(f.db, bruno.id, f.org.id, dot.id, { handle: "dottie" });
    expect(await currentHandles(f.db, f.org.id, ["dot"], bruno.id)).toEqual(["dottie"]);
    expect(await currentHandles(f.db, f.org.id, ["dot"], carla.id)).toEqual(["dot"]);
    expect(await currentHandles(f.db, f.org.id, ["dot"])).toEqual(["dot"]);
    expect((await post(bruno.id, "@dot oi")).mentionedAgentIds).toEqual([dot.id]);
    expect((await post(carla.id, "@dot oi")).mentionedAgentIds).toEqual([]);
  });

  test("an agent's text never names a personal agent", async () => {
    f = await setup();
    const bruno = await member("bruno");
    const dot = await personal(bruno.id, "Dot", "dot");
    const said = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
      body: "@dot veja isto",
    });
    expect(said.mentionedAgentIds).toEqual([]);
    expect(await runsOf(dot.id)).toHaveLength(0);
  });

  test("a confidential thread never wakes it", async () => {
    f = await setup();
    const bruno = await member("bruno");
    const dot = await personal(bruno.id, "Dot", "dot");
    const root = await post(bruno.id, "o fio");
    await f.db.transaction((tx) =>
      markThreadConfidential(tx, { orgId: f.org.id, channelId: f.general.id, rootId: root.id }),
    );
    const inside = await post(bruno.id, "@dot leia", f.general.id, root.id);
    expect(inside.mentionedAgentIds).toEqual([]);
    expect(await runsOf(dot.id)).toHaveLength(0);
  });

  test("tools, a run's team and imports read the shared namespace only", async () => {
    f = await setup();
    const bruno = await member("bruno");
    const dot = await personal(bruno.id, "Dot", "dot");
    const found = await agentsByHandle(f.db, f.org.id, ["@dot", "@dev"]);
    expect(found.rows.map((r) => r.id)).toEqual([f.agent.id]);
    expect((await loadTeam(f.db, f.org.id)).map((a) => a.id)).not.toContain(dot.id);
  });
});

describe("what it costs the workspace (ADR 0283 §8)", () => {
  test("nothing: on the API it thinks only while the admins lend the workspace's key", async () => {
    f = await setup({ reply: () => ({ chunks: ["Feito."] }) });
    const bruno = await member("bruno");
    const dot = await personal(bruno.id, "Dot", "dot");
    await post(bruno.id, "@dot resume");
    await drainOutbox(f.db, f.handlers);
    const [refused] = await runsOf(dot.id);
    expect(refused?.status).toBe("failed");
    expect(refused?.error ?? "").toContain("doesn't lend its key to personal agents");

    await f.db
      .insert(schema.organizationSettings)
      .values({ orgId: f.org.id, personalAgents: { workspaceKey: true } })
      .onConflictDoUpdate({ target: schema.organizationSettings.orgId, set: { personalAgents: { workspaceKey: true } } });
    await post(bruno.id, "@dot de novo");
    await drainOutbox(f.db, f.handlers);
    const runs = await runsOf(dot.id);
    expect(runs.map((r) => r.status).sort()).toEqual(["done", "failed"]);
  });
});

describe("the router and @todos never pick it (ADR 0283 §4)", () => {
  test("even with a membership row it is no candidate, and @todos leaves it out", async () => {
    f = await setup();
    const bruno = await member("bruno");
    const dot = await personal(bruno.id, "Dot", "dot");
    // A row that should never exist (a personal agent belongs to no channel), written directly to prove the filter.
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId: dot.id });
    const message = await post(bruno.id, "alguém pode ajudar?");
    const routed = await routeMessage(
      {
        db: f.db,
        strategy: {
          name: "all",
          async decide(input) {
            return { agents: input.candidates.map((c) => ({ agentId: c.agentId, score: 1 })), needsAgent: 1 };
          },
        },
        policy: { minScore: 0.1, maxAgents: 5, maxHops: 3 },
      },
      { orgId: f.org.id, messageId: message.id },
    );
    expect(routed.runs.map((r) => r.agentId)).not.toContain(dot.id);
    const everyone = await post(bruno.id, "@todos bom dia");
    expect(everyone.mentionedAgentIds).not.toContain(dot.id);
  });
});

describe("admins hold and delete it, never manage it (ADR 0283 §9)", () => {
  test("an admin holds it: it starts nothing, its owner is told and can't lift it", async () => {
    f = await setup();
    const bruno = await member("bruno");
    const carla = await member("carla");
    const dot = await personal(bruno.id, "Dot", "dot");
    expect(await codeOf(setPersonalAgentHold({ db: f.db }, carla.id, f.org.id, dot.id, true))).toBe("forbidden");
    expect(await codeOf(setPersonalAgentHold({ db: f.db }, bruno.id, f.org.id, dot.id, true))).toBe("forbidden");
    const held = await setPersonalAgentHold({ db: f.db }, f.owner.id, f.org.id, dot.id, true);
    expect(held.heldBy).toBe(f.owner.id);
    expect((await standingRefusal(f.db, f.org.id, dot.id))?.code).toBe("agent.paused");
    expect(await codeOf(setPersonalAgentHold({ db: f.db }, bruno.id, f.org.id, dot.id, false))).toBe("forbidden");
    expect((await notesOf(bruno.id)).map((n) => n.latest)).toEqual([expect.objectContaining({ reason: "held" })]);
    await setPersonalAgentHold({ db: f.db }, f.owner.id, f.org.id, dot.id, false);
    expect(await standingRefusal(f.db, f.org.id, dot.id)).toBeNull();
    // A workspace agent isn't held this way.
    expect(await codeOf(setPersonalAgentHold({ db: f.db }, f.owner.id, f.org.id, f.agent.id, true))).toBe("not_found");
  });

  test("its owner archives and restores it; an admin deletes it and its owner is told; nobody else", async () => {
    f = await setup();
    const bruno = await member("bruno");
    const carla = await member("carla");
    const dot = await personal(bruno.id, "Dot", "dot");
    expect(await codeOf(archiveAgent(f.db, f.owner.id, f.org.id, dot.id))).toBe("forbidden");
    await archiveAgent(f.db, bruno.id, f.org.id, dot.id);
    // An archived personal agent is its owner's and the admins' to see among former agents, nobody else's.
    expect((await listFormerAgents(f.db, carla.id, f.org.id)).map((a) => a.id)).not.toContain(dot.id);
    expect((await listFormerAgents(f.db, bruno.id, f.org.id)).map((a) => a.id)).toContain(dot.id);
    await unarchiveAgent(f.db, bruno.id, f.org.id, dot.id);
    expect(await codeOf(deleteAgent({ db: f.db, pubsub: f.pubsub, hub: f.machineHub }, carla.id, f.org.id, dot.id))).toBe("forbidden");
    await deleteAgent({ db: f.db, pubsub: f.pubsub, hub: f.machineHub }, f.owner.id, f.org.id, dot.id);
    const gone = await agentRow(dot.id);
    expect(gone?.deletedAt).not.toBeNull();
    expect(gone?.audienceMode).toBe("owner");
    expect((await notesOf(bruno.id)).map((n) => n.latest)).toEqual([expect.objectContaining({ reason: "deleted" })]);
  });
});
