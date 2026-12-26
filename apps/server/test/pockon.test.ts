import { afterEach, beforeEach, expect, test } from "bun:test";
import { verifyStandardWebhook } from "@agenteschat/adapters";
import { and, eq, schema, sql } from "@agenteschat/db";
import {
  askDecision,
  createLocalKeyWrapper,
  declineByAgent,
  deliverToPockon,
  getMissionRow,
  insertMessage,
  POCKON_DELIVERY_JOB,
  POCKON_MAX_BYTES,
  proposeSettings,
  publishApproval,
  queuePockonChoices,
} from "@agenteschat/engine";
import { type ModelRequest, ProviderError } from "@agenteschat/providers";
import { accentSky } from "@agenteschat/tokens/accent";
import { gradientOf } from "@agenteschat/ui/agent/engine";
import { connectApp } from "./ai-apps";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

/** A Pockon (ADR 0341): the person connects it, talks to an agent from the gadget and gets the answer there. */

const SECRET = `whsec_${Buffer.from("a secret of thirty-two bytes, ok").toString("base64")}`;
const URL = "https://pockon.example.com/api/events/one";
const GADGET = { id: "gadget-1", name: "Pocket" };

/** Asked for an agent it proposes one, "falha" breaks the turn, and anything else gets a word back. */
function reply(req: ModelRequest) {
  const last = JSON.stringify(req.messages.at(-1)?.content);
  if (last.includes("tool_result")) return { chunks: ["Propus a Ada no cartão."] };
  const reach = last.includes("me chame pelo gadget") ? true : last.includes("pare de me chamar") ? false : null;
  if (reach !== null) return { chunks: [], toolUses: [{ name: "call_me_on_pockon", input: { on: reach } }] };
  if (last.includes("abre uma votação")) {
    const input = { question: "Onde almoçamos?", options: ["Centro", "Praia", "Aqui"], closes_in_hours: 2 };
    return { chunks: [], toolUses: [{ name: "start_poll", input }] };
  }
  if (last.includes("falha")) throw new ProviderError("invalid request", false, 400);
  if (last.includes("pergunta qual")) {
    const input = {
      question: "Qual versão?",
      choices: ["A 2.4", "A 2.5"],
      why: "Achei duas versões prontas e só uma vai para a loja.",
    };
    return { chunks: [], toolUses: [{ name: "ask_user", input }] };
  }
  if (last.includes("três escolhas") && !last.includes("Para quem?")) {
    const options = (...labels: string[]) => labels.map((label, i) => ({ label, ...(i ? {} : { recommended: true }) }));
    const questions = [
      { question: "Para quem?", options: options("Time", "Empresa") },
      { question: "Quando?", options: options("Hoje", "Amanhã", "Segunda") },
    ];
    return { chunks: [], toolUses: [{ name: "ask_choices", input: { title: "Envio", questions } }] };
  }
  if ((last.includes("duas perguntas") || last.includes("card repetido")) && !last.includes("Que hora?")) {
    const card = (id: string, question: string) => ({
      id,
      name: "ask_choices",
      input: { title: "Agenda", questions: [{ question, options: [{ label: "Cedo" }, { label: "Tarde" }] }] },
    });
    const second = last.includes("card repetido") ? "Que hora?" : "Que dia?";
    return { chunks: [], toolUses: [card("one", "Que hora?"), card("two", second)] };
  }
  if (!last.includes("cria um agente")) return { chunks: ["Ok."] };
  const instructions = last.includes("enorme") ? "Ação útil. ".repeat(350) : "Desenha as telas.";
  const input = {
    name: "Ada",
    handle: "ada",
    role: "Designer",
    instructions,
    channels: ["general"],
    why: "Você pediu.",
  };
  return { chunks: [], toolUses: [{ name: "propose_agent", input }] };
}

let t: TestServer;
let orgId: string;
let agentId: string;
let userId: string;
let token: string;
let sent: { url: string; headers: Headers; body: string }[];
let status: number;

const ask = (data: unknown, bearer = token) => call("POST", { gadget: GADGET, data }, bearer);
const call = (method: string, body?: unknown, bearer = token) =>
  t.app.request("/api/pockon", {
    method,
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function connect(access: "read" | "write" | "manage") {
  const person = browser(t);
  await signUp(person, `${access}-${crypto.randomUUID().slice(0, 6)}@example.com`);
  ({ orgId, agentId } = await seedOrg(person));
  token = (await connectApp(t, person, orgId, { name: "Pockon", access, scope: "read write manage" })).access;
  const [grant] = await t.db.select().from(schema.appGrants).where(eq(schema.appGrants.orgId, orgId));
  userId = grant?.userId ?? "";
  expect((await call("PUT", { plugin: "chat", events: { url: URL, secret: SECRET } })).status).toBe(204);
  return person;
}

/** A stand-in for Pockon: keeps what it was sent. */
const pockon = (async (url: string, init: RequestInit) => {
  sent.push({ url, headers: new Headers(init.headers), body: String(init.body) });
  return new Response("{}", { status });
}) as unknown as typeof fetch;
const heard = () => sent.map((s) => JSON.parse(s.body));

/** Runs only the deliveries that wait, as the workers do. */
async function deliver() {
  const jobs = await t.db
    .select()
    .from(schema.outbox)
    .where(and(eq(schema.outbox.kind, POCKON_DELIVERY_JOB), eq(schema.outbox.orgId, orgId)));
  await t.db.delete(schema.outbox).where(eq(schema.outbox.kind, POCKON_DELIVERY_JOB));
  sent = [];
  const keyWrappers = [createLocalKeyWrapper(t.config.AGENTES_SECRET)];
  for (const job of jobs) await deliverToPockon({ db: t.db, keyWrappers, fetch: pockon }, orgId, job.payload);
  return heard();
}

/** The agent's whole turn, as the workers run it, and what the gadget heard of it. */
async function turn() {
  sent = [];
  await t.drain();
  return heard();
}

const dmOf = async (messageId: string) => {
  const [m] = await t.db.select().from(schema.messages).where(eq(schema.messages.id, messageId));
  return m?.channelId ?? "";
};
const answer = (channelId: string, body: string, meta: Record<string, unknown> = {}) =>
  insertMessage(t.db, {
    orgId,
    channelId,
    author: { type: "agent", agentId, runId: null, hop: 0, stretchId: null },
    body,
    meta,
  });
const say = async (text = "Oi") =>
  ((await (await ask({ op: "say", agent: agentId, text, key: crypto.randomUUID() })).json()) as { message: string })
    .message;

async function approval(channelId: string, params: Record<string, unknown>) {
  const [row] = await t.db
    .insert(schema.approvals)
    .values({
      orgId,
      agentId,
      channelId,
      threadRootId: crypto.randomUUID(),
      toolUseId: "tool-1",
      tool: "github_merge",
      scope: "github:pr.merge",
      params,
      actionHash: "hash",
      title: "Merge PR #42",
      expiresAt: new Date(Date.now() + 3600_000),
    })
    .returning();
  if (!row) throw new Error("no approval");
  await publishApproval({ db: t.db }, row, "approval.created");
  return row.id;
}

beforeEach(async () => {
  status = 202;
  sent = [];
  t = await createTestServer({
    reply,
    integrationFetch: pockon,
    env: { ALLOW_SIGNUP: "true" },
    resolveHost: async () => ["93.184.215.14"],
  });
});
afterEach(() => t.close());

test("what the person says from the gadget is answered on it, signed; what they say in the app is not", async () => {
  const person = await connect("write");
  const list = (await (await ask({ op: "agents" })).json()) as { agents: { id: string; role: string }[] };
  expect(list.agents).toContainEqual(expect.objectContaining({ id: agentId, role: expect.any(String) }));

  const dm = await dmOf(await say());
  await answer(dm, "Tudo certo por aqui.");
  expect(await deliver()).toEqual([
    {
      gadget: GADGET.id,
      data: { type: "reply", id: expect.any(String), agent: agentId, text: "Tudo certo por aqui.", more: false },
    },
  ]);
  expect(sent[0]?.url).toBe(URL);
  expect(verifyStandardWebhook(SECRET, sent[0]?.headers ?? new Headers(), sent[0]?.body ?? "")).toBe(true);

  const typed = await person(`/api/app/organizations/${orgId}/channels/${dm}/messages`, { json: { body: "E agora?" } });
  expect(typed.status).toBeLessThan(300);
  await answer(dm, "Agora só no app.");
  expect((await deliver()).map((e) => [e.data.type, e.data.status])).toEqual([["ended", "moved"]]);
});

test("who speaks is told by id and name, only to the person's own connection, so each agent can have a voice", async () => {
  await connect("read");
  const { agents } = (await (await ask({ op: "agents" })).json()) as { agents: { id: string; name: string }[] };
  const r = await call("GET");
  expect(await r.json()).toEqual({ speakers: agents.map(({ id, name }) => ({ id, name })) });
  expect(agents.length).toBeGreaterThan(0);
  expect((await call("GET", undefined, "nobody")).status).toBe(401);
});

test("a long answer is cut to what the gadget takes, and says so; the app's own notes never go", async () => {
  await connect("write");
  const dm = await dmOf(await say());
  await answer(dm, 'Ação "rápida" é útil. '.repeat(900));
  await answer(dm, "note to the agent", { notice: { kind: "x" } });
  const events = await deliver();
  expect(events).toHaveLength(1);
  expect(events[0].data.more).toBe(true);
  expect(new TextEncoder().encode(JSON.stringify(events[0].data)).length).toBeLessThanOrEqual(POCKON_MAX_BYTES);
});

test("a card that only the app decides says to open it, and a card that asks nothing stays there", async () => {
  await connect("manage");
  const dm = await dmOf(await say());
  await answer(dm, "Isto custa caro.", { actionCard: { kind: "autonomy_proposal", state: "pending" } });
  await answer(dm, "Connect an app", { actionCard: { kind: "connect_app" } });
  expect((await deliver()).map((e) => [e.data.type, e.data.text])).toEqual([["open_app", "Isto custa caro."]]);
});

test("an approval is decided on the gadget only when all of it was shown", async () => {
  await connect("manage");
  const dm = await dmOf(await say());
  const small = await approval(dm, { pr: 42, why: "The checks passed" });
  const [event] = await deliver();
  expect(event).toMatchObject({
    gadget: GADGET.id,
    key: `approval:${small}`,
    data: {
      type: "approval",
      id: small,
      title: "Merge PR #42",
      detail: "The checks passed",
      body: "pr: 42",
      decide: true,
    },
  });
  expect((await ask({ op: "decide", id: small, yes: true })).status).toBe(200);
  expect((await deliver()).map((e) => e.data)).toEqual([{ type: "decided", id: small, status: "approved" }]);
  expect((await ask({ op: "decide", id: small, yes: false })).status).toBe(409);

  const big = await approval(dm, { command: "echo ".repeat(400) });
  expect((await deliver())[0].data).toMatchObject({ id: big, body: "", decide: false });
  expect((await ask({ op: "decide", id: big, yes: true })).status).toBe(403);
  expect((await ask({ op: "decide", id: big, yes: false })).status).toBe(200);
});

test("'me chame pelo gadget' brings the agent to every gadget, until the person is back in the app or asks to stop", async () => {
  const person = await connect("manage");
  const dm = await dmOf(await say());
  const inApp = async (body: string) => {
    const r = await person(`/api/app/organizations/${orgId}/channels/${dm}/messages`, { json: { body } });
    expect(r.status).toBeLessThan(300);
    return turn();
  };
  const words = (list: { data: { type: string; text?: string } }[]) => list.filter((e) => e.data.type === "reply");
  await inApp("oi do computador");
  await answer(dm, "Isso fica no app.");
  expect(words(await deliver())).toEqual([]);

  await inApp("vou sair, me chame pelo gadget");
  await answer(dm, "O relatório chegou.");
  const told = words(await deliver()).at(-1);
  expect(told).toMatchObject({ data: { agent: agentId, text: "O relatório chegou." } });
  expect(told).not.toHaveProperty("gadget");
  await approval(dm, { summary: "Merge it" });
  expect((await deliver()).map((e) => e.data.type)).toEqual(["approval"]);

  // Back at the computer: nothing to turn off.
  await inApp("voltei");
  await answer(dm, "Bem-vinda de volta.");
  expect(words(await deliver())).toEqual([]);

  await inApp("me chame pelo gadget");
  await inApp("pare de me chamar lá");
  await answer(dm, "Fico no app.");
  expect(words(await deliver())).toEqual([]);
});

const cardOf = async () => (await deliver()).map((e) => e.data);

test("called on the gadget, the person also gets what waits for them in a channel, and never the words said there", async () => {
  const person = await connect("manage");
  const dm = await dmOf(await say());
  const { channels: c } = schema;
  const [room] = await t.db
    .select()
    .from(c)
    .where(and(eq(c.orgId, orgId), eq(c.name, "general")));
  const general = room?.id ?? "";
  await approval(general, { summary: "Merge it" });
  expect(await cardOf()).toEqual([]);
  await person(`/api/app/organizations/${orgId}/channels/${dm}/messages`, { json: { body: "me chame pelo gadget" } });
  await turn();
  await deliver(); // the rest of what was said in their own conversation
  await answer(general, "O resumo da semana.");
  await approval(general, { summary: "Deploy it" });
  expect((await cardOf()).map((d) => [d.type, d.body])).toEqual([["approval", "summary: Deploy it"]]);
});

test("an event is marked or refused on the gadget, with day, time and guests; one that repeats waits in the app", async () => {
  const person = await connect("manage");
  const dm = await dmOf(await say());
  const propose = async (more: Partial<typeof schema.calendarProposals.$inferInsert> = {}) => {
    const [p] = await t.db
      .insert(schema.calendarProposals)
      .values({
        orgId,
        agentId,
        requesterUserId: userId,
        channelId: dm,
        title: "Reunião de vendas",
        startAt: new Date("2031-03-12T15:00:00Z"),
        endAt: new Date("2031-03-12T16:00:00Z"),
        participants: [{ type: "person", id: userId }],
        ...more,
      })
      .returning();
    if (!p) throw new Error("no proposal");
    const m = await answer(dm, "Event proposal", { calendarProposalId: p.id, bodyCode: "calendar_proposal" });
    await t.db.update(schema.calendarProposals).set({ messageId: m.id }).where(eq(schema.calendarProposals.id, p.id));
    return { id: m.id, proposal: p.id };
  };
  const first = await propose({ location: "Sala 2", note: "Leve café.", description: "Metas do ano." });
  const [event] = await cardOf();
  expect(event).toMatchObject({
    type: "event",
    id: first.id,
    title: "Reunião de vendas",
    start: { d: 12, m: 3, weekday: 3 },
    place: "Sala 2",
    note: "Leve café.\nMetas do ano.",
    decide: true,
  });
  expect(event.with).toHaveLength(1);
  expect((await ask({ op: "card", id: first.id, yes: true })).status).toBe(200);
  const events = await t.db.select().from(schema.calendarEvents).where(eq(schema.calendarEvents.orgId, orgId));
  expect(events.map((e) => e.title)).toEqual(["Reunião de vendas"]);
  expect((await ask({ op: "card", id: first.id, yes: true })).status).toBe(404);
  expect((await cardOf()).map((d) => [d.type, d.id])).toEqual([["decided", first.id]]);

  // Dismissed in the app: the gadget lets it go.
  const second = await propose();
  await deliver();
  const path = `/api/app/organizations/${orgId}/calendar/proposals/${second.proposal}/dismiss`;
  expect((await person(path, { json: {} })).status).toBeLessThan(300);
  expect((await cardOf()).map((d) => [d.type, d.id])).toEqual([["decided", second.id]]);

  const weekly = await propose({ rule: { freq: "weekly" } });
  expect((await cardOf()).map((d) => d.type)).toEqual(["open_app"]);
  expect((await ask({ op: "card", id: weekly.id, yes: true })).status).toBe(403);
});

test("a vote is cast on the gadget once, by an option", async () => {
  await connect("write");
  await say("abre uma votação");
  const vote = (await turn()).map((e) => e.data).find((d) => d.type === "question");
  expect(vote).toMatchObject({
    questions: [{ text: "Onde almoçamos?", choices: ["Centro", "Praia", "Aqui"] }],
    vote: { voted: 0 },
  });
  expect((await ask({ op: "answer", id: vote.id, answers: [{ text: "tanto faz" }] })).status).toBe(400);
  const [poll] = await t.db.select().from(schema.artifacts).where(eq(schema.artifacts.orgId, orgId));
  if (!poll?.channelId) throw new Error("no poll");
  await deliver(); // what the agent said after its card
  await queuePockonChoices(t.db, { id: poll.id, orgId, channelId: poll.channelId }, "somebody-else");
  expect(await deliver()).toEqual([]);
  expect((await ask({ op: "answer", id: vote.id, answers: [{ text: "Praia." }] })).status).toBe(200);
  expect((await t.db.select().from(schema.pollVotes)).map((v) => [v.userId, v.option])).toEqual([[userId, 1]]);
  expect((await ask({ op: "answer", id: vote.id, answers: [{ pick: 0 }] })).status).toBe(404);
});

test("a mission's command and its decision are answered on the gadget by who decides there", async () => {
  await connect("manage");
  const dm = await dmOf(await say());
  const root = await answer(dm, "Começo a missão.");
  const [mission] = await t.db
    .insert(schema.missions)
    .values({
      orgId,
      threadRootId: root.id,
      channelId: dm,
      agentId,
      ownerId: userId,
      title: "Loja nova",
      goal: "Abrir a loja",
      status: "active",
      mainSessionId: crypto.randomUUID(),
    })
    .returning();
  if (!mission) throw new Error("no mission");
  await deliver();
  const prompt = crypto.randomUUID();
  const inThread = (body: string, meta: Record<string, unknown>) =>
    insertMessage(t.db, {
      orgId,
      channelId: dm,
      threadId: root.id,
      author: { type: "agent", agentId, runId: null, hop: 0, stretchId: null },
      body,
      meta,
    });
  await t.db.insert(schema.missionEvents).values({
    orgId,
    missionId: mission.id,
    kind: "command_prompt",
    data: { promptId: prompt, taskId: "t", tool: "Bash", command: "bun run deploy", rules: [] },
  });
  await inThread("Trabalhando nisso.", {});
  const run = await inThread("wants to run", { missionCommand: { id: prompt, missionId: mission.id } });
  expect(await cardOf()).toEqual([
    { type: "run", id: run.id, agent: agentId, title: "Loja nova", on: "", body: "bun run deploy", decide: true },
  ]);
  expect((await ask({ op: "card", id: run.id, yes: false })).status).toBe(200);
  const kinds = await t.db.select().from(schema.missionEvents).where(eq(schema.missionEvents.kind, "command_decided"));
  expect(kinds.map((k) => (k.data as { decision: string }).decision)).toEqual(["deny"]);
  expect((await cardOf()).map((d) => [d.type, d.id])).toEqual([["decided", run.id]]);

  const row = await getMissionRow(t.db, mission.id);
  const d = await askDecision({ db: t.db }, row as NonNullable<typeof row>, null, {
    question: "Qual pagamento?",
    options: ["Pix", "Cartão"],
    recommendation: "Pix",
    why: "Pix sai hoje.",
    blocking: true,
  });
  const [asked] = await cardOf();
  expect(asked).toMatchObject({
    type: "question",
    mission: "Loja nova",
    away: true,
    text: "Pix sai hoje.",
    questions: [{ text: "Qual pagamento?", choices: ["Pix", "Cartão"], suggested: 0 }],
  });
  expect((await ask({ op: "answer", id: asked.id, answers: [{ text: "Cartão" }] })).status).toBe(200);
  const [taken] = await t.db.select().from(schema.missionDecisions).where(eq(schema.missionDecisions.id, d.id));
  expect(taken).toMatchObject({ status: "taken", chosen: "Cartão", chosenBy: userId });
});

test("new settings are seen before and after, and changed or kept on the gadget", async () => {
  await connect("manage");
  const dm = await dmOf(await say());
  const propose = async (name: string, under = false) => {
    const { proposals } = await proposeSettings(
      { db: t.db },
      {
        orgId,
        agentId,
        targets: [{ agentId, lines: [{ field: "name", to: name }] }],
        rationale: "Você pediu.",
        requesterId: userId,
      },
    );
    const proposalIds = proposals.map((p) => p.id);
    expect(proposalIds).toHaveLength(1);
    if (under) {
      // As a tool that wants the person's word leaves it: one tap under the agent's own reply.
      for (const p of proposals) await declineByAgent({ db: t.db }, p, agentId, "Waits for you", null, undefined, true);
      const update = { action: "proposed", proposalId: proposalIds[0], proposalIds, requestedByUserId: userId };
      return answer(dm, "Preciso do seu OK.", { memoryUpdates: [update] });
    }
    const actionCard = { kind: "settings_proposal", forUserId: userId, proposalIds };
    return answer(dm, "I can change 1 setting.", { bodyCode: "settings_proposal", actionCard });
  };
  const nameNow = async () => (await t.db.select().from(schema.agents).where(eq(schema.agents.id, agentId)))[0]?.name;
  const was = await nameNow();
  const kept = await propose("Zé");
  const [card] = await cardOf();
  expect(card).toMatchObject({
    type: "settings",
    decide: true,
    changes: [{ who: was, field: "name", from: was, to: "Zé" }],
  });
  expect((await ask({ op: "card", id: kept.id, yes: false })).status).toBe(200);
  expect(await nameNow()).toBe(was);
  expect((await cardOf()).filter((d) => d.type === "decided").map((d) => d.id)).toEqual([kept.id]);
  const changed = await propose("Rita");
  expect((await ask({ op: "card", id: changed.id, yes: true })).status).toBe(200);
  expect(await nameNow()).toBe("Rita");

  await cardOf();
  const tapped = await propose("Lia", true);
  expect((await cardOf()).find((d) => d.id === tapped.id)).toMatchObject({
    type: "settings",
    decide: true,
    changes: [{ field: "name", from: "Rita", to: "Lia" }],
  });
  expect((await ask({ op: "card", id: tapped.id, yes: true })).status).toBe(200);
  expect(await nameNow()).toBe("Lia");
  expect((await ask({ op: "card", id: tapped.id, yes: true })).status).toBe(404);
  // A reply whose change was settled is only words again.
  const settled = await answer(dm, "Pronto.", { memoryUpdates: [{ proposalIds: [], requestedByUserId: userId }] });
  expect((await cardOf()).find((d) => d.id === settled.id)).toMatchObject({ type: "reply", text: "Pronto." });
});

test("a team is seen whole and created on the gadget", async () => {
  await connect("manage");
  const dm = await dmOf(await say());
  const one = (name: string) => ({
    name,
    handle: name.toLowerCase(),
    role: "Apoio",
    line: `${name} cuida disso.`,
    instructions: "Cuida disso.",
    appearance: null,
    channel: "",
    routines: [],
    firstTask: null,
  });
  const card = await answer(dm, "Proponho dois agentes.", {
    actionCard: {
      kind: "team_proposal",
      forUserId: userId,
      state: "pending",
      decidedByUserId: null,
      decidedAt: null,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      params: {
        lead: "Dois agentes para a loja.",
        agents: [one("Vital"), one("Nina")],
        newChannels: [],
        skills: [],
        weekly: null,
        approvals: "",
        invite: [],
      },
    },
  });
  const [team] = await cardOf();
  expect(team).toMatchObject({ type: "team", decide: true, agents: [{ name: "Vital" }, { name: "Nina" }] });
  expect((await ask({ op: "card", id: card.id, yes: true })).status).toBe(200);
  const { agents } = (await (await ask({ op: "agents" })).json()) as { agents: { name: string }[] };
  expect(agents.map((a) => a.name)).toEqual(expect.arrayContaining(["Vital", "Nina"]));
  expect((await ask({ op: "card", id: card.id, yes: false })).status).toBe(404);
});

test("the last words with an agent are read back: theirs, and the answer when there is one", async () => {
  await connect("write");
  const last = async (agent = agentId) => (await ask({ op: "last", agent })).json();
  expect(await last()).toEqual({ asked: "", text: "", more: false, at: null });
  const dm = await dmOf(await say("Como está o relatório?"));
  expect(await last()).toMatchObject({ asked: "Como está o relatório?", text: "", at: { in: 0 } });
  await answer(dm, "Está pronto.");
  await answer(dm, "internal", { notice: { kind: "x" } });
  expect(await last()).toMatchObject({ asked: "Como está o relatório?", text: "Está pronto." });
  await say("E as vendas?");
  expect(await last()).toMatchObject({ asked: "E as vendas?", text: "" });
  expect((await ask({ op: "last", agent: crypto.randomUUID() })).status).toBe(404);
});

test("a connection that only sends tasks approves nothing, and one that only reads says nothing", async () => {
  await connect("write");
  const dm = await dmOf(await say());
  const id = await approval(dm, { pr: 42 });
  expect((await deliver())[0].data.decide).toBe(false);
  expect((await ask({ op: "decide", id, yes: true })).status).toBe(403);
  await connect("read");
  expect((await ask({ op: "say", agent: agentId, text: "Oi", key: "1" })).status).toBe(403);
});

test("disconnecting, or Pockon saying that it is over, ends the events; ending the app's access ends everything", async () => {
  await connect("write");
  const dm = await dmOf(await say());
  await answer(dm, "um");
  status = 410;
  expect(await deliver()).toHaveLength(1);
  await answer(dm, "dois");
  expect(await deliver()).toEqual([]);

  status = 202;
  await call("PUT", { plugin: "chat", events: { url: URL, secret: SECRET } });
  await answer(dm, "três");
  expect(await deliver()).toHaveLength(1);
  expect((await call("DELETE")).status).toBe(204);
  await answer(dm, "quatro");
  expect(await deliver()).toEqual([]);

  await call("PUT", { plugin: "chat", events: { url: URL, secret: SECRET } });
  await t.db.update(schema.appGrants).set({ revokedAt: new Date() }).where(eq(schema.appGrants.userId, userId));
  await answer(dm, "cinco");
  expect(await deliver()).toEqual([]);
  expect((await call("DELETE", undefined, "aga_wrong")).status).toBe(401);
});

test("a proposed agent is seen whole and created on the gadget, or refused; one that does not fit waits in the app", async () => {
  await connect("manage");
  const proposed = async (text: string) => {
    await say(text);
    const events = await turn();
    return events.find((e) => e.data.type === "proposal");
  };
  const first = await proposed("cria um agente de design");
  expect(first).toMatchObject({
    gadget: GADGET.id,
    key: `proposal:${first.data.id}`,
    data: { name: "Ada", role: "Designer", instructions: "Desenha as telas.", decide: true },
  });
  expect(first.data.gets).toContainEqual({ kind: "channel", name: "#general" });
  const made = await ask({ op: "create", id: first.data.id, yes: true });
  expect(made.status).toBe(200);
  const { agents } = (await (await ask({ op: "agents" })).json()) as { agents: { id: string; name: string }[] };
  expect(agents).toContainEqual(expect.objectContaining({ name: "Ada" }));
  expect((await deliver()).map((e) => e.data)).toContainEqual({
    type: "decided",
    id: first.data.id,
    status: "created",
  });
  expect((await ask({ op: "create", id: first.data.id, yes: true })).status).toBe(409);

  await t.db.delete(schema.agents).where(eq(schema.agents.handle, "ada"));
  const big = await proposed("cria um agente enorme");
  expect(big.data).toMatchObject({ instructions: "", gets: [], decide: false });
  expect((await ask({ op: "create", id: big.data.id, yes: true })).status).toBe(403);
  expect((await ask({ op: "create", id: big.data.id, yes: false })).status).toBe(200);
});

test("a question is answered on the gadget by an option or in words, once, and one closed in the app leaves it", async () => {
  const person = await connect("write");
  const asks = async () => {
    await say("pergunta qual versão");
    return (await turn()).filter((e) => e.data.type !== "progress");
  };
  const [event, ...rest] = await asks();
  expect(rest).toEqual([]);
  const { id } = event.data;
  expect(event).toMatchObject({
    gadget: GADGET.id,
    key: `question:${id}`,
    data: {
      agent: agentId,
      text: "Achei duas versões prontas e só uma vai para a loja.",
      questions: [{ text: "Qual versão?", choices: ["A 2.4", "A 2.5"] }],
    },
  });
  expect((await ask({ op: "answer", id, answers: [{ pick: 2 }] })).status).toBe(400);
  expect((await ask({ op: "answer", id, answers: [{ pick: 0 }, { pick: 0 }] })).status).toBe(400);
  expect((await ask({ op: "answer", id, answers: [{ text: " " }] })).status).toBe(400);
  expect((await ask({ op: "answer", id, answers: [{ text: "a 2.5." }] })).status).toBe(200);
  const answered = async () => (await t.db.select().from(schema.agentQuestions)).map((q) => q.answer);
  expect(await answered()).toEqual(["A 2.5"]);
  expect((await turn()).map((e) => e.data)).toContainEqual({ type: "decided", id, status: "closed" });
  expect((await ask({ op: "answer", id, answers: [{ pick: 0 }] })).status).toBe(404);

  const [second] = await asks();
  expect((await ask({ op: "answer", id: second.data.id, answers: [{ text: "Nenhuma por enquanto" }] })).status).toBe(
    200,
  );
  expect(await answered()).toContain("Nenhuma por enquanto");
  await turn();

  const [third] = await asks();
  const [open] = await t.db.select().from(schema.agentQuestions).where(eq(schema.agentQuestions.status, "open"));
  const picked = await person(`/api/app/organizations/${orgId}/questions/${open?.id}/answer`, {
    json: { choice: "A 2.4" },
  });
  expect(picked.status).toBe(200);
  expect((await turn()).map((e) => e.data)).toContainEqual({ type: "decided", id: third.data.id, status: "closed" });
});

test("a card with several questions is answered whole, as the person's message, and its reply comes back", async () => {
  await connect("write");
  await say("três escolhas");
  const [event] = (await turn()).filter((e) => e.data.type !== "progress");
  expect(event.data).toMatchObject({
    type: "question",
    questions: [
      { text: "Para quem?", choices: ["Time", "Empresa"], suggested: 0 },
      { text: "Quando?", choices: ["Hoje", "Amanhã", "Segunda"], suggested: 0 },
    ],
  });
  const { id } = event.data;
  expect((await ask({ op: "answer", id, answers: [{ pick: 1 }] })).status).toBe(400);
  expect((await ask({ op: "answer", id, answers: [{ pick: 1 }, { text: "Na sexta" }] })).status).toBe(200);
  const said = await t.db.select().from(schema.messages).where(eq(schema.messages.authorUserId, userId));
  expect(said.map((m) => m.body)).toContain("Para quem? Empresa\nQuando? Na sexta");
  const after = (await turn()).map((e) => e.data);
  expect(after).toContainEqual({ type: "decided", id, status: "closed" });
  expect(after).toContainEqual(expect.objectContaining({ type: "reply", text: "Ok." }));
  expect((await ask({ op: "answer", id, answers: [{ pick: 0 }, { pick: 0 }] })).status).toBe(404);
  await connect("read");
  expect((await ask({ op: "answer", id, answers: [{ pick: 0 }] })).status).toBe(403);
});

test("a turn that stops with no words says so, and one that answered does not", async () => {
  await connect("write");
  await say("Oi");
  expect((await turn()).map((e) => e.data.type)).toEqual(["reply"]);
  await say("falha agora");
  const ended = (await turn()).filter((e) => e.data.type === "ended");
  expect(ended.at(-1)).toMatchObject({
    gadget: GADGET.id,
    data: { agent: agentId, status: "failed" },
  });
});

test("what is said to an agent that already waits is told as waiting, not left thinking", async () => {
  await connect("write");
  await say("Oi");
  // As if written in the app: only the second one makes the gadget the place of the conversation.
  await t.db.update(schema.messages).set({ meta: {} }).where(eq(schema.messages.authorUserId, userId));
  await t.db
    .update(schema.agentRuns)
    .set({ status: "waiting_input", transcript: { outage: { n: 1 } }, finishedAt: null })
    .where(eq(schema.agentRuns.agentId, agentId));
  const [run] = await t.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, agentId));
  // It said so when it began to wait, before the person's second message: that is not an answer to it.
  await insertMessage(t.db, {
    orgId,
    channelId: run?.channelId ?? "",
    author: { type: "agent", agentId, runId: run?.id ?? null, hop: 0, stretchId: null },
    body: "My AI provider isn't answering right now.",
  });
  await deliver();
  const second = await say("Ainda está aí?");
  // A real database keeps microseconds, which a date here drops.
  await t.db
    .update(schema.messages)
    .set({ createdAt: sql`${schema.messages.createdAt} + interval '400 microseconds'` })
    .where(eq(schema.messages.id, second));
  const told = (await deliver()).filter((e) => e.data.type === "ended");
  expect(told).toHaveLength(1);
  expect(told[0]).toMatchObject({
    gadget: GADGET.id,
    data: { agent: agentId, status: "waiting", code: "provider_outage" },
  });
});

test("two choice cards in one message are asked one after the other, and the same one posted twice is asked once", async () => {
  const person = await connect("write");
  for (const [text, more] of [
    ["duas perguntas", ["Que dia?"]],
    ["card repetido", []],
  ] as const) {
    await say(text);
    const [first] = (await turn()).filter((e) => e.data.type === "question");
    expect(first.data.questions[0].text).toBe("Que hora?");
    const { id } = first.data;
    expect((await ask({ op: "answer", id, answers: [{ pick: 1 }] })).status).toBe(200);
    const next = (await turn()).map((e) => e.data).filter((d) => d.id === id);
    expect(next.map((d) => d.questions?.[0].text ?? d.status)).toEqual(more.length ? [...more] : ["closed"]);
    if (more.length) expect((await ask({ op: "answer", id, answers: [{ pick: 0 }] })).status).toBe(200);
    await turn();
  }
  // Answered in the app, the gadget neither keeps the card nor goes on waiting for the answer, which comes there.
  await say("duas perguntas");
  const [event] = (await turn()).filter((e) => e.data.type === "question");
  const [m] = await t.db.select().from(schema.messages).where(eq(schema.messages.id, event.data.id));
  const card = (m?.meta as { artifacts?: { id: string }[] } | undefined)?.artifacts?.[0]?.id;
  const path = `/api/app/organizations/${orgId}/choices/${card}/answer`;
  expect((await person(path, { json: { picks: [0] } })).status).toBeLessThan(300);
  expect((await turn()).map((e) => [e.data.type, e.data.status])).toEqual(
    expect.arrayContaining([
      ["decided", "closed"],
      ["ended", "moved"],
    ]),
  );
});

test("a gadget that waits is let go when the person goes on in the app, once", async () => {
  const person = await connect("write");
  const dm = await dmOf(await say());
  await t.db.delete(schema.outbox).where(eq(schema.outbox.kind, POCKON_DELIVERY_JOB));
  const type = (body: string) => person(`/api/app/organizations/${orgId}/channels/${dm}/messages`, { json: { body } });
  await type("Deixa, sigo por aqui");
  expect(await deliver()).toEqual([
    expect.objectContaining({
      gadget: GADGET.id,
      data: { type: "ended", agent: agentId, status: "moved", code: null },
    }),
  ]);
  await type("Mais uma coisa");
  expect(await deliver()).toEqual([]);
});

test("the person stops the agent from the gadget, only in their own conversation", async () => {
  await connect("write");
  await say("pergunta qual versão");
  await turn();
  const runs = () => t.db.select({ status: schema.agentRuns.status }).from(schema.agentRuns);
  expect(await runs()).toEqual([{ status: "waiting_input" }]);
  const mine = token;
  const stranger = await connect("write");
  expect(stranger).toBeDefined();
  token = mine;
  expect((await ask({ op: "stop", agent: crypto.randomUUID() })).status).toBe(200);
  expect(await runs()).toEqual([{ status: "waiting_input" }]);
  const [own] = await t.db.select().from(schema.agentRuns);
  expect((await ask({ op: "stop", agent: own?.agentId })).status).toBe(200);
  expect(await runs()).toEqual([{ status: "canceled" }]);
  // The note the chat keeps of a stop is not an answer to read aloud.
  const after = (await turn()).map((e) => e.data.type);
  expect(after).toContain("ended");
  expect(after).not.toContain("reply");
  expect((await ask({ op: "stop", agent: own?.agentId })).status).toBe(200);
  await connect("read");
  expect((await ask({ op: "stop", agent: agentId })).status).toBe(403);
});

test("a new look is told to every gadget of the workspace, and the list has it", async () => {
  const person = await connect("write");
  const appearance = { color: "#ff8800", eyes: "happy", accessory: "crown" };
  const changed = await person(`/api/app/organizations/${orgId}/agents/${agentId}`, {
    method: "PATCH",
    json: { appearance },
  });
  expect(changed.status).toBe(200);
  expect(await deliver()).toEqual([{ key: "agents", ttl: 600, data: { type: "agents" } }]);
  let { agents } = (await (await ask({ op: "agents" })).json()) as { agents: { id: string; look: unknown }[] };
  const look = () => agents.find((a) => a.id === agentId)?.look;
  expect(look()).toEqual({ ...appearance, ends: gradientOf("#ff8800") });

  // The workspace's own color is the one of every agent that has none.
  await t.db.update(schema.agents).set({ appearance: { ...appearance, color: "sky" } });
  await person(`/api/app/organizations/${orgId}/accent`, { method: "PUT", json: { accent: "#7c3aed" } });
  expect(await deliver()).toEqual([{ key: "agents", ttl: 600, data: { type: "agents" } }]);
  ({ agents } = (await (await ask({ op: "agents" })).json()) as { agents: typeof agents });
  expect(look()).toEqual({ ...appearance, color: "sky", ends: accentSky("#7c3aed") });
});
