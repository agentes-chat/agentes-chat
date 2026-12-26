import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import { systemText } from "@agenteschat/providers";
import {
  addChannelMember,
  addRunStep,
  afterTurnDone,
  buildRunContext,
  consolidateOrg,
  createAgent,
  createContextToolSource,
  createCredential,
  createOrganization,
  decideProposal,
  enqueueIdleReflections,
  getAgent,
  howYouWork,
  insertMessage,
  LEARNED_EXPIRE_DAYS,
  learnFromRefusal,
  learnRun,
  listProposals,
  type OutboxJob,
  proposeChange,
  proposeFromItem,
  proposeSkillChange,
  recordContextUse,
  reflectThread,
  type ToolContext,
  updateOrgSettings,
} from "../src";
import { reviewLine, settleProposals } from "../src/context/proposal-review";
import { setup as baseSetup, type Fixture, withReview } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

const isLearn = (system: string) => system.includes("You keep the memory of an AI agent");
const isPromotion = (system: string) => system.includes("saved how-to notes into one reusable skill");
const skillOutput = { name: "northwind-api", description: "Calls the Northwind API.", body: "1. GET the models." };

let learnOutput: { items: unknown[]; skill_fixes: unknown[] } = { items: [], skill_fixes: [] };

const setup = (options: Parameters<typeof baseSetup>[0] = {}) => {
  learnOutput = { items: [], skill_fixes: [] };
  return baseSetup({
    contextTools: true,
    skillTools: true,
    ...options,
    reply: withReview({ apply: true, why: "Done." }, (req, call) => {
      const system = systemText(req.system);
      if (isLearn(system)) return { chunks: [JSON.stringify(learnOutput)] };
      if (isPromotion(system)) return { chunks: [JSON.stringify(skillOutput)] };
      return typeof options.reply === "function" ? options.reply(req, call) : { chunks: ["ok"] };
    }),
  });
};

async function personRun(body = "@dev do it", background = false, userId = f.owner.id) {
  const msg = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId },
    body,
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: msg.id,
      triggerMessageId: msg.id,
      trigger: "mention",
      hop: 1,
      background,
      status: "done",
    })
    .returning();
  if (!run) throw new Error("no run");
  return { run, msg };
}

const toolCtx = (run: { id: string; channelId: string; triggerMessageId: string }): ToolContext => ({
  db: f.db,
  orgId: f.org.id,
  agentId: f.agent.id,
  runId: run.id,
  channelId: run.channelId,
  threadRootId: run.triggerMessageId,
  triggerMessageId: run.triggerMessageId,
});

async function invoke(
  run: { id: string; channelId: string; triggerMessageId: string },
  name: string,
  input: Record<string, unknown>,
) {
  const r = await f.tools?.invoke(toolCtx(run), { toolUseId: `tu_${crypto.randomUUID()}`, name, input });
  if (r?.type !== "result") throw new Error(`expected a result, got ${r?.type}`);
  return r.output;
}

async function step(run: { id: string; orgId: string }, name: string, input: unknown, content: string) {
  const toolUseId = `tu_${crypto.randomUUID()}`;
  await addRunStep(f.db, run, "tool_call", { toolUseId, name, input });
  await addRunStep(f.db, run, "tool_result", { toolUseId, name, content, isError: false });
}

const items = () => f.db.select().from(schema.contextItems).where(eq(schema.contextItems.orgId, f.org.id));
const outbox = (kind: string) =>
  f.db
    .select()
    .from(schema.outbox)
    .where(and(eq(schema.outbox.orgId, f.org.id), eq(schema.outbox.kind, kind)));

describe("agents learn on their own can be turned off (ADR 0120 addendum)", () => {
  test("off stops turn-end learning and queued jobs; turning it back on resumes", async () => {
    f = await setup();
    const { run } = await personRun("@dev pull the models");
    const [howTo] = await f.db
      .insert(schema.contextItems)
      .values({
        orgId: f.org.id,
        kind: "note",
        scopeType: "agent",
        scopeId: f.agent.id,
        agentId: f.agent.id,
        subjectKey: "howto list models",
        title: "List the models",
        content: "GET https://api.northwind.example/v1/models with the key.",
        channelIds: [f.general.id],
        trust: "high",
        verified: true,
        confidence: 0.8,
        recurrence: 1,
        createdByKind: "agent",
      })
      .returning();
    if (!howTo) throw new Error("no how-to");
    await addRunStep(f.db, run, "context", { memoryItems: [howTo.id] });

    await updateOrgSettings(f.db, f.owner.id, f.org.id, { agentsLearn: false });
    expect(await afterTurnDone(f.context, run, { judged: true, signal: "method" })).toBe(false);
    expect((await items()).find((i) => i.id === howTo.id)?.recurrence).toBe(1);
    expect(await outbox("context.learn")).toEqual([]);

    await updateOrgSettings(f.db, f.owner.id, f.org.id, { agentsLearn: true });
    expect(await afterTurnDone(f.context, run, { judged: true, signal: "method" })).toBe(true);
    expect((await items()).find((i) => i.id === howTo.id)?.recurrence).toBe(2);
    expect(await outbox("context.learn")).toHaveLength(1);

    await updateOrgSettings(f.db, f.owner.id, f.org.id, { agentsLearn: false });
    learnOutput = {
      items: [
        {
          kind: "fact",
          scope: "own",
          about_person: "",
          title: "deploy day",
          content: "We deploy on Tuesdays.",
          refs: ["m1"],
        },
      ],
      skill_fixes: [],
    };
    const callsBefore = f.provider.calls.length;
    const skipped = await learnRun(f.context, { orgId: f.org.id, runId: run.id });
    expect(skipped.skipped).toBe("learning_off");
    expect(f.provider.calls.length).toBe(callsBefore);
    expect(
      await f.db.select().from(schema.agentLearningDays).where(eq(schema.agentLearningDays.orgId, f.org.id)),
    ).toEqual([]);
    expect((await items()).some((i) => i.content === "We deploy on Tuesdays.")).toBe(false);
    // The queued job is still there for when learning is turned back on.
    expect(await outbox("context.learn")).toHaveLength(1);

    await updateOrgSettings(f.db, f.owner.id, f.org.id, { agentsLearn: true });
    const resumed = await learnRun(f.context, { orgId: f.org.id, runId: run.id });
    expect(resumed.saved).toHaveLength(1);
    expect((await items()).some((i) => i.content === "We deploy on Tuesdays.")).toBe(true);
  });

  test("another workspace keeps learning while this one is off", async () => {
    f = await setup();
    await updateOrgSettings(f.db, f.owner.id, f.org.id, { agentsLearn: false });
    const beta = await createOrganization(f.db, f.owner.id, { name: "Beta", context: "Beta ships boats." });
    const credential = await createCredential(f.db, f.keyWrapper, f.owner.id, beta.organization.id, {
      provider: "anthropic",
      label: "main",
      apiKey: "sk-ant-test-key-beta",
    });
    const agent = await createAgent(
      f.db,
      f.owner.id,
      beta.organization.id,
      { name: "Dev", handle: "dev", role: "Developer", instructions: "Answer briefly.", credentialId: credential.id },
      { model: "claude-sonnet-5-5" },
    );
    await addChannelMember(f.db, f.owner.id, beta.organization.id, beta.general.id, { agentId: agent.id });
    const msg = await insertMessage(f.db, {
      orgId: beta.organization.id,
      channelId: beta.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "@dev pull the models",
    });
    const [run] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: beta.organization.id,
        agentId: agent.id,
        channelId: beta.general.id,
        threadRootId: msg.id,
        triggerMessageId: msg.id,
        trigger: "mention",
        hop: 1,
        status: "done",
      })
      .returning();
    if (!run) throw new Error("no run");
    learnOutput = {
      items: [
        {
          kind: "fact",
          scope: "own",
          about_person: "",
          title: "boat launch",
          content: "Boats launch on Fridays.",
          refs: ["m1"],
        },
      ],
      skill_fixes: [],
    };
    const betaLearn = await learnRun(f.context, { orgId: beta.organization.id, runId: run.id });
    expect(betaLearn.skipped).toBeUndefined();
    expect(betaLearn.saved).toHaveLength(1);

    const alpha = await personRun("@dev pull the models");
    expect(await afterTurnDone(f.context, alpha.run, { judged: true, signal: "method" })).toBe(false);
  });

  test("off stops reflection at the job, idle sweep and message hook", async () => {
    f = await setup();
    f.context.reflect = { ...(f.context.reflect ?? {}), everyMessages: 2 };
    const root = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "How is the launch?",
    });
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: root.id,
      author: { type: "person", userId: f.owner.id },
      body: "Almost ready.",
    });
    const reply = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: root.id,
      author: { type: "person", userId: f.owner.id },
      body: "Missing the page copy.",
      meta: { talker: true },
    });
    await updateOrgSettings(f.db, f.owner.id, f.org.id, { agentsLearn: false });
    const callsBefore = f.provider.calls.length;
    expect((await reflectThread(f.context, { orgId: f.org.id, threadRootId: root.id })).skipped).toBe("learning_off");
    expect(f.provider.calls.length).toBe(callsBefore);
    const later = new Date(Date.now() + 3 * 3600_000);
    expect(await enqueueIdleReflections(f.context, later)).toBe(0);
    await f.handlers?.["message.posted"]?.(
      { orgId: f.org.id, payload: { messageId: reply.id } } as unknown as OutboxJob,
      { finalAttempt: false },
    );
    expect(await outbox("context.reflect")).toEqual([]);

    await updateOrgSettings(f.db, f.owner.id, f.org.id, { agentsLearn: true });
    expect(await enqueueIdleReflections(f.context, later)).toBe(1);
    await f.db
      .delete(schema.outbox)
      .where(and(eq(schema.outbox.orgId, f.org.id), eq(schema.outbox.kind, "context.reflect")));
    await f.handlers?.["message.posted"]?.(
      { orgId: f.org.id, payload: { messageId: reply.id } } as unknown as OutboxJob,
      { finalAttempt: false },
    );
    expect(await outbox("context.reflect")).toHaveLength(1);
  });

  test("off pauses promotion, sharing and learned decay; turning it on resumes them", async () => {
    f = await setup();
    const ops = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Ops", handle: "ops", role: "Ops", instructions: "", credentialId: f.credential.id },
      { model: "claude-sonnet-5-5" },
    );
    const now = new Date();
    const day = 86_400_000;
    const old = new Date(now.getTime() - (LEARNED_EXPIRE_DAYS + 1) * day);
    const [fleeting] = await f.db
      .insert(schema.contextItems)
      .values({
        orgId: f.org.id,
        kind: "lesson",
        scopeType: "agent",
        scopeId: f.agent.id,
        agentId: f.agent.id,
        subjectKey: "fleeting lesson",
        content: "A one-off lesson.",
        channelIds: [f.general.id],
        trust: "low",
        verified: false,
        createdByKind: "agent",
        createdAt: old,
        updatedAt: old,
      })
      .returning();
    const [strong] = await f.db
      .insert(schema.contextItems)
      .values({
        orgId: f.org.id,
        kind: "fact",
        scopeType: "org",
        scopeId: f.org.id,
        subjectKey: "deploy order",
        title: "Deploy the database first",
        content: "Run database migrations before deploying the site.",
        channelIds: [f.general.id],
        trust: "high",
        verified: true,
        confidence: 0.9,
        recurrence: 3,
        createdByKind: "agent",
      })
      .returning();
    const [note] = await f.db
      .insert(schema.contextItems)
      .values({
        orgId: f.org.id,
        kind: "note",
        scopeType: "agent",
        scopeId: f.agent.id,
        agentId: f.agent.id,
        subjectKey: "howto list northwind models",
        title: "List the Northwind models",
        content: "GET https://api.northwind.example/v1/models with the key.",
        channelIds: [f.general.id],
        trust: "high",
        verified: true,
        confidence: 0.8,
        recurrence: 3,
        relevance: 1,
        createdByKind: "agent",
      })
      .returning();
    const sharedSeed = {
      orgId: f.org.id,
      kind: "lesson" as const,
      scopeType: "agent" as const,
      subjectKey: "release checklist",
      content: "Check the changelog before releasing.",
      channelIds: [f.general.id],
      trust: "high" as const,
      createdByKind: "agent" as const,
    };
    const [one] = await f.db
      .insert(schema.contextItems)
      .values({ ...sharedSeed, scopeId: f.agent.id, agentId: f.agent.id })
      .returning();
    const [two] = await f.db
      .insert(schema.contextItems)
      .values({ ...sharedSeed, scopeId: ops.id, agentId: ops.id })
      .returning();
    const [oldSkill] = await f.db
      .insert(schema.skills)
      .values({
        orgId: f.org.id,
        slug: "old-agent-skill",
        name: "Old agent skill",
        description: "Made by an agent long ago.",
        body: "# Old",
        source: "agent",
        origin: "agent",
        ownerAgentId: f.agent.id,
        createdAt: new Date(now.getTime() - 31 * day),
      })
      .returning();
    if (!fleeting || !strong || !note || !one || !two || !oldSkill) throw new Error("seed failed");
    const first = await personRun("@dev list the models one");
    const second = await personRun("@dev list the models two");
    await recordContextUse(f.db, f.org.id, first.run.id, [note.id]);
    await recordContextUse(f.db, f.org.id, second.run.id, [note.id]);

    await updateOrgSettings(f.db, f.owner.id, f.org.id, { agentsLearn: false });
    const paused = await consolidateOrg(f.context, f.org.id, now);
    expect(paused).toMatchObject({ proposals: 0, skills: 0, shared: 0, skillsArchived: 0, expired: 0 });
    expect(
      await f.db.select().from(schema.contextProposals).where(eq(schema.contextProposals.orgId, f.org.id)),
    ).toEqual([]);
    const pausedItems = new Map((await items()).map((i) => [i.id, i]));
    expect(pausedItems.get(fleeting.id)?.status).toBe("active");
    expect(pausedItems.get(strong.id)?.proposedAt).toBeNull();
    expect(pausedItems.get(one.id)?.status).toBe("active");
    expect(pausedItems.get(two.id)?.status).toBe("active");
    expect(pausedItems.get(note.id)?.status).toBe("active");
    const [pausedSkill] = await f.db.select().from(schema.skills).where(eq(schema.skills.id, oldSkill.id));
    expect(pausedSkill?.deletedAt).toBeNull();
    expect(await f.db.select().from(schema.skills).where(eq(schema.skills.orgId, f.org.id))).toHaveLength(1);

    await updateOrgSettings(f.db, f.owner.id, f.org.id, { agentsLearn: true });
    const resumed = await consolidateOrg(f.context, f.org.id, now);
    expect(resumed).toMatchObject({ proposals: 1, skills: 1, shared: 1, skillsArchived: 1, expired: 1 });
    const resumedItems = new Map((await items()).map((i) => [i.id, i]));
    expect(resumedItems.get(fleeting.id)?.status).toBe("archived");
    expect(resumedItems.get(strong.id)?.proposedAt).not.toBeNull();
    const [shared] = await f.db
      .select()
      .from(schema.contextItems)
      .where(and(eq(schema.contextItems.orgId, f.org.id), eq(schema.contextItems.scopeType, "org")));
    expect(shared?.content).toBe("Check the changelog before releasing.");
    const [archivedSkill] = await f.db.select().from(schema.skills).where(eq(schema.skills.id, oldSkill.id));
    expect(archivedSkill?.deletedAt).not.toBeNull();
  });

  test("off leaves automatic memory proposals waiting out, while a person's asked change still applies", async () => {
    f = await setup();
    const [lesson] = await f.db
      .insert(schema.contextItems)
      .values({
        orgId: f.org.id,
        kind: "lesson",
        scopeType: "agent",
        scopeId: f.agent.id,
        agentId: f.agent.id,
        subjectKey: "deploy day",
        title: "Deploy on Tuesdays",
        content: "Deploy on Tuesdays.",
        channelIds: [f.general.id],
        trust: "high",
        verified: true,
        confidence: 0.9,
        recurrence: 3,
        createdByKind: "agent",
      })
      .returning();
    if (!lesson) throw new Error("no lesson");
    const memory = await proposeFromItem(f.context, lesson);
    if (!memory) throw new Error("not proposed");
    const asked = await proposeChange(
      { db: f.db, pubsub: f.pubsub, judge: f.context.judge },
      {
        orgId: f.org.id,
        agentId: f.agent.id,
        target: "org_context",
        change: "Always sign releases as Acme.",
        rationale: "The person asked for it.",
        requesterId: f.owner.id,
      },
    );
    const personProposal = asked.proposals[0];
    if (!personProposal) throw new Error("person proposal not created");

    await updateOrgSettings(f.db, f.owner.id, f.org.id, { agentsLearn: false });
    const failing = {
      ...f.context,
      gateway: {
        ...f.context.gateway,
        complete: async () => {
          throw new Error("the model should not be called");
        },
      },
    };
    expect(
      await settleProposals({ context: failing }, { orgId: f.org.id, ids: [memory.id], origin: "memory" }),
    ).toEqual({ applied: [], left: [memory.id] });
    const [left] = await f.db.select().from(schema.contextProposals).where(eq(schema.contextProposals.id, memory.id));
    expect(left?.status).toBe("rejected");
    expect(left?.reviewLocale).toBe("pt-BR");
    expect(left?.review).toBe(reviewLine("pt-BR", "learningOff"));
    expect((await getAgent(f.db, f.org.id, f.agent.id))?.instructions).toBe("Answer briefly.");
    expect((await items()).find((i) => i.id === lesson.id)?.status).toBe("active");

    expect(
      await settleProposals({ context: f.context }, { orgId: f.org.id, ids: [personProposal.id], origin: "asked" }),
    ).toEqual({ applied: [personProposal.id], left: [] });
    const [org] = await f.db.select().from(schema.organizations).where(eq(schema.organizations.id, f.org.id));
    expect(org?.context).toContain("Always sign releases as Acme.");
  });

  test("off leaves an agent's own pending skill change for whoever may make it to apply", async () => {
    f = await setup();
    const [skill] = await f.db
      .insert(schema.skills)
      .values({
        orgId: f.org.id,
        slug: "manifest",
        name: "manifest",
        description: "Keep the manifest close.",
        body: "# manifest\n1. Read it.",
        source: "manual",
        origin: "agent",
        ownerAgentId: f.agent.id,
      })
      .returning();
    if (!skill) throw new Error("no skill");
    const proposal = await proposeSkillChange(
      { db: f.db, pubsub: f.pubsub },
      { orgId: f.org.id, agentId: f.agent.id, skill, body: "# manifest\n1. Read it from the root.", origin: "agent" },
    );
    if (!proposal) throw new Error("not proposed");

    await updateOrgSettings(f.db, f.owner.id, f.org.id, { agentsLearn: false });
    expect(
      await settleProposals({ context: f.context }, { orgId: f.org.id, ids: [proposal.id], origin: "agent" }),
    ).toEqual({ applied: [], left: [proposal.id] });
    const [left] = await f.db.select().from(schema.contextProposals).where(eq(schema.contextProposals.id, proposal.id));
    expect([left?.status, left?.review]).toEqual(["rejected", reviewLine("pt-BR", "learningOff")]);
    const [view] = await listProposals(f.db, f.owner.id, f.org.id, { ids: [proposal.id] });
    expect([view?.status, view?.applicable]).toEqual(["rejected", true]);

    const applied = await decideProposal(f.db, f.owner.id, f.org.id, proposal.id, "accept", { pubsub: f.pubsub });
    expect(applied.status).toBe("accepted");
    expect((await f.db.select().from(schema.skills).where(eq(schema.skills.id, skill.id)))[0]?.body).toBe(
      "# manifest\n1. Read it from the root.",
    );
  });

  test("off hides save_how_to and refuses autonomous memory writes, keeping person-asked ones", async () => {
    f = await setup();
    const { run: trigger } = await personRun("@dev do it");
    const source = createContextToolSource(f.context);
    const before = await source.tools(toolCtx(trigger));
    expect(before.map((t) => t.name)).toEqual(
      expect.arrayContaining(["save_how_to", "remember", "update_memory", "forget"]),
    );
    const saveHowTo = before.find((t) => t.name === "save_how_to");
    if (!saveHowTo) throw new Error("no save_how_to");

    await updateOrgSettings(f.db, f.owner.id, f.org.id, { agentsLearn: false });
    const offered = (await source.tools(toolCtx(trigger))).map((t) => t.name);
    expect(offered).not.toContain("save_how_to");
    expect(offered).toEqual(expect.arrayContaining(["remember", "update_memory", "forget"]));
    const refusedSave = await saveHowTo.execute(
      {
        title: "List the models",
        key: "list models",
        how: "GET https://api.northwind.example/v1/models with the key.",
      },
      toolCtx(trigger),
    );
    expect(refusedSave.isError).toBe(true);
    expect(await items()).toEqual([]);

    const said = await invoke(trigger, "remember", {
      kind: "fact",
      title: "Deploy day",
      content: "We deploy on Tuesdays.",
      basis: "person_said",
    });
    expect(said.isError).toBeUndefined();
    const second = await personRun("@dev look around");
    const found = await invoke(second.run, "remember", {
      kind: "fact",
      title: "Deploy day",
      content: "We deploy on Wednesdays.",
      basis: "found",
    });
    expect(found.isError).toBe(true);
    const allAfterRemember = await items();
    expect(allAfterRemember.some((i) => i.content === "We deploy on Tuesdays.")).toBe(true);
    expect(allAfterRemember.some((i) => i.content === "We deploy on Wednesdays.")).toBe(false);

    const [note] = await f.db
      .insert(schema.contextItems)
      .values({
        orgId: f.org.id,
        kind: "note",
        scopeType: "agent",
        scopeId: f.agent.id,
        agentId: f.agent.id,
        subjectKey: "note",
        title: "Old note",
        content: "Old note.",
        channelIds: [f.general.id],
        trust: "low",
        verified: false,
        createdByKind: "agent",
      })
      .returning();
    if (!note) throw new Error("no note");
    const background = await personRun("@dev background work", true);
    const autoUpdate = await invoke(background.run, "update_memory", {
      item_id: note.id,
      content: "Changed by routine.",
    });
    expect(autoUpdate.isError).toBe(true);
    const autoForget = await invoke(background.run, "forget", { item_id: note.id });
    expect(autoForget.isError).toBe(true);
    const intact = (await items()).find((i) => i.id === note.id);
    expect([intact?.content, intact?.status]).toEqual(["Old note.", "active"]);

    const asked = await personRun("@dev change that note");
    const askedUpdate = await invoke(asked.run, "update_memory", { item_id: note.id, content: "Changed by Ana." });
    expect(askedUpdate.isError).toBeUndefined();
    const active = (await items()).find((i) => i.content === "Changed by Ana." && i.status === "active");
    if (!active) throw new Error("not updated");
    const askedForget = await invoke(asked.run, "forget", { item_id: active.id });
    expect(askedForget.isError).toBeUndefined();
    expect((await items()).find((i) => i.id === active.id)?.status).toBe("archived");
  });

  test("off refuses autonomous skill updates while a person's fix still applies", async () => {
    f = await setup();
    const [skill] = await f.db
      .insert(schema.skills)
      .values({
        orgId: f.org.id,
        slug: "mine",
        name: "mine",
        description: "mine",
        body: "# mine",
        source: "manual",
        origin: "agent",
        ownerAgentId: f.agent.id,
      })
      .returning();
    if (!skill) throw new Error("no skill");
    await f.db.insert(schema.agentSkills).values({ orgId: f.org.id, agentId: f.agent.id, skillId: skill.id });
    await updateOrgSettings(f.db, f.owner.id, f.org.id, { agentsLearn: false });

    const background = await personRun("@dev ship it", true);
    await invoke(background.run, "load_skill", { name: "mine" });
    await step(background.run, "load_skill", { name: "mine" }, "loaded");
    const auto = await invoke(background.run, "update_skill", { name: "mine", body: "# mine\n1. Auto step." });
    expect(auto.isError).toBe(true);
    expect((await f.db.select().from(schema.skills).where(eq(schema.skills.id, skill.id)))[0]?.body).toBe("# mine");

    const asked = await personRun("@dev fix the skill");
    await invoke(asked.run, "load_skill", { name: "mine" });
    await step(asked.run, "load_skill", { name: "mine" }, "loaded");
    const fixed = await invoke(asked.run, "update_skill", { name: "mine", body: "# mine\n1. Person fix." });
    expect(fixed.isError).toBeUndefined();
    expect(fixed.content).toContain("Updated mine");
    expect((await f.db.select().from(schema.skills).where(eq(schema.skills.id, skill.id)))[0]?.body).toBe(
      "# mine\n1. Person fix.",
    );
  });

  test("off records a refused approval as an outcome but does not write the lesson", async () => {
    f = await setup();
    const { run, msg } = await personRun("@dev send the report");
    const [approval] = await f.db
      .insert(schema.approvals)
      .values({
        orgId: f.org.id,
        runId: run.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: msg.id,
        toolUseId: "tu-1",
        tool: "send_email",
        scope: "send",
        params: {},
        actionHash: "h-1",
        title: "Send the report to billing",
        reason: "Send it only on Mondays.",
        status: "refused",
        expiresAt: new Date(Date.now() + 3600_000),
      })
      .returning();
    if (!approval) throw new Error("no approval");
    await updateOrgSettings(f.db, f.owner.id, f.org.id, { agentsLearn: false });
    expect(await learnFromRefusal({ db: f.db }, approval)).toBeNull();
    const outcomes = await f.db.select().from(schema.outcomes).where(eq(schema.outcomes.orgId, f.org.id));
    expect(outcomes.map((o) => o.kind)).toEqual(["approval_refused"]);
    expect(await items()).toEqual([]);
  });

  test("off removes the save-lessons clause from the prompt, for team and personal workspaces", async () => {
    f = await setup();
    const { run } = await personRun("@dev hello");
    const on = systemText(
      (await buildRunContext(f.db, run, f.agent, { maxMessages: 10, toolsAvailable: true })).system,
    );
    expect(on).toContain("save lessons (corrections, preferences, rules, a fact about the company, how-tos)");
    await updateOrgSettings(f.db, f.owner.id, f.org.id, { agentsLearn: false });
    const off = systemText(
      (await buildRunContext(f.db, run, f.agent, { maxMessages: 10, toolsAvailable: true })).system,
    );
    expect(off).not.toContain("save lessons");
    expect(off).not.toContain("a fact about the company, how-tos");
    expect(off).toContain("Internal changes you can undo need no permission.");
    expect(off).toContain("For lasting corrections from a person, fix the source now");
    expect(howYouWork("risky", false, false)).not.toContain("save lessons");
    expect(howYouWork("risky", true, false)).not.toContain("save lessons");
    expect(howYouWork("risky", true, true)).toContain("save lessons");
  });
});
