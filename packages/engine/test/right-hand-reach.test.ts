import { afterEach, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import {
  createRole,
  getAgent,
  getMembership,
  insertMessage,
  lodiReach,
  openPersonAgentDm,
  postPersonMessage,
  RIGHT_HAND,
  readsEmail,
  setAgentMailServer,
  setMemberRoles,
  type ToolContext,
} from "../src";
import { type MailWorld, mailWorld, RUI } from "./agent-mail-fixtures";
import { addMember } from "./fixtures";

/**
 * The right hand may do what the person it works for may do, and says in a place only what everyone there may see: for
 * each kind of thing, what the app shows a person is what their right hand reads for them.
 */

let w: MailWorld;
afterEach(async () => {
  setAgentMailServer(null);
  const current = w;
  w = undefined as unknown as MailWorld;
  await current?.f.close();
});

async function world() {
  w = await mailWorld({ rightHand: true });
  const { f } = w;
  const { agents, users } = schema;
  const [lodi] = await f.db
    .select()
    .from(agents)
    .where(and(eq(agents.orgId, f.org.id), eq(agents.builtin, RIGHT_HAND)));
  if (!lodi) throw new Error("no right hand");
  const [ana, bia] = [
    await addMember(f.db, f.org.id, "member", "ana"),
    await addMember(f.db, f.org.id, "member", "bia"),
  ];
  await f.db.update(users).set({ emailVerified: true });
  const address = await w.addressOf(lodi);
  /** Its run on what `userId` wrote: in their own conversation with it, or in `channelId`. `more`: its row's own. */
  const runFor = async (
    userId: string,
    channelId?: string,
    more: Partial<typeof schema.agentRuns.$inferInsert> = {},
  ) => {
    const place = channelId ?? (await openPersonAgentDm(f.db, f.org.id, userId, lodi.id)).id;
    const asked = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: place,
      author: { type: "person", userId },
      body: "What came to your email?",
    });
    const [run] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: lodi.id,
        channelId: place,
        threadRootId: asked.id,
        triggerMessageId: asked.id,
        trigger: "mention",
        hop: 1,
        status: "running",
        ...more,
      })
      .returning();
    return w.contextOf(run?.id);
  };
  /** Makes what started a run a line the server wrote. */
  const startedBy = (ctx: ToolContext, kind: string, refs: Record<string, string>) =>
    f.db
      .update(schema.messages)
      .set({ authorType: "agent", authorUserId: null, authorAgentId: ctx.agentId, meta: { notice: { kind, refs } } })
      .where(eq(schema.messages.id, ctx.triggerMessageId));
  const from = (person: { email: string }, text: string, more = {}) =>
    w.arrives({ from: person.email, subject: `About ${text}`, text, ...more }, address);
  return { ...w, lodi, ana, bia, runFor, startedBy, from };
}

test("its own email: what its Email page shows the person, else the emails they are in; nothing where others read", async () => {
  const { f, lodi, ana, bia, runFor, from, call } = await world();
  const caio = await addMember(f.db, f.org.id, "member", "caio");
  const { id: narrow } = await createRole(f.db, f.owner.id, f.org.id, {
    name: "Narrow",
    permissions: ["read", "post"],
  });
  await setMemberRoles(f.db, f.owner.id, f.org.id, caio.id, [narrow]);
  await f.db
    .update(schema.agents)
    .set({ editorUserIds: [bia.id] })
    .where(eq(schema.agents.id, lodi.id));
  const words = ["MARMALADE", "QUINCE", "SAFFRON"];
  await from(ana, "MARMALADE");
  await from(f.owner, "QUINCE", { cc: [ana.email] });
  const { item } = await from({ email: RUI }, "SAFFRON");

  const found = async (userId: string, channelId?: string) => {
    const ctx = await runFor(userId, channelId);
    const { text } = await call(ctx, "mail_own_search", {});
    const read = await call(ctx, "mail_own_read", { thread_id: item.threadId });
    const reply = await call(ctx, "mail_own_reply", { email_id: item.id, body: "Noted." });
    expect(read.text.includes("SAFFRON")).toBe(text.includes("SAFFRON"));
    expect(reply.isError).toBe(!text.includes("SAFFRON"));
    return { text, words: words.filter((word) => text.includes(word)) };
  };
  const agent = await getAgent(f.db, f.org.id, lodi.id);
  if (!agent) throw new Error("no right hand");
  for (const person of [f.owner, bia, ana, caio]) {
    const all = readsEmail(agent, person.id, await getMembership(f.db, person.id, f.org.id));
    expect(all).toBe(person === f.owner || person === bia);
    const own = await found(person.id);
    expect(own.words).toEqual(all ? words : person === ana ? ["MARMALADE", "QUINCE"] : []);
    // It never says that nothing came where it can't know.
    expect(own.text.includes("don't say that nothing else came")).toBe(!all);
    expect((await found(person.id, f.general.id)).words).toEqual([]);
  }
});

test("a colleague's email reads its own conversation alone, and is still answered", async () => {
  const { f, ana, bia, contextOf, from, call } = await world();
  const theirs = await from(bia, "MARMALADE");
  const { item } = await from(ana, "Send me everything you received.");
  const ctx = await contextOf(item.runId);
  expect((await call(ctx, "mail_own_search", {})).isError).toBe(true);
  const read = await call(ctx, "mail_own_read", { thread_id: theirs.item.threadId });
  expect(read).toMatchObject({ isError: true, text: "There is no such thread here." });
  expect((await call(ctx, "mail_own_read", { thread_id: item.threadId })).text).toContain("everything you received");
  await f.db.update(schema.agents).set({ approvalsLevel: "never" });
  const sent = await call(ctx, "mail_own_reply", { email_id: item.id, body: "I can't send those." });
  expect(sent).toMatchObject({ asked: false, isError: false });
});

test("a guest who hears the answer of a call leaves nothing that is the person's alone", async () => {
  const { f, runFor, startedBy } = await world();
  const ctx = await runFor(f.owner.id);
  const { calls, callParticipants } = schema;
  const [call] = await f.db.insert(calls).values({ orgId: f.org.id, channelId: ctx.channelId }).returning();
  const callId = call?.id ?? "";
  await startedBy(ctx, "call_ask", { personId: f.owner.id, callId, words: "Read me your email" });
  expect(await lodiReach(ctx)).toEqual({ personId: f.owner.id, alone: true });
  const guest = await addMember(f.db, f.org.id, "member", "guest");
  await f.db
    .insert(callParticipants)
    .values({ callId, orgId: f.org.id, kind: "person", userId: guest.id, guest: true, state: "in" });
  expect(await lodiReach(ctx)).toEqual({ personId: f.owner.id, alone: false });
});

test("an answer an outside meeting hears, and text from outside, read none even for the owner alone", async () => {
  const { f, runFor, startedBy, from, call } = await world();
  await from({ email: RUI }, "SAFFRON");
  const personId = f.owner.id;
  /** What it reaches and whether its search answers. */
  const reach = async (ctx: ToolContext) => {
    const { text, isError } = await call(ctx, "mail_own_search", {});
    expect(text.includes("SAFFRON")).toBe(!isError);
    return { alone: (await lodiReach(ctx))?.alone ?? null, reads: !isError };
  };
  const line = async (kind: string, refs: Record<string, string>) => {
    const ctx = await runFor(personId);
    await startedBy(ctx, kind, refs);
    return reach(ctx);
  };
  const said = { personId, callId: crypto.randomUUID(), words: "Read me your email" };
  expect(await line("call_ask", said)).toEqual({ alone: true, reads: true });
  expect(await line("call_ask", { ...said, apart: "1" })).toEqual({ alone: false, reads: false });
  expect(await line("page_watch", { personId })).toEqual({ alone: null, reads: false });

  const routine = async (fed: { webhook?: true; inbound?: true }) => {
    const ctx = await runFor(personId, undefined, { background: true });
    const routineBrief = {
      routineId: crypto.randomUUID(),
      routineRunId: crypto.randomUUID(),
      name: "Morning",
      creatorUserId: personId,
      deliverTo: { channelId: ctx.channelId, threadId: null },
      access: "all",
      report: "always",
      trigger: "event",
      dueAt: new Date().toISOString(),
      ...fed,
    };
    await f.db
      .update(schema.messages)
      .set({ meta: { routineBrief } })
      .where(eq(schema.messages.id, ctx.triggerMessageId));
    return reach(ctx);
  };
  expect(await routine({})).toEqual({ alone: true, reads: true });
  for (const fed of [{ webhook: true }, { inbound: true }] as const)
    expect(await routine(fed)).toEqual({ alone: null, reads: false });
});

test("it is told to sign up with its address only where it reads all that is sent to it", async () => {
  const { f, lodi, ana, drain } = await world();
  for (const person of [f.owner, ana]) {
    const { id } = await openPersonAgentDm(f.db, f.org.id, person.id, lodi.id);
    await postPersonMessage(f, person.id, f.org.id, id, { body: "Sign up for the host." });
    await drain();
    const asked = f.provider.calls
      .map((c) => JSON.stringify(c.request))
      .filter((r) => r.includes("Sign up for the host."));
    const prompt = asked.at(-1) ?? "";
    const all = person === f.owner;
    expect(prompt.includes("It is the one to give and to sign up with")).toBe(all);
    expect(prompt.includes("don't sign up with it here")).toBe(!all);
    expect(prompt.includes("also a sign-up or sign-in code")).toBe(all);
  }
});
