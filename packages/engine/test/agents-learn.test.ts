import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import { systemText } from "@agenteschat/providers";
import {
  addRunStep,
  afterTurnDone,
  consolidateOrg,
  createContextToolSource,
  decideProposal,
  enqueueIdleReflections,
  insertMessage,
  LEARNED_EXPIRE_DAYS,
  learnRun,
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
let learnOutput: { items: unknown[]; skill_fixes: unknown[] } = { items: [], skill_fixes: [] };

const setup = (options: Parameters<typeof baseSetup>[0] = {}) => {
  learnOutput = { items: [], skill_fixes: [] };
  return baseSetup({
    contextTools: true,
    skillTools: true,
    ...options,
    reply: withReview({ apply: true, why: "Done." }, (req, call) => {
      const system = systemText(req.system);
      if (system.includes("You keep the memory of an AI agent")) return { chunks: [JSON.stringify(learnOutput)] };
      if (system.includes("saved how-to notes into one reusable skill"))
        return {
          chunks: [JSON.stringify({ name: "northwind-api", description: "Calls Northwind.", body: "1. GET." })],
        };
      return typeof options.reply === "function" ? options.reply(req, call) : { chunks: ["ok"] };
    }),
  });
};

const setting = (agentsLearn: boolean) => updateOrgSettings(f.db, f.owner.id, f.org.id, { agentsLearn });
const items = () => f.db.select().from(schema.contextItems).where(eq(schema.contextItems.orgId, f.org.id));
const outbox = (kind: string) => f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, kind));
const chat = () => ({ orgId: f.org.id, agentId: f.agent.id, channelId: f.general.id });
const say = (body: string, more: Partial<typeof schema.messages.$inferInsert> = {}) =>
  insertMessage(f.db, { ...chat(), author: { type: "person", userId: f.owner.id }, body, ...more });
const ITEM = { kind: "note" as const, scopeType: "agent", title: "", content: "Item", createdByKind: "agent" };
const SKILL = { description: "Skill", body: "# Skill", source: "manual", origin: "agent" as const };
const RUN = { trigger: "mention" as const, hop: 1, status: "done" as const };

const addItem = async (values: Partial<typeof schema.contextItems.$inferInsert>) => {
  const [row] = await f.db
    .insert(schema.contextItems)
    .values({ ...ITEM, orgId: f.org.id, scopeId: f.agent.id, agentId: f.agent.id, ...values })
    .returning();
  if (!row) throw new Error("no item");
  return row;
};
const addSkill = async (values: Partial<typeof schema.skills.$inferInsert>) => {
  const [row] = await f.db
    .insert(schema.skills)
    .values({ ...SKILL, orgId: f.org.id, slug: "a", name: "a", ownerAgentId: f.agent.id, ...values })
    .returning();
  if (!row) throw new Error("no skill");
  return row;
};

async function personRun(body = "@dev do it", background = false) {
  const msg = await say(body);
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({ ...chat(), ...RUN, threadRootId: msg.id, triggerMessageId: msg.id, background })
    .returning();
  if (!run) throw new Error("no run");
  return { run, msg };
}

const toolCtx = (run: { id: string; triggerMessageId: string }): ToolContext => ({
  db: f.db,
  ...chat(),
  runId: run.id,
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

describe("agents learn on their own can be turned off (ADR 0120 addendum)", () => {
  test("off stops turn-end learning, reflection and the learn job; on resumes", async () => {
    f = await setup();
    f.context.reflect = { ...(f.context.reflect ?? {}), everyMessages: 2 };
    const root = await say("How is the launch?");
    await say("Almost ready.", { threadId: root.id });
    const reply = await say("Missing the page copy.", { threadId: root.id, meta: { talker: true } });
    const { run } = await personRun("@dev list the models");
    const howTo = await addItem({
      title: "List the models",
      subjectKey: "howto list models",
      content: "GET https://api.northwind.example/v1/models with the key.",
    });
    await addRunStep(f.db, run, "context", { memoryItems: [howTo.id] });
    await setting(false);
    const calls = f.provider.calls.length;
    expect(await afterTurnDone(f.context, run, { judged: true, signal: "method" })).toBe(false);
    expect((await learnRun(f.context, { orgId: f.org.id, runId: run.id })).skipped).toBe("learning_off");
    expect((await reflectThread(f.context, { orgId: f.org.id, threadRootId: root.id })).skipped).toBe("learning_off");
    expect(f.provider.calls.length).toBe(calls);
    expect(await enqueueIdleReflections(f.context, new Date(Date.now() + 3 * 3600_000))).toBe(0);
    await f.handlers?.["message.posted"]?.(
      { orgId: f.org.id, payload: { messageId: reply.id } } as unknown as OutboxJob,
      { finalAttempt: false },
    );
    expect([
      (await items()).find((i) => i.id === howTo.id)?.recurrence,
      await outbox("context.learn"),
      await outbox("context.reflect"),
    ]).toEqual([1, [], []]);

    await setting(true);
    expect(await afterTurnDone(f.context, run, { judged: true, signal: "method" })).toBe(true);
    expect(await outbox("context.learn")).toHaveLength(1);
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
    expect((await learnRun(f.context, { orgId: f.org.id, runId: run.id })).saved).toHaveLength(1);
    expect((await items()).some((i) => i.content === "We deploy on Tuesdays.")).toBe(true);
  });

  test("off pauses promotion and learned decay until it is back on", async () => {
    f = await setup();
    const now = new Date();
    const day = 86_400_000;
    const old = new Date(now.getTime() - (LEARNED_EXPIRE_DAYS + 1) * day);
    const fleeting = await addItem({
      kind: "lesson",
      content: "A one-off lesson.",
      trust: "low",
      verified: false,
      createdAt: old,
      updatedAt: old,
    });
    const note = await addItem({
      subjectKey: "howto list northwind models",
      title: "List the Northwind models",
      content: "GET https://api.northwind.example/v1/models with the key.",
      recurrence: 3,
      relevance: 1,
    });
    const oldSkill = await addSkill({
      slug: "old-agent-skill",
      name: "Old agent skill",
      source: "agent",
      createdAt: new Date(now.getTime() - 31 * day),
    });
    const first = await personRun("@dev list the models one");
    const second = await personRun("@dev list the models two");
    await recordContextUse(f.db, f.org.id, first.run.id, [note.id]);
    await recordContextUse(f.db, f.org.id, second.run.id, [note.id]);

    await setting(false);
    expect(await consolidateOrg(f.context, f.org.id, now)).toMatchObject({
      skills: 0,
      shared: 0,
      skillsArchived: 0,
      expired: 0,
    });
    expect((await items()).find((i) => i.id === fleeting.id)?.status).toBe("active");

    await setting(true);
    expect(await consolidateOrg(f.context, f.org.id, now)).toMatchObject({ skills: 1, skillsArchived: 1, expired: 1 });
    expect((await items()).find((i) => i.id === fleeting.id)?.status).toBe("archived");
    expect(
      (await f.db.select().from(schema.skills).where(eq(schema.skills.id, oldSkill.id)))[0]?.deletedAt,
    ).not.toBeNull();
  });

  test("off leaves automatic proposals out, while person-asked changes still apply", async () => {
    f = await setup();
    const lesson = await addItem({
      kind: "lesson",
      title: "Deploy on Tuesdays",
      content: "Deploy on Tuesdays.",
      confidence: 0.9,
      recurrence: 3,
    });
    const memory = await proposeFromItem(f.context, lesson);
    if (!memory) throw new Error("not proposed");
    const asked = await proposeChange(
      { db: f.db, pubsub: f.pubsub, judge: f.context.judge },
      {
        orgId: f.org.id,
        agentId: f.agent.id,
        target: "org_context",
        change: "Always sign releases as Acme.",
        rationale: "Asked.",
        requesterId: f.owner.id,
      },
    );
    const person = asked.proposals[0];
    if (!person) throw new Error("person proposal not created");
    const skill = await addSkill({ slug: "manifest", name: "manifest" });
    const own = await proposeSkillChange(
      { db: f.db, pubsub: f.pubsub },
      { orgId: f.org.id, agentId: f.agent.id, skill, body: "# manifest\n1. Read it from the root.", origin: "agent" },
    );
    if (!own) throw new Error("not proposed");

    await setting(false);
    const calls = f.provider.calls.length;
    expect(
      await settleProposals({ context: f.context }, { orgId: f.org.id, ids: [memory.id], origin: "memory" }),
    ).toEqual({ applied: [], left: [memory.id] });
    expect(await settleProposals({ context: f.context }, { orgId: f.org.id, ids: [own.id], origin: "agent" })).toEqual({
      applied: [],
      left: [own.id],
    });
    expect(f.provider.calls.length).toBe(calls);
    const rejected = await f.db
      .select()
      .from(schema.contextProposals)
      .where(and(eq(schema.contextProposals.orgId, f.org.id), eq(schema.contextProposals.status, "rejected")));
    expect(rejected.map((r) => [r.id, r.review])).toEqual([
      [memory.id, reviewLine("pt-BR", "learningOff")],
      [own.id, reviewLine("pt-BR", "learningOff")],
    ]);
    expect(
      await settleProposals({ context: f.context }, { orgId: f.org.id, ids: [person.id], origin: "asked" }),
    ).toEqual({ applied: [person.id], left: [] });
    expect(
      (await f.db.select().from(schema.organizations).where(eq(schema.organizations.id, f.org.id)))[0]?.context,
    ).toContain("Always sign releases as Acme.");
    expect((await decideProposal(f.db, f.owner.id, f.org.id, own.id, "accept", { pubsub: f.pubsub })).status).toBe(
      "accepted",
    );
    expect((await f.db.select().from(schema.skills).where(eq(schema.skills.id, skill.id)))[0]?.body).toBe(
      "# manifest\n1. Read it from the root.",
    );
  });

  test("off hides save_how_to and refuses automatic memory and skill writes, keeping person asks", async () => {
    f = await setup();
    const { run } = await personRun("@dev do it");
    const source = createContextToolSource(f.context);
    const saveHowTo = (await source.tools(toolCtx(run))).find((t) => t.name === "save_how_to");
    if (!saveHowTo) throw new Error("no save_how_to");
    await setting(false);
    expect((await source.tools(toolCtx(run))).map((t) => t.name)).not.toContain("save_how_to");
    expect(
      (
        await saveHowTo.execute(
          { title: "List models", key: "list models", how: "GET https://api.northwind.example/v1/models." },
          toolCtx(run),
        )
      ).isError,
    ).toBe(true);
    expect(await items()).toEqual([]);
    expect(
      (
        await invoke(run, "remember", {
          kind: "fact",
          title: "Deploy day",
          content: "We deploy on Tuesdays.",
          basis: "person_said",
        })
      ).isError,
    ).toBeUndefined();
    expect(
      (
        await invoke(run, "remember", {
          kind: "fact",
          title: "Deploy day",
          content: "We deploy on Wednesdays.",
          basis: "found",
        })
      ).isError,
    ).toBe(true);
    expect((await items()).some((i) => i.content === "We deploy on Wednesdays.")).toBe(false);

    const note = await addItem({
      kind: "note",
      title: "Old note",
      content: "Old note.",
      subjectKey: "note",
      trust: "low",
      verified: false,
    });
    const bg = await personRun("@dev background work", true);
    const asked = await personRun("@dev change that note");
    expect((await invoke(bg.run, "update_memory", { item_id: note.id, content: "Changed by routine." })).isError).toBe(
      true,
    );
    expect((await invoke(bg.run, "forget", { item_id: note.id })).isError).toBe(true);
    expect(
      (await invoke(asked.run, "update_memory", { item_id: note.id, content: "Changed by Ana." })).isError,
    ).toBeUndefined();
    const active = (await items()).find((i) => i.content === "Changed by Ana." && i.status === "active");
    if (!active) throw new Error("not updated");
    expect((await invoke(asked.run, "forget", { item_id: active.id })).isError).toBeUndefined();
    expect((await items()).find((i) => i.id === active.id)?.status).toBe("archived");

    const skill = await addSkill({ slug: "mine", name: "mine", description: "mine", body: "# mine" });
    await f.db.insert(schema.agentSkills).values({ orgId: f.org.id, agentId: f.agent.id, skillId: skill.id });
    await invoke(bg.run, "load_skill", { name: "mine" });
    await step(bg.run, "load_skill", { name: "mine" }, "loaded");
    expect((await invoke(bg.run, "update_skill", { name: "mine", body: "# mine\n1. Auto step." })).isError).toBe(true);
    await invoke(asked.run, "load_skill", { name: "mine" });
    await step(asked.run, "load_skill", { name: "mine" }, "loaded");
    expect(
      (await invoke(asked.run, "update_skill", { name: "mine", body: "# mine\n1. Person fix." })).isError,
    ).toBeUndefined();
    expect((await f.db.select().from(schema.skills).where(eq(schema.skills.id, skill.id)))[0]?.body).toBe(
      "# mine\n1. Person fix.",
    );
  });
});
