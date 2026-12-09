import { afterEach, describe, expect, test } from "bun:test";
import { and, asc, eq, schema } from "@agenteschat/db";
import {
  addAgentReaction,
  addChannelMember,
  addReaction,
  CHAT_LIMITS,
  CHAT_ROUTINE_JOB,
  type ChatMatchInput,
  type ChatTriggerFilter,
  chatMatches,
  createAgent,
  createChannel,
  createRoutine,
  DEFAULT_CHAT_FILTER,
  deleteRoutine,
  handleChatEvent,
  insertMessage,
  mergeChatEvents,
  normalizeChatFilter,
  previewChatTrigger,
  regexRefusal,
  updateRoutine,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { routineDeps } from "./routine-fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const filter = (over: Partial<ChatTriggerFilter> = {}): ChatTriggerFilter => ({
  ...DEFAULT_CHAT_FILTER,
  channelIds: ["00000000-0000-4000-8000-000000000001"],
  ...over,
});
const person = (over: Partial<ChatMatchInput> = {}): ChatMatchInput => ({
  authorType: "person",
  userId: "u1",
  agentId: null,
  hop: 0,
  text: "",
  ...over,
});
const OWN = "agent-own";

describe("regexRefusal", () => {
  test("plain patterns pass", () => {
    for (const ok of ["^deploy\\b", "(foo|bar)+", "\\d{3}-\\d{4}", "[a-z]+@example\\.com", "(ab)*c", "a+b+c*"]) {
      expect(regexRefusal(ok)).toBeNull();
    }
  });
  test("a repeat inside a repeat is refused", () => {
    for (const bad of ["(a+)+", "(\\w*)*", "(x{2,})+", "((a)+)+", "(?:a|b+)*", "(a+){2,}", "([a-z]+)*$"]) {
      expect(regexRefusal(bad)).toBe("unsafe");
    }
  });
  test("back-references are refused", () => {
    expect(regexRefusal("(a)\\1")).toBe("unsafe");
    expect(regexRefusal("(?<x>a)\\k<x>")).toBe("unsafe");
  });
  test("a character class with a + inside isn't a repeat", () => {
    expect(regexRefusal("([+*])+")).toBeNull();
  });
  test("too long and invalid", () => {
    expect(regexRefusal("a".repeat(CHAT_LIMITS.regexChars + 1))).toBe("too_long");
    expect(regexRefusal("(unclosed")).toBe("invalid");
  });
  test("normalizeChatFilter refuses them with their codes", () => {
    const codeOf = (regex: string) => {
      try {
        normalizeChatFilter(filter({ regex }), "chat.message");
        return null;
      } catch (e) {
        return (e as { code?: string }).code;
      }
    };
    expect(codeOf("(a+)+")).toBe("routine.chat_regex_unsafe");
    expect(codeOf("a".repeat(201))).toBe("routine.chat_regex_too_long");
    expect(codeOf("[")).toBe("routine.chat_regex_invalid");
    expect(codeOf("^ok")).toBeNull();
  });
});

describe("normalizeChatFilter", () => {
  test("channels are required and capped", () => {
    expect(() => normalizeChatFilter({ channelIds: [] }, "chat.message")).toThrow("Pick at least one channel");
    const many = Array.from({ length: 21 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    expect(() => normalizeChatFilter({ channelIds: many }, "chat.message")).toThrow("At most 20 channels");
  });
  test("a reaction needs an emoji and keeps no text filters", () => {
    expect(() => normalizeChatFilter(filter(), "chat.reaction")).toThrow("Pick at least one emoji");
    const saved = normalizeChatFilter(filter({ emojis: ["👍", "🚀"], contains: ["x"] }), "chat.reaction");
    expect(saved.emojis).toEqual(["+1", "🚀"]);
    expect(saved.contains).toEqual([]);
  });
  test("people by default", () => {
    expect(normalizeChatFilter(filter(), "chat.message").authors).toBe("person");
  });
});

describe("chatMatches", () => {
  test("never the routine's own agent", () => {
    const input = person({ authorType: "agent", userId: null, agentId: OWN });
    expect(chatMatches("chat.message", filter({ authors: "any" }), OWN, input)).toBe(false);
  });
  test("people only by default; agents when asked, below the hop limit", () => {
    const agent = person({ authorType: "agent", userId: null, agentId: "other", hop: 1 });
    expect(chatMatches("chat.message", filter(), OWN, person())).toBe(true);
    expect(chatMatches("chat.message", filter(), OWN, agent)).toBe(false);
    expect(chatMatches("chat.message", filter({ authors: "agent" }), OWN, agent)).toBe(true);
    expect(chatMatches("chat.message", filter({ authors: "agent" }), OWN, { ...agent, hop: 2 })).toBe(false);
    expect(chatMatches("chat.message", filter({ authors: "agent" }), OWN, person())).toBe(false);
    const app = person({ authorType: "app", userId: null });
    expect(chatMatches("chat.message", filter(), OWN, app)).toBe(false);
    expect(chatMatches("chat.message", filter({ authors: "app" }), OWN, app)).toBe(true);
    expect(chatMatches("chat.message", filter({ authors: "any" }), OWN, app)).toBe(true);
  });
  test("particular people", () => {
    expect(chatMatches("chat.message", filter({ people: ["u2"] }), OWN, person())).toBe(false);
    expect(chatMatches("chat.message", filter({ people: ["u1"] }), OWN, person())).toBe(true);
  });
  test("words, without case or accents, and how it starts", () => {
    const f1 = filter({ contains: ["urgente", "incidente"] });
    expect(chatMatches("chat.message", f1, OWN, person({ text: "Temos um INCIDENTE agora" }))).toBe(true);
    expect(chatMatches("chat.message", f1, OWN, person({ text: "É urgênte" }))).toBe(true);
    expect(chatMatches("chat.message", f1, OWN, person({ text: "tudo bem" }))).toBe(false);
    const f2 = filter({ startsWith: "/deploy" });
    expect(chatMatches("chat.message", f2, OWN, person({ text: "  /deploy web" }))).toBe(true);
    expect(chatMatches("chat.message", f2, OWN, person({ text: "please /deploy" }))).toBe(false);
  });
  test("a regular expression, over the first 4,000 characters", () => {
    const f1 = filter({ regex: "#\\d{3,}" });
    expect(chatMatches("chat.message", f1, OWN, person({ text: "see #1234" }))).toBe(true);
    expect(chatMatches("chat.message", f1, OWN, person({ text: `${"x".repeat(4_000)} #1234` }))).toBe(false);
    // One saved before a stricter check never runs.
    expect(chatMatches("chat.message", filter({ regex: "(a+)+" }), OWN, person({ text: "aaa" }))).toBe(false);
  });
  test("mentions: a person, an agent, a role, or its own agent", () => {
    const mentions = (over: Partial<ChatTriggerFilter["mentions"]>) =>
      filter({ mentions: { ...DEFAULT_CHAT_FILTER.mentions, ...over } });
    const said = person({ mentionedUserIds: ["u9"], mentionedAgentIds: [OWN], mentionedRoleIds: ["r1"] });
    expect(chatMatches("chat.message", mentions({ userIds: ["u9"] }), OWN, said)).toBe(true);
    expect(chatMatches("chat.message", mentions({ userIds: ["u8"] }), OWN, said)).toBe(false);
    expect(chatMatches("chat.message", mentions({ roleIds: ["r1"] }), OWN, said)).toBe(true);
    expect(chatMatches("chat.message", mentions({ ownAgent: true }), OWN, said)).toBe(true);
    expect(chatMatches("chat.message", mentions({ ownAgent: true }), OWN, person())).toBe(false);
  });
  test("reactions: the emoji, and whose message", () => {
    const f1 = filter({ emojis: ["+1", "🚀"] });
    expect(chatMatches("chat.reaction", f1, OWN, person({ emoji: "👍" }))).toBe(true);
    expect(chatMatches("chat.reaction", f1, OWN, person({ emoji: "🎉" }))).toBe(false);
    const own = filter({ emojis: ["🚀"], onMessagesOf: "own_agent" });
    expect(chatMatches("chat.reaction", own, OWN, person({ emoji: "🚀", messageAgentId: OWN }))).toBe(true);
    expect(chatMatches("chat.reaction", own, OWN, person({ emoji: "🚀", messageAgentId: "x" }))).toBe(false);
    // An agent's reaction only when asked.
    const agent = person({ authorType: "agent", userId: null, agentId: "other", emoji: "🚀" });
    expect(chatMatches("chat.reaction", f1, OWN, agent)).toBe(false);
    expect(chatMatches("chat.reaction", { ...f1, authors: "agent" }, OWN, agent)).toBe(true);
  });
});

test("a burst keeps its newest 10 events and the hour's wait", () => {
  let event: Record<string, unknown> = { type: "chat.message", summary: "m0", retryAt: "later" };
  for (let i = 1; i < 15; i++) event = mergeChatEvents(event, { type: "chat.message", summary: `m${i}` });
  expect((event.events as { summary: string }[]).map((e) => e.summary)).toEqual(
    Array.from({ length: 10 }, (_, i) => `m${i + 5}`),
  );
  expect(event.extra).toBe(5);
  expect(event.retryAt).toBe("later");
});

/** A chat routine of `@dev` that reports to its creator's DM. */
const chatRoutine = (event: "chat.message" | "chat.reaction", chat: Partial<ChatTriggerFilter>, creatorId?: string) =>
  createRoutine(routineDeps(f), creatorId ?? f.owner.id, f.org.id, {
    agentId: f.agent.id,
    prompt: "Resuma o que foi dito.",
    target: { type: "dm" },
    trigger: { type: "event", event, chat: { channelIds: [f.general.id], ...chat } },
  });

const runsOf = (routineId: string) =>
  f.db
    .select()
    .from(schema.routineRuns)
    .where(eq(schema.routineRuns.routineId, routineId))
    .orderBy(asc(schema.routineRuns.createdAt));

/** Runs every queued chat job as the worker would; returns how many routines they fired. */
async function drain() {
  const jobs = await f.db
    .select()
    .from(schema.outbox)
    .where(and(eq(schema.outbox.orgId, f.org.id), eq(schema.outbox.kind, CHAT_ROUTINE_JOB)));
  let fired = 0;
  for (const job of jobs) {
    fired += await handleChatEvent(f.db, f.org.id, job.payload);
    await f.db.delete(schema.outbox).where(eq(schema.outbox.id, job.id));
  }
  return fired;
}

type Who = { person: string } | { agent: string; runId?: string; hop?: number };
const say = (body: string, who: Who, extra: { meta?: Record<string, unknown>; threadId?: string } = {}) =>
  insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author:
      "person" in who
        ? { type: "person", userId: who.person }
        : who.runId
          ? { type: "agent", agentId: who.agent, runId: who.runId, hop: who.hop ?? 0 }
          : { type: "agent", agentId: who.agent, runId: null, hop: who.hop ?? 0, stretchId: null },
    body,
    ...extra,
  });

async function otherAgent() {
  const agent = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Atlas", handle: "atlas", role: "Analyst", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId: agent.id });
  return agent;
}

describe("firing", () => {
  test("a person's matching message starts a run with the message as outside data", async () => {
    f = await setup();
    const routine = await chatRoutine("chat.message", { contains: ["incidente"] });
    expect(routine.trigger).toMatchObject({
      type: "event",
      event: "chat.message",
      chat: { channelIds: [f.general.id] },
    });
    await say("tudo calmo", { person: f.owner.id });
    expect(await drain()).toBe(0);
    const posted = await say("Temos um incidente no checkout", { person: f.owner.id });
    expect(await drain()).toBe(1);
    const [run] = await runsOf(routine.id);
    expect(run?.trigger).toBe("event");
    expect(run?.event).toMatchObject({ type: "chat.message", messageId: posted.id, channel: { name: "general" } });
    // The same message never fires it twice.
    await f.db.insert(schema.outbox).values({
      orgId: f.org.id,
      kind: CHAT_ROUTINE_JOB,
      payload: { kind: "message", messageId: posted.id },
    });
    expect(await drain()).toBe(0);
  });

  test("a channel nobody watches queues no job", async () => {
    f = await setup();
    await say("olá", { person: f.owner.id });
    const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, CHAT_ROUTINE_JOB));
    expect(jobs).toHaveLength(0);
  });

  test("never the agent's own message, nor anything a routine wrote or started", async () => {
    f = await setup();
    const routine = await chatRoutine("chat.message", { authors: "any" });
    await say("eu mesmo", { agent: f.agent.id });
    expect(await drain()).toBe(0);
    // A routine's trigger written on a person's behalf, and a routine's own post.
    await say("brief", { person: f.owner.id }, { meta: { background: true } });
    const atlas = await otherAgent();
    await say("relatório", { agent: atlas.id }, { meta: { routine: { id: routine.id } } });
    expect(await drain()).toBe(0);
    // An agent's message in a chain a routine's background run started.
    const brief = await say("trabalho", { person: f.owner.id }, { meta: { background: true } });
    const [bg] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: atlas.id,
        channelId: f.general.id,
        threadRootId: brief.id,
        triggerMessageId: brief.id,
        trigger: "mention",
        hop: 0,
        background: true,
      })
      .returning();
    await say("feito", { agent: atlas.id, runId: bg?.id ?? "" });
    expect(await drain()).toBe(0);
    expect(await runsOf(routine.id)).toHaveLength(0);
  });

  test("other agents only when asked and below the hop limit", async () => {
    f = await setup();
    const people = await chatRoutine("chat.message", {});
    const atlas = await otherAgent();
    const posted = await say("oi", { agent: atlas.id });
    expect(await drain()).toBe(0);
    await updateRoutine(routineDeps(f), f.owner.id, f.org.id, people.id, {
      trigger: { type: "event", event: "chat.message", chat: { channelIds: [f.general.id], authors: "agent" } },
    });
    await f.db.insert(schema.outbox).values({
      orgId: f.org.id,
      kind: CHAT_ROUTINE_JOB,
      payload: { kind: "message", messageId: posted.id },
    });
    expect(await drain()).toBe(1);
    await say("de novo", { agent: atlas.id, hop: 2 });
    expect(await drain()).toBe(0);
  });

  test("a confidential thread never fires one", async () => {
    f = await setup();
    await chatRoutine("chat.message", {});
    const root = await say("raiz", { person: f.owner.id });
    await drain();
    await f.db
      .insert(schema.confidentialThreads)
      .values({ orgId: f.org.id, channelId: f.general.id, rootMessageId: root.id });
    await say("segredo", { person: f.owner.id }, { threadId: root.id });
    expect(await drain()).toBe(0);
  });

  test("a reaction fires its routine; an agent's only when asked", async () => {
    f = await setup();
    const routine = await chatRoutine("chat.reaction", { emojis: ["🚀"] });
    const posted = await say("lançamos", { person: f.owner.id });
    await drain();
    await addReaction(f.db, f.owner.id, f.org.id, posted.id, "🎉");
    expect(await drain()).toBe(0);
    await addReaction(f.db, f.owner.id, f.org.id, posted.id, "🚀");
    expect(await drain()).toBe(1);
    const atlas = await otherAgent();
    await addAgentReaction(f.db, { orgId: f.org.id, agentId: atlas.id, messageId: posted.id, reaction: "🚀" });
    expect(await drain()).toBe(0);
    expect(await runsOf(routine.id)).toHaveLength(1);
  });
});

describe("privacy", () => {
  test("only channels both its agent and its creator read; checked again when it fires", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
    // A channel the agent isn't in.
    const vendas = await createChannel(f.db, f.owner.id, f.org.id, { name: "vendas" });
    await expect(chatRoutine("chat.message", { channelIds: [vendas.id] })).rejects.toMatchObject({
      code: "routine.chat_channel_not_allowed",
    });
    // A private channel its creator only reads as an administrator.
    const secreto = await createChannel(f.db, bia.id, f.org.id, { name: "secreto", visibility: "private" });
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: secreto.id, agentId: f.agent.id });
    await expect(chatRoutine("chat.message", { channelIds: [secreto.id] })).rejects.toMatchObject({
      code: "routine.chat_channel_not_allowed",
    });
    // Never a DM.
    const [dm] = await f.db.select().from(schema.channels).where(eq(schema.channels.kind, "dm")).limit(1);
    if (dm) {
      await expect(chatRoutine("chat.message", { channelIds: [dm.id] })).rejects.toMatchObject({
        code: "routine.chat_channel_not_allowed",
      });
    }
    // Bia's routine on #general (she owns the agent) stops hearing it once she left.
    await f.db.update(schema.agents).set({ ownerUserId: bia.id }).where(eq(schema.agents.id, f.agent.id));
    const hers = await chatRoutine("chat.message", {}, bia.id);
    await f.db
      .delete(schema.channelMembers)
      .where(and(eq(schema.channelMembers.channelId, f.general.id), eq(schema.channelMembers.userId, bia.id)));
    await say("algo", { person: f.owner.id });
    expect(await drain()).toBe(0);
    expect(await runsOf(hers.id)).toHaveLength(0);
  });
});

describe("limits", () => {
  test("10 routines on a channel, and the watches go with a deleted routine", async () => {
    f = await setup();
    const made = [];
    for (let i = 0; i < CHAT_LIMITS.perChannel; i++) made.push(await chatRoutine("chat.message", {}));
    await expect(chatRoutine("chat.message", {})).rejects.toMatchObject({ code: "routine.chat_channel_full" });
    await deleteRoutine(routineDeps(f), f.owner.id, f.org.id, made[0]?.id ?? "");
    const watches = await f.db.select().from(schema.routineChatWatches);
    expect(watches).toHaveLength(CHAT_LIMITS.perChannel - 1);
    expect(await chatRoutine("chat.message", {})).toBeTruthy();
  });

  test("60 runs an hour: past it the next run waits for the hour", async () => {
    f = await setup();
    const routine = await chatRoutine("chat.message", {});
    const at = new Date(Date.now() - 30 * 60_000);
    await f.db.insert(schema.routineRuns).values(
      Array.from({ length: CHAT_LIMITS.runsPerHour }, (_, i) => ({
        orgId: f.org.id,
        routineId: routine.id,
        at: new Date(at.getTime() + i * 1000),
        createdAt: new Date(at.getTime() + i * 1000),
        trigger: "event",
        status: "reported",
        finishedAt: new Date(),
      })),
    );
    await say("mais um", { person: f.owner.id });
    expect(await drain()).toBe(1);
    expect(await runsOf(routine.id)).toHaveLength(CHAT_LIMITS.runsPerHour + 1);
    // Its job waits until an hour after the oldest of the hour's runs.
    const [job] = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "routine.run"));
    expect(job?.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 20 * 60_000);
  });
});

describe("preview", () => {
  test("counts last week's matches with the same filters", async () => {
    f = await setup();
    const atlas = await otherAgent();
    await say("deploy feito", { person: f.owner.id });
    await say("deploy de novo", { person: f.owner.id });
    await say("almoço?", { person: f.owner.id });
    await say("deploy pelo agente", { agent: atlas.id });
    await say("deploy do routine", { person: f.owner.id }, { meta: { background: true } });
    const old = await say("deploy antigo", { person: f.owner.id });
    await f.db
      .update(schema.messages)
      .set({ createdAt: new Date(Date.now() - 8 * 86_400_000) })
      .where(eq(schema.messages.id, old.id));
    const preview = (chat: Partial<ChatTriggerFilter>) =>
      previewChatTrigger(f.db, f.owner.id, f.org.id, {
        agentId: f.agent.id,
        event: "chat.message",
        filter: { channelIds: [f.general.id], ...chat },
      });
    expect(await preview({ contains: ["deploy"] })).toMatchObject({ count: 2, truncated: false });
    expect(await preview({ contains: ["deploy"], authors: "any" })).toMatchObject({ count: 3 });
  });

  test("refuses a channel the person doesn't read", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const secreto = await createChannel(f.db, f.owner.id, f.org.id, { name: "secreto", visibility: "private" });
    await expect(
      previewChatTrigger(f.db, bia.id, f.org.id, {
        agentId: f.agent.id,
        event: "chat.message",
        filter: { channelIds: [secreto.id] },
      }),
    ).rejects.toThrow();
  });
});
