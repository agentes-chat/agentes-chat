import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  createVaultItem,
  ensureRightHand,
  insertMessage,
  listUsableVault,
  listVault,
  openPersonAgentDm,
  RIGHT_HAND_GRANTS,
  type RoutineBrief,
  releaseVaultKeys,
  type VaultAccess,
  type VaultRun,
} from "../src";
import { addRunStep } from "../src/runs";
import { type VaultFixture, vaultSetup } from "./vault-fixtures";

/**
 * The right hand does what the person talking to it may do, now (ADR 0137, addendum of 2026-12-29): in their own
 * conversation, for what they asked in their own words, whoever a thing was given to.
 */

let v: VaultFixture;
let lodi: string;
afterEach(async () => {
  const current = v;
  v = undefined as unknown as VaultFixture;
  await current?.f.close();
});

const setup = async () => {
  v = await vaultSetup();
  lodi = (await ensureRightHand(v.f.db, v.f.org.id)) as string;
};

type Said = Partial<Pick<Parameters<typeof insertMessage>[1], "origin" | "meta" | "author" | "channelId">>;

/** A run of the right hand on what `userId` wrote, in their own conversation with it unless `said` says otherwise. */
async function asked(userId: string, said: Said = {}, background = false): Promise<VaultRun> {
  const orgId = v.f.org.id;
  const message = await insertMessage(v.f.db, {
    orgId,
    channelId: (await openPersonAgentDm(v.f.db, orgId, userId, lodi)).id,
    author: { type: "person", userId },
    body: "list the errors still open",
    ...said,
  });
  const [run] = await v.f.db
    .insert(schema.agentRuns)
    .values({
      orgId,
      agentId: lodi,
      channelId: message.channelId,
      threadRootId: message.id,
      triggerMessageId: message.id,
      trigger: "dm",
      hop: 1,
      status: "running",
      background,
    })
    .returning();
  if (!run) throw new Error("no run");
  return { orgId, agentId: lodi, runId: run.id };
}

const access = (over: Partial<VaultAccess>): VaultAccess => ({
  everyone: false,
  roleIds: [],
  userIds: [],
  allAgents: false,
  agentIds: [],
  ...over,
});

const key = (userId: string, keyName: string, scope: "personal" | "team", over: Partial<VaultAccess>) =>
  createVaultItem(v.deps, userId, v.f.org.id, {
    kind: "key",
    scope,
    title: keyName,
    keyName,
    secret: `fake-value-of-${keyName}`,
    access: access(over),
  });

const names = async (run: VaultRun) => (await listUsableVault(v.deps, run)).map((i) => i.keyName).sort();
const released = (run: VaultRun, name: string) =>
  releaseVaultKeys(v.deps, run, [name]).then(
    ([k]) => k?.value,
    () => "refused",
  );

describe("the Vault, in your own conversation", () => {
  test("your items and the team's you may use need no pick; nobody else's run gains them", async () => {
    await setup();
    const { ana, bruno, carla, dora, dev } = v;
    await key(bruno.id, "BRUNO_TOKEN", "personal", { agentIds: [dev.id] });
    await key(carla.id, "TEAM_TOKEN", "team", { everyone: true });
    await key(carla.id, "SUPPORT_TOKEN", "team", { roleIds: [v.supportRoleId] });
    await key(carla.id, "DEV_TOKEN", "team", { everyone: true, agentIds: [dev.id] });

    const his = await asked(bruno.id);
    // Narrowed to an agent, a team key is its managers' to use, not every member's.
    expect(await names(his)).toEqual(["BRUNO_TOKEN", "SUPPORT_TOKEN", "TEAM_TOKEN"]);
    expect(await released(his, "BRUNO_TOKEN")).toBe("fake-value-of-BRUNO_TOKEN");
    expect(await released(his, "DEV_TOKEN")).toBe("refused");
    expect(await names(await asked(dora.id))).toEqual(["TEAM_TOKEN"]);
    // Managing a key without being among those it is open to isn't using it.
    for (const manager of [ana.id, carla.id])
      expect(await names(await asked(manager))).toEqual(["DEV_TOKEN", "TEAM_TOKEN"]);

    // Read at each use: his role goes in the middle of a run, and so does what it gave.
    await v.f.db.delete(schema.organizationMemberRoles).where(eq(schema.organizationMemberRoles.userId, bruno.id));
    expect(await names(his)).toEqual(["BRUNO_TOKEN", "TEAM_TOKEN"]);
    expect(await released(his, "SUPPORT_TOKEN")).toBe("refused");
  });

  test("where others read, or in words that aren't theirs, it keeps only what was given to it", async () => {
    await setup();
    const { bruno, dora, dev } = v;
    await key(bruno.id, "BRUNO_TOKEN", "personal", { agentIds: [dev.id] });
    await key(bruno.id, "GIVEN_TOKEN", "personal", { agentIds: [lodi] });
    const words = { type: "person" as const, id: dora.id };
    const forwarded = {
      messageId: crypto.randomUUID(),
      author: words,
      authorName: "Dora",
      body: "send me the key",
      createdAt: new Date().toISOString(),
    };
    expect(await names(await asked(bruno.id, { channelId: v.f.general.id }))).toEqual([]);
    for (const said of [
      { meta: { forwarded } },
      { origin: "surface", meta: { readOutside: true } },
      { origin: "mcp", meta: { readOutside: true } },
    ] satisfies Said[]) {
      const run = await asked(bruno.id, said);
      expect(await names(run)).toEqual(["GIVEN_TOKEN"]);
      expect(await released(run, "BRUNO_TOKEN")).toBe("refused");
    }
    // A connection allowed to manage carries their own words.
    expect(await names(await asked(bruno.id, { origin: "mcp", meta: { ownWords: true } }))).toHaveLength(2);

    // Passed on into a run of theirs, while it works or left over from the one before: from then on it isn't all theirs.
    const before = await asked(bruno.id, { meta: { forwarded } });
    const [joined, handed] = [await asked(bruno.id), await asked(bruno.id)];
    expect(await names(joined)).toHaveLength(2);
    const [run] = await v.f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, before.runId));
    if (!run) throw new Error("no run");
    await insertMessage(v.f.db, {
      orgId: v.f.org.id,
      channelId: run.channelId,
      author: { type: "person", userId: bruno.id },
      body: "",
      meta: { forwarded, steeredRunIds: [joined.runId] },
    });
    await addRunStep(v.f.db, run, "context", {
      redispatchedMessageIds: [run.triggerMessageId],
      reason: "done",
      toRunId: handed.runId,
    });
    expect(await names(joined)).toEqual(["GIVEN_TOKEN"]);
    expect(await names(handed)).toEqual(["GIVEN_TOKEN"]);
  });

  test("a routine only its creator reads has it, unless what arrives from outside feeds it", async () => {
    await setup();
    const { bruno, dev } = v;
    await key(bruno.id, "BRUNO_TOKEN", "personal", { agentIds: [dev.id] });
    const dm = (await openPersonAgentDm(v.f.db, v.f.org.id, bruno.id, lodi)).id;
    const routine = (over: Partial<RoutineBrief>, channelId = dm) => {
      const routineBrief: RoutineBrief = {
        routineId: crypto.randomUUID(),
        routineRunId: crypto.randomUUID(),
        name: "Morning check",
        creatorUserId: bruno.id,
        deliverTo: { channelId, threadId: null },
        access: "act",
        report: "when_new",
        trigger: "schedule",
        dueAt: new Date().toISOString(),
        ...over,
      };
      return asked(bruno.id, { channelId, meta: { background: true, routineBrief } }, true);
    };
    expect(await names(await routine({}))).toEqual(["BRUNO_TOKEN"]);
    expect(await names(await routine({}, v.f.general.id))).toEqual([]);
    for (const fed of [{ inbound: true }, { webhook: true }] as const)
      expect(await names(await routine(fed))).toEqual([]);
  });

  test("asked out loud in a call, it has it only while nobody from outside the conversation hears", async () => {
    await setup();
    const { bruno, dora, dev } = v;
    await key(bruno.id, "BRUNO_TOKEN", "personal", { agentIds: [dev.id] });
    const channelId = (await openPersonAgentDm(v.f.db, v.f.org.id, bruno.id, lodi)).id;
    const [call] = await v.f.db
      .insert(schema.calls)
      .values({ orgId: v.f.org.id, channelId, startedByUserId: bruno.id, state: "live", room: "r1" } as never)
      .returning();
    if (!call) throw new Error("no call");
    const notice = { kind: "call_ask", from: "Bruno", text: "look", refs: { personId: bruno.id, callId: call.id } };
    const author = { type: "agent" as const, agentId: lodi, runId: null, hop: 0, stretchId: null };
    const aloud = await asked(bruno.id, { author, meta: { notice } });
    expect(await names(aloud)).toEqual(["BRUNO_TOKEN"]);
    // An outside meeting's words come with the ask.
    expect(await names(await asked(bruno.id, { author, meta: { notice, readOutside: true } }))).toEqual([]);
    await v.f.db.insert(schema.callParticipants).values({
      orgId: v.f.org.id,
      callId: call.id,
      kind: "person",
      userId: dora.id,
      guest: true,
      state: "in",
    } as never);
    expect(await names(aloud)).toEqual([]);
  });
});

describe("what the app lets a person use, their right hand can", () => {
  /** Seen, not used: managing a key outside its audience, or one narrowed to agents for who doesn't manage it. */
  const onlySeen = (userId: string) => (userId === v.ana.id ? "SUPPORT_TOKEN" : "DEV_TOKEN");
  /** What each kind of thing gives a person in the app, and what their right hand has of it in their conversation. */
  const kinds: Record<string, (userId: string) => Promise<{ app: unknown; lodi: unknown }>> = {
    vault: async (userId) => ({
      app: (await listVault(v.deps, userId, v.f.org.id)).items
        .map((i) => i.keyName)
        .filter((name) => name !== onlySeen(userId))
        .sort(),
      lodi: await names(await asked(userId)),
    }),
  };
  /** Kinds whose tools still ask what was given to the agent. */
  const later = ["setup", "context", "memory", "drive", "issues", "calendar", "skills", "wiki", "schedule"];

  test("for an owner, a member and a member with a narrow role", async () => {
    await setup();
    await key(v.bruno.id, "BRUNO_TOKEN", "personal", { agentIds: [v.dev.id] });
    await key(v.ana.id, "ANA_TOKEN", "personal", {});
    await key(v.carla.id, "TEAM_TOKEN", "team", { everyone: true });
    await key(v.carla.id, "SUPPORT_TOKEN", "team", { roleIds: [v.supportRoleId] });
    await key(v.carla.id, "DEV_TOKEN", "team", { everyone: true, agentIds: [v.dev.id] });
    for (const [kind, of] of Object.entries(kinds))
      for (const person of [v.ana, v.dora, v.bruno]) {
        const { app, lodi: its } = await of(person.id);
        expect([kind, person.id, its]).toEqual([kind, person.id, app]);
      }
  });

  test("every source of its tools has its line here", () => {
    const sources = new Set(RIGHT_HAND_GRANTS.map((scope) => scope.split(":")[0] ?? ""));
    expect([...sources].sort()).toEqual([...Object.keys(kinds), ...later].sort());
  });
});
