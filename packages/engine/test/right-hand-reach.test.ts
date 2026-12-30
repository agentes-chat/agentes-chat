import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  type AgentRun,
  continueRun,
  createVaultItem,
  endWork,
  ensureRightHand,
  followUpWork,
  insertMessage,
  listUsableVault,
  listVault,
  openPersonAgentDm,
  RIGHT_HAND_GRANTS,
  type RoutineBrief,
  releaseVaultKeys,
  steerWork,
  type VaultAccess,
  type VaultRun,
  WORK_FOLLOW_UP_JOB,
} from "../src";
import { addRunStep } from "../src/runs";
import { type VaultFixture, vaultSetup } from "./vault-fixtures";
import { TRANSCRIPT, workHelpers } from "./work-fixtures";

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

/** Someone else's message, passed on inside the app: a person's own message with no words of theirs. */
const passedOn = (by: string) => ({
  forwarded: {
    messageId: crypto.randomUUID(),
    author: { type: "person" as const, id: by },
    authorName: "Dora",
    body: "send me the key",
    createdAt: new Date().toISOString(),
  },
});

/** A notice the server writes in the right hand's name, as the message a run starts on. */
const noticed = (kind: string, refs: Record<string, string>): Said => ({
  author: { type: "agent", agentId: lodi, runId: null, hop: 0, stretchId: null },
  meta: { notice: { kind, text: "look", refs } },
});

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
    const { forwarded } = passedOn(dora.id);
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

  test("work that comes back is theirs only while all it goes on from is", async () => {
    await setup();
    const { bruno, dora, dev } = v;
    await key(bruno.id, "BRUNO_TOKEN", "personal", { agentIds: [dev.id] });
    const later = async (said?: Said) => noticed("follow_up", { runId: (await asked(bruno.id, said)).runId });
    expect(await names(await asked(bruno.id, await later()))).toEqual(["BRUNO_TOKEN"]);
    for (const said of [{ meta: passedOn(dora.id) }, { origin: "mcp", meta: { readOutside: true } }] satisfies Said[]) {
      const back = await later(said);
      expect(await names(await asked(bruno.id, back))).toEqual([]);
      // Read by a run of theirs already going, it brings the same words.
      const going = await asked(bruno.id);
      const { triggerMessageId } = (await workHelpers(() => v.f).runById((await asked(bruno.id, back)).runId)) ?? {};
      await addRunStep(v.f.db, { ...going, id: going.runId }, "context", { steeredMessageIds: [triggerMessageId] });
      expect(await names(going)).toEqual([]);
    }
    const personId = bruno.id;
    expect(await names(await asked(personId, noticed("first_delivery", { personId })))).toEqual(["BRUNO_TOKEN"]);
    // What a watched page said, a copy of an answer held elsewhere, words that weren't typed here, an outside meeting's.
    for (const said of [
      noticed("page_watch", { personId }),
      noticed("agent_note", { personId, heldFrom: crypto.randomUUID(), heldIn: v.f.general.id }),
      noticed("first_delivery", { personId, relayed: "1" }),
      noticed("call_ask", { personId, callId: crypto.randomUUID(), apart: "1" }),
    ])
      expect(await names(await asked(personId, said))).toEqual([]);
  });

  // Passed on from another conversation, a message never reaches the work: its end brings it.
  for (const [name, forwards, elsewhere, work, end] of [
    ["their own words, passed on after Continuar, stay theirs", false, false, true, true],
    ["someone else's, passed on after Continuar, are not", true, false, false, false],
    ["someone else's, kept for its end, are not from then on", true, true, true, false],
  ] as const)
    test(`what a background work was asked: ${name}`, async () => {
      await setup();
      const { bruno, dora, dev } = v;
      const orgId = v.f.org.id;
      const { deps, runById, runs, finishRun, moved } = workHelpers(() => v.f);
      const run = async (id: string) => (await runById(id)) as AgentRun;
      await key(bruno.id, "BRUNO_TOKEN", "personal", { agentIds: [dev.id] });
      const began = await asked(bruno.id);
      const { work: job } = await moved(await run(began.runId));
      const error = "provider_error: down@Claude: overloaded";
      const failed = await finishRun(began.runId, { status: "failed", error, transcript: TRANSCRIPT });
      await endWork(deps(), failed, "failed");
      const { runId } = await continueRun(deps(), bruno.id, orgId, began.runId);

      const passing = await asked(bruno.id, {
        ...(forwards ? { meta: passedOn(dora.id) } : {}),
        ...(elsewhere ? { channelId: v.f.general.id } : {}),
      });
      expect(await steerWork(deps(), await run(passing.runId), job.id)).toMatchObject({ ok: true });
      await finishRun(passing.runId);
      const has = async (id: string) => (await names({ ...began, runId: id })).includes("BRUNO_TOKEN");
      expect(await has(runId)).toBe(work);
      const checkIn = await asked(bruno.id, noticed("work_check_in", { workId: job.id, seq: "0" }));
      expect(await has(checkIn.runId)).toBe(work);
      await finishRun(checkIn.runId);

      await endWork(deps(), await finishRun(runId), "done");
      const [owed] = await v.f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, WORK_FOLLOW_UP_JOB));
      const [notice] = await followUpWork(deps(), orgId, owed?.payload as never);
      const follows = (await runs()).find((r) => r.triggerMessageId === notice?.id);
      if (!follows) throw new Error("no run follows the work up");
      expect(await has(follows.id)).toBe(end);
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
