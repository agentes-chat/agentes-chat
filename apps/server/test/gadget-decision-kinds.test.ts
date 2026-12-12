import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION, type ServerFrame } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  answerChoices,
  askDecision,
  askToTalk,
  charmReach,
  confirmGadgetPairing,
  createCharmReachToolSource,
  createConversationArtifact,
  getChoices,
  getMissionRow,
  getPoll,
  insertMessage,
  listMissionCommands,
  listWaiting,
  notify,
  openPersonAgentDm,
  pollGadgetPairing,
  proposeDashboardAudience,
  proposeSettings,
  publishChannelEvent,
  setAgentAudience,
  setCharmReach,
  startGadgetPairing,
  startSessionTask,
} from "@agenteschat/engine";
import { createLogger } from "../src/logger";
import {
  commandRisk,
  createKindHandler,
  type KindsContext,
  kindsOfMessage,
  optionsFrame,
  settingsRisk,
  targetOf,
} from "../src/realtime/gadget-decision-kinds";
import { gadgetVia } from "../src/realtime/gadget-decisions";
import { createGadgetSockets, type GadgetSocketData } from "../src/realtime/gadgets";
import { browser, createTestServer, joinByInvitation, pairComputer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(async () => {
  const current = t;
  t = undefined as unknown as TestServer;
  await current?.close();
});

/** A paired Charm of the owner, with a socket factory and a workspace that has an agent. */
async function world() {
  t = await createTestServer();
  const b = browser(t);
  await signUp(b, "ana@example.com");
  const seeded = await seedOrg(b);
  const [user] = await t.db.select().from(schema.users).where(eq(schema.users.email, "ana@example.com"));
  if (!user) throw new Error("no user");
  const deps = { db: t.db, pubsub: t.adapters.pubsub, publicUrl: t.config.PUBLIC_URL };
  const started = await startGadgetPairing(deps, { model: "Test", firmware: "0.30.0" }, "203.0.113.50");
  await confirmGadgetPairing(deps, user.id, seeded.orgId, started.userCode);
  const [gadget] = await t.db.select().from(schema.gadgets);
  if (!gadget) throw new Error("no gadget");
  const { token } = (await pollGadgetPairing(
    { ...deps, now: () => new Date(Date.now() + 5_000) },
    started.deviceCode,
  )) as { token: string };
  const kindsExtras = {
    mission: { hub: t.engine.machineHub, publicUrl: t.config.PUBLIC_URL },
    artifacts: t.engine.artifacts,
    publicUrl: t.config.PUBLIC_URL,
    boards: { context: t.engine.context },
    sandbox: t.engine.sandbox,
    handoff: t.engine.browserLive?.handoffDeps,
  };
  /** The server's sockets, as a process starts them: `restart` makes new ones, with nothing kept in memory. */
  const boot = () =>
    createGadgetSockets({
      kinds: () => kindsExtras as never,
      db: t.db,
      pubsub: t.adapters.pubsub,
      voice: () => undefined,
      voiceOut: () => null,
      log: createLogger("error"),
    });
  let sockets = boot();
  const restart = () => {
    sockets = boot();
  };
  const charm = (features: string[]) => {
    const received: Record<string, unknown>[] = [];
    const ws = {
      data: { kind: "gadget", session: null } as GadgetSocketData,
      readyState: 1,
      send: (text: string) => void received.push(JSON.parse(text)),
      close: () => undefined,
    } as unknown as Parameters<typeof sockets.open>[0];
    sockets.open(ws);
    return {
      ws,
      received,
      hello: () => sockets.message(ws, JSON.stringify({ type: "hello", token, firmware: "0.30.0", features })),
      say: (frame: Record<string, unknown>) => sockets.message(ws, JSON.stringify(frame)),
      hear: (type: string) => received.filter((f) => f.type === type),
    };
  };
  const ctx: KindsContext = { db: t.db, pubsub: t.adapters.pubsub, userId: user.id, orgId: seeded.orgId, extras: {} };
  const api = (path: string, init?: Parameters<typeof b>[1]) =>
    b(`/api/app/organizations/${seeded.orgId}${path}`, init);
  const full: KindsContext = { ...ctx, extras: kindsExtras as never };
  /** "Call me on the Charm" on for an agent (ADR 0295), as its tool turns it on. */
  const callsHere = (agentId = seeded.agentId) =>
    setCharmReach(t.db, t.adapters.pubsub, { orgId: seeded.orgId, userId: user.id, agentId, on: true });
  /** The person says something to the agent in their DM, from this Charm or from the app, told to the channel. */
  const says = async (fromCharm: boolean, agentId = seeded.agentId) => {
    const dm = await openPersonAgentDm(t.db, seeded.orgId, user.id, agentId);
    const message = await insertMessage(t.db, {
      orgId: seeded.orgId,
      channelId: dm.id,
      author: { type: "person", userId: user.id },
      body: fromCharm ? "Falei pelo Charm" : "Escrevi no app",
      origin: fromCharm ? "surface" : "app",
      meta: fromCharm ? { via: gadgetVia(gadget.id), ownWords: true } : {},
    });
    await publishChannelEvent(t.adapters.pubsub, {
      type: "message.created",
      channelId: dm.id,
      messageId: message.id,
    } as never);
    return message;
  };
  return { ...seeded, user, gadget, charm, restart, ctx, full, api, owner: b, callsHere, says };
}

const asked = async (w: Awaited<ReturnType<typeof world>>, choices: string[] | null, extra: object = {}) => {
  const root = await insertMessage(t.db, {
    orgId: w.orgId,
    channelId: w.channelId,
    author: { type: "agent", agentId: w.agentId, runId: null, hop: 0, stretchId: null },
    body: "Pergunta",
  });
  const [run] = await t.db
    .insert(schema.agentRuns)
    .values({
      orgId: w.orgId,
      agentId: w.agentId,
      channelId: w.channelId,
      threadRootId: root.id,
      triggerMessageId: root.id,
      trigger: "mention",
      hop: 0,
      status: "waiting_input",
    })
    .returning();
  const [q] = await t.db
    .insert(schema.agentQuestions)
    .values({
      orgId: w.orgId,
      runId: run?.id ?? "",
      agentId: w.agentId,
      channelId: w.channelId,
      toolUseId: `tool-${crypto.randomUUID()}`,
      text: "Posso publicar a versão 2?",
      choices,
      expiresAt: new Date(Date.now() + 3600_000),
      ...extra,
    })
    .returning();
  if (!q) throw new Error("no question");
  return q;
};

const tellInbox = (w: Awaited<ReturnType<typeof world>>, questionId: string) =>
  notify(
    { db: t.db, pubsub: t.adapters.pubsub },
    {
      orgId: w.orgId,
      userIds: [w.user.id],
      kind: "agent_question",
      groupKey: `agent_question:${questionId}`,
      waiting: true,
      actor: { type: "agent", id: w.agentId },
      source: { channelId: w.channelId, questionId },
      latest: { text: "Posso publicar a versão 2?" },
    },
  );

test("a question with choices that waits on the person reaches a Charm that announced decisions2 while they asked to be called there, and its choice answers it", async () => {
  const w = await world();
  // Asked outside a conversation held from the Charm: it comes because the person asked to be called there.
  await w.callsHere();
  const q = await asked(w, ["Sim", "Ainda não"]);
  const charm = w.charm(["decisions2"]);
  await charm.hello();
  await tellInbox(w, q.id);
  await Bun.sleep(100);
  expect(charm.hear("decision")).toMatchObject([
    {
      kind: "question",
      id: q.id,
      agentId: w.agentId,
      options: ["Sim", "Ainda não"],
      title: "Posso publicar a versão 2?",
    },
  ]);
  // The firmware never gets what is the server's alone.
  expect(JSON.stringify(charm.received)).not.toContain("target");

  // A choice outside the options is not taken; a yes with no choice either.
  await charm.say({ type: "decide", id: q.id, choice: 7 });
  await charm.say({ type: "decide", id: q.id, answer: "yes" });
  expect((await t.db.select().from(schema.agentQuestions).where(eq(schema.agentQuestions.id, q.id)))[0]?.status).toBe(
    "open",
  );

  await charm.say({ type: "decide", id: q.id, choice: 1 });
  const [row] = await t.db.select().from(schema.agentQuestions).where(eq(schema.agentQuestions.id, q.id));
  expect(row).toMatchObject({ status: "answered", answer: "Ainda não", answeredByUserId: w.user.id });
  expect(charm.hear("decided").at(-1)).toMatchObject({ id: q.id, ok: true, text: "Respondido" });
});

test("a firmware without decisions2 is told nothing new; a question in words, or a location, tells why it is the app's", async () => {
  const w = await world();
  // Asked outside a conversation held from the Charm: it comes because the person asked to be called there.
  await w.callsHere();
  const q = await asked(w, ["Sim", "Não"]);
  const old = w.charm([]);
  await old.hello();
  await tellInbox(w, q.id);
  const plain = await asked(w, null, { toolUseId: "plain" });
  const place = await asked(w, ["Aqui", "Ali"], { toolUseId: "place", kind: "location" });
  const fresh = w.charm(["decisions2"]);
  await fresh.hello();
  await tellInbox(w, plain.id);
  await tellInbox(w, place.id);
  await Bun.sleep(100);
  expect(old.hear("decision")).toEqual([]);
  const heard = fresh.hear("decision");
  expect(heard.map((d) => d.id)).toEqual([q.id, plain.id, place.id]);
  // Words are typed in the app: the Charm says so, with no buttons to answer it.
  expect(heard[1]).toMatchObject({
    kind: "question",
    mode: "open_app",
    why_app: "Pede uma resposta escrita: responda no app",
  });
  expect(heard[1]?.options).toBeUndefined();
  // A location is shared from the app; here it can only be declined.
  expect(heard[2]).toMatchObject({ kind: "notice", title: "Pede sua localização", mode: "refuse_only", no: "Recusar" });
  expect(String(heard[2]?.why_app)).toContain("no app");
  expect(heard[2]?.options).toBeUndefined();
});

test("a location asked of the person: a yes from the Charm shares nothing, Recusar declines it as the app's Decline does", async () => {
  const w = await world();
  // Asked outside a conversation held from the Charm: it comes because the person asked to be called there.
  await w.callsHere();
  const place = await asked(w, null, { kind: "location", requestedForUserId: w.user.id });
  const charm = w.charm(["decisions2"]);
  await charm.hello();
  await tellInbox(w, place.id);
  await Bun.sleep(100);
  expect(charm.hear("decision")).toMatchObject([{ id: place.id, kind: "notice", mode: "refuse_only" }]);
  await charm.say({ type: "decide", id: place.id, answer: "yes" });
  const status = async () =>
    (await t.db.select().from(schema.agentQuestions).where(eq(schema.agentQuestions.id, place.id)))[0]?.status;
  expect(await status()).toBe("open");
  await charm.say({ type: "decide", id: place.id, answer: "no" });
  expect(await status()).toBe("dismissed");
  expect(charm.hear("decided").at(-1)).toMatchObject({ id: place.id, ok: true, text: "Recusado" });
});

test("when the person answers in the app, the decision leaves the Charm", async () => {
  const w = await world();
  // Asked outside a conversation held from the Charm: it comes because the person asked to be called there.
  await w.callsHere();
  const q = await asked(w, ["Sim", "Não"]);
  const charm = w.charm(["decisions2"]);
  await charm.hello();
  expect(charm.hear("decision")).toHaveLength(0);
  await tellInbox(w, q.id);
  await Bun.sleep(100);
  expect(charm.hear("decision")).toHaveLength(1);
  const { answerQuestion, resolveQuestionNotifications } = await import("@agenteschat/engine");
  await answerQuestion({ db: t.db, pubsub: t.adapters.pubsub }, w.user.id, w.orgId, q.id, { choice: "Sim" });
  void resolveQuestionNotifications;
  await Bun.sleep(700);
  expect(charm.hear("decided").at(-1)).toMatchObject({ id: q.id, ok: true });
});

test("on connecting, only the newest few waiting rows of the last day are sent again, once each", async () => {
  const w = await world();
  // Asked outside a conversation held from the Charm: it comes because the person asked to be called there.
  await w.callsHere();
  const made: string[] = [];
  for (let i = 0; i < 6; i++) {
    const q = await asked(w, ["Sim", "Não"], { toolUseId: `t${i}` });
    await tellInbox(w, q.id);
    made.push(q.id);
  }
  const charm = w.charm(["decisions2"]);
  await charm.hello();
  await Bun.sleep(100);
  const ids = charm.hear("decision").map((d) => d.id);
  expect(ids).toHaveLength(4);
  expect(new Set(ids).size).toBe(4);
  expect(ids.every((id) => made.slice(2).includes(String(id)))).toBe(true);
});

test("a calendar proposal shows its title, day, hour and people, and Confirmar creates the event as the person", async () => {
  const w = await world();
  const start = new Date(Date.now() + 2 * 86_400_000);
  const [p] = await t.db
    .insert(schema.calendarProposals)
    .values({
      orgId: w.orgId,
      agentId: w.agentId,
      requesterUserId: w.user.id,
      channelId: w.channelId,
      title: "Revisão do plano",
      startAt: start,
      endAt: new Date(start.getTime() + 3600_000),
      participants: [{ type: "agent", id: w.agentId }],
    })
    .returning();
  if (!p) throw new Error("no proposal");
  const [d] = await kindsOfMessage(w.ctx, {
    id: crypto.randomUUID(),
    authorAgentId: w.agentId,
    meta: { calendarProposalId: p.id },
  });
  expect(d).toMatchObject({ kind: "calendar", title: "Marcar na agenda?", yes: "Confirmar", no: "Dispensar" });
  expect(d?.lines?.[0]).toBe("Revisão do plano");
  expect(d?.lines).toHaveLength(4);
  expect(d?.lines?.[3]).toContain("Dev");
  expect(d?.lines?.every((l) => l.length <= 60)).toBe(true);
  if (!d) return;
  const handler = createKindHandler(
    (call) => ({ ...w.ctx, userId: call.gadget.userId, orgId: call.gadget.orgId }),
    () => ({}),
  );
  const text = await handler(
    { db: t.db, pubsub: t.adapters.pubsub, gadget: w.gadget as never, decideApproval: undefined as never },
    d,
    { yes: true },
  );
  expect(text).toBe("Marcado");
  const [done] = await t.db.select().from(schema.calendarProposals).where(eq(schema.calendarProposals.id, p.id));
  expect(done).toMatchObject({ status: "confirmed" });
  expect(done?.eventId).toBeTruthy();
  // Decided: it is no longer a decision.
  expect(
    await kindsOfMessage(w.ctx, { id: "m", authorAgentId: w.agentId, meta: { calendarProposalId: p.id } }),
  ).toEqual([]);
});

test("a calendar proposal of someone else is not the Charm's person's to decide", async () => {
  const w = await world();
  const [p] = await t.db
    .insert(schema.calendarProposals)
    .values({
      orgId: w.orgId,
      agentId: w.agentId,
      requesterUserId: "someone-else",
      channelId: w.channelId,
      title: "x",
      startAt: new Date(Date.now() + 1000),
      endAt: new Date(Date.now() + 2000),
    })
    .returning();
  expect(
    await kindsOfMessage(w.ctx, { id: "m", authorAgentId: w.agentId, meta: { calendarProposalId: p?.id } }),
  ).toEqual([]);
});

test("a settings card lists its changes, and a yes applies each row as the person, a no refuses it", async () => {
  const w = await world();
  const { proposals } = await proposeSettings(
    { db: t.db },
    {
      orgId: w.orgId,
      agentId: w.agentId,
      targets: [{ agentId: w.agentId, lines: [{ field: "name", to: "Dev Dois" }] }],
      rationale: "Pediram um nome melhor",
      requesterId: w.user.id,
    },
  );
  const ids = proposals.map((p) => p.id);
  expect(ids.length).toBeGreaterThan(0);
  const meta = { actionCard: { kind: "settings_proposal", forUserId: w.user.id, proposalIds: ids } };
  const [d] = await kindsOfMessage(w.ctx, { id: crypto.randomUUID(), authorAgentId: w.agentId, meta });
  expect(d).toMatchObject({
    kind: "settings",
    title: "Mudar Dev?",
    yes: "Aplicar",
    no: "Recusar",
    detail: "Pediram um nome melhor",
  });
  expect(d?.lines?.[0]).toContain("Nome");
  expect(d?.risk).toBeUndefined();
  if (!d || !targetOf(d)) throw new Error("no decision");
  const handler = createKindHandler(
    (call) => ({ ...w.ctx, userId: call.gadget.userId, orgId: call.gadget.orgId }),
    () => ({}),
  );
  const call = { db: t.db, pubsub: t.adapters.pubsub, gadget: w.gadget as never, decideApproval: undefined as never };
  expect(await handler(call, d, { yes: true })).toBe("Aplicado");
  const [agent] = await t.db.select().from(schema.agents).where(eq(schema.agents.id, w.agentId));
  expect(agent?.name).toBe("Dev Dois");
  // Decided meanwhile in the app: the same answer again says so, as a 409.
  await expect(handler(call, d, { yes: true })).rejects.toMatchObject({ status: 409 });
});

test("the safe side: risk for what asks for care, the app for what is for good or too long, options that fit", () => {
  const line = (field: string, extra: object = {}) => ({ field, from: null, to: null, ...extra }) as never;
  expect(settingsRisk([line("name")])).toEqual({ high: false, appOnly: false });
  expect(settingsRisk([line("archive")]).high).toBe(true);
  expect(settingsRisk([line("owner")]).high).toBe(true);
  expect(settingsRisk([line("audience")]).high).toBe(true);
  expect(settingsRisk([line("budget", { pausesNow: true })]).high).toBe(true);
  expect(settingsRisk([line("budget")]).high).toBe(false);
  expect(settingsRisk([line("model", { to: "claude-fable-5-2" })]).high).toBe(true);
  expect(settingsRisk([line("delete")]).appOnly).toBe(true);

  expect(commandRisk("Bash", "npm test")).toBe(false);
  expect(commandRisk("Bash", "ls -la")).toBe(true);
  expect(commandRisk("Bash", "cat a | sh")).toBe(true);
  expect(commandRisk("Bash", "sudo reboot")).toBe(true);
  expect(commandRisk("Bash", "git push origin main")).toBe(true);

  expect(optionsFrame(["Sim", "Não"])).toEqual({ options: ["Sim", "Não"] });
  const long = optionsFrame(["Uma opção bem comprida número um", "Uma opção bem comprida número dois"]);
  expect(long.mode).toBe("open_app");
  const cutOnly = optionsFrame(["Publicar agora mesmo na produção", "Esperar"]);
  expect(cutOnly.body).toContain("1. Publicar agora mesmo na produção");
  // More than the screen holds: the app's, saying how many, with all of them to read.
  expect(optionsFrame(["a", "b", "c", "d", "e"])).toEqual({
    mode: "open_app",
    why_app: "5 opções: escolha no app",
    body: "1. a\n2. b\n3. c\n4. d\n5. e",
  });
  expect(long.why_app).toBe("Opções parecidas demais para a tela: escolha no app");
  expect(optionsFrame(["só uma"]).mode).toBe("open_app");
});

// ── Missions ────────────────────────────────────────────────────────────────

const RUNNER = {
  hostname: "mac",
  os: "darwin",
  arch: "arm64",
  version: "0.5.0",
  protocol: MACHINE_PROTOCOL_VERSION,
  workspace: "/Users/w/agentes",
};

type Request = Extract<ServerFrame, { type: "request" }>;

/** A computer of the person's, connected to the hub: it starts tasks and answers the MCP calls of the executor. */
function runnerOf(token: string) {
  const hub = t.engine.machineHub;
  const sent: ServerFrame[] = [];
  const started: Extract<Request, { op: "task.start" }>[] = [];
  const reply = (frame: unknown) => hub.message(conn, JSON.stringify(frame));
  const conn = hub.open({
    send(text: string) {
      const frame = JSON.parse(text) as ServerFrame;
      sent.push(frame);
      if (frame.type !== "request") return;
      setTimeout(() => {
        const ok = (data: unknown) => void reply({ type: "result", id: frame.id, ok: true, data });
        if (frame.op === "task.start") {
          started.push(frame);
          return ok({
            taskId: frame.taskId,
            pid: 7,
            startedAt: new Date().toISOString(),
            cwd: "",
            command: "claude -p",
          });
        }
        if (frame.op === "brain.turn") {
          const final = { type: "done", text: "ok", session: { id: frame.session.id } };
          return void reply({ type: "brain.done", runId: frame.runId }).then(() => ok({ runId: frame.runId, final }));
        }
        if (frame.op === "read") return ok({ base64: null, size: 0 });
        return ok({ size: 0 });
      }, 1);
    },
    close() {},
  });
  let calls = 0;
  return {
    started,
    hello: () => reply({ type: "hello", token, ...RUNNER, exec: true }),
    /** The executor of a task asks for a permission, as Claude Code does. */
    async prompt(taskId: string, tool: string, command: string) {
      const callId = `call-${++calls}`;
      await reply({
        type: "mcp.call",
        callId,
        taskId,
        tool: "permission_prompt",
        args: { tool_name: tool, input: { command } },
      });
      for (let i = 0; i < 400; i++) {
        const found = sent.find((f) => f.type === "mcp.result" && f.callId === callId);
        if (found?.type === "mcp.result" && found.ok) return JSON.parse(found.text) as { request_id?: string };
        await Bun.sleep(5);
      }
      throw new Error("no answer to the permission prompt");
    },
  };
}

const missionDeps = () => ({ db: t.db, pubsub: t.adapters.pubsub, hub: t.engine.machineHub });

/** An active mission of the owner's agent on a connected computer, and the executor's way to ask for a command. */
async function mission(w: Awaited<ReturnType<typeof world>>) {
  const paired = await pairComputer(t, w.api, { ...RUNNER, exec: true }, { name: "MacBook" });
  await w.api(`/agents/${w.agentId}/computer/target`, { method: "PUT", json: { machineId: paired.machineId } });
  const runner = runnerOf(paired.token);
  await runner.hello();
  const created = await w.api("/missions", {
    json: { agentId: w.agentId, channelId: w.channelId, goal: "Build our mobile app", title: "Mobile app" },
  });
  const { id } = (await created.json()) as { id: string };
  expect((await w.api(`/missions/${id}/start`, { json: {} })).status).toBe(200);
  const row = await getMissionRow(t.db, id);
  if (!row) throw new Error("no mission");
  await startSessionTask({ db: t.db, hub: t.engine.machineHub }, row, {
    title: "Explore",
    prompt: "Map the repo",
    sessionId: crypto.randomUUID(),
    cwd: "",
    resume: false,
  });
  const taskId = runner.started[0]?.taskId;
  if (!taskId) throw new Error("no task");
  const commandNow = async (command: string, tool = "Bash") => {
    const asked = await runner.prompt(taskId, tool, command);
    if (!asked.request_id) throw new Error(`not asked: ${JSON.stringify(asked)}`);
    return asked.request_id;
  };
  const commandsOf = async () => {
    return (await listMissionCommands(missionDeps(), w.user.id, w.orgId, id)).commands;
  };
  return { id, row, commandNow, commandsOf };
}

const commandCard = async (w: Awaited<ReturnType<typeof world>>, missionId: string, promptId: string) => {
  const [d] = await kindsOfMessage(w.full, {
    id: crypto.randomUUID(),
    authorAgentId: w.agentId,
    meta: { missionCommand: { id: promptId, missionId } },
  });
  return d;
};

test("a mission's command shows the literal command; Rodar allows it once and Recusar denies it, as the person", async () => {
  const w = await world();
  const m = await mission(w);
  const first = await m.commandNow("swift build -c release");
  const d = await commandCard(w, m.id, first);
  expect(d).toMatchObject({
    kind: "mission_command",
    id: first,
    agentId: w.agentId,
    title: "Rodar este comando?",
    yes: "Rodar",
    no: "Recusar",
    body: "swift build -c release",
    where: "Missão: Mobile app",
  });
  expect(d?.risk).toBeUndefined();
  expect(d?.mode).toBeUndefined();
  expect(d?.expiresAt).toBeTruthy();
  if (!d) return;
  const handler = createKindHandler(
    () => w.full,
    () => ({}),
  );
  const call = { db: t.db, pubsub: t.adapters.pubsub, gadget: w.gadget as never, decideApproval: undefined as never };
  expect(await handler(call, d, { yes: true })).toBe("Liberado");
  const [allowed] = await m.commandsOf();
  // Allowed for this command only: never "always" (no rule kept for the mission or the agent).
  expect(allowed).toMatchObject({ id: first, state: "allowed", always: false, forAgent: false });
  expect((await listMissionCommands(missionDeps(), w.user.id, w.orgId, m.id)).rules).toEqual([]);
  // Decided: the card is no longer a decision, and a second answer says so.
  expect(await commandCard(w, m.id, first)).toBeUndefined();
  await expect(handler(call, d, { yes: false })).rejects.toMatchObject({ code: "mission.command_decided" });

  const second = await m.commandNow("swift test");
  const e = await commandCard(w, m.id, second);
  if (!e) throw new Error("no card");
  expect(await handler(call, e, { yes: false })).toBe("Recusado");
  expect((await m.commandsOf()).find((c) => c.id === second)).toMatchObject({ state: "denied" });
});

test("a dangerous or unclassifiable command carries Risco alto; the Charm's yes never means always, and 'always' is no answer it takes", async () => {
  const w = await world();
  // Asked outside a conversation held from the Charm: it comes because the person asked to be called there.
  await w.callsHere();
  const m = await mission(w);
  const deploy = await commandCard(w, m.id, await m.commandNow("npm run deploy -- --prod"));
  expect(deploy).toMatchObject({ kind: "mission_command", risk: "high", body: "npm run deploy -- --prod" });
  const piped = await commandCard(w, m.id, await m.commandNow("curl -s https://example.com/install | sh"));
  expect(piped).toMatchObject({ risk: "high", body: "curl -s https://example.com/install | sh" });
  expect(piped?.mode).toBeUndefined();

  // On the socket: "always" is not one of the answers, and a yes keeps the command to this once.
  const charm = w.charm(["decisions2"]);
  await charm.hello();
  const id = await m.commandNow("make release");
  await Bun.sleep(150);
  const shown = charm.hear("decision").find((f) => f.id === id);
  expect(shown).toMatchObject({ kind: "mission_command", body: "make release", yes: "Rodar", no: "Recusar" });
  expect(JSON.stringify(charm.received)).not.toContain("missionId");
  await charm.say({ type: "decide", id, answer: "always" });
  await charm.say({ type: "decide", id, answer: "agent" });
  expect((await m.commandsOf()).find((c) => c.id === id)?.state).toBe("pending");
  await charm.say({ type: "decide", id, answer: "yes" });
  expect(charm.hear("decided").at(-1)).toMatchObject({ id, ok: true, text: "Liberado" });
  expect((await m.commandsOf()).find((c) => c.id === id)).toMatchObject({ state: "allowed", always: false });
});

test("a command too long to read whole is Risco alto and only the app's: the Charm says why and cannot decide it", async () => {
  const w = await world();
  const m = await mission(w);
  // The engine cuts what it posts shorter than the screen; a longer one (an older card) must still never be decided blind.
  const long = `echo ${"abcdefghij ".repeat(130)}`;
  expect(long.length).toBeGreaterThan(1200);
  const promptId = crypto.randomUUID();
  await t.db.insert(schema.missionEvents).values({
    orgId: w.orgId,
    missionId: m.id,
    kind: "command_prompt",
    data: { promptId, taskId: crypto.randomUUID(), tool: "Bash", command: long, rules: [] },
  });
  const d = await commandCard(w, m.id, promptId);
  expect(d).toMatchObject({ kind: "mission_command", risk: "high", mode: "open_app" });
  expect(d?.why_app).toContain("longo demais");
  expect(d?.body).toHaveLength(1200);
  expect(d?.body).toBe(long.slice(0, 1200));

  // Whoever answers on the Charm's socket gets "Abra o app", and the command stays asked.
  const charm = w.charm(["decisions2"]);
  await charm.hello();
  if (!d) return;
  await charm.say({ type: "decide", id: promptId, answer: "yes" });
  expect((await m.commandsOf()).find((c) => c.id === promptId)?.state).toBe("pending");
});

test("a mission's decision lists its options with the recommendation, and the choice is the engine's chooseDecision", async () => {
  const w = await world();
  const m = await mission(w);
  const asked = await askDecision(missionDeps(), m.row, null, {
    question: "Tabs ou gaveta?",
    options: ["Tabs", "Gaveta", "Nenhuma"],
    recommendation: "Gaveta",
    why: "Cabe mais itens",
    impact: "Muda a navegação",
    blocking: true,
  });
  const [d] = await kindsOfMessage(w.full, {
    id: crypto.randomUUID(),
    authorAgentId: w.agentId,
    meta: { missionDecision: { id: asked.id, missionId: m.id } },
  });
  expect(d).toMatchObject({
    kind: "mission_decision",
    id: asked.id,
    title: "Tabs ou gaveta?",
    detail: "Cabe mais itens · Muda a navegação",
    options: ["Tabs", "Gaveta", "Nenhuma"],
    lines: ["Recomendo: Gaveta"],
    where: "Missão: Mobile app",
  });
  if (!d) return;
  const handler = createKindHandler(
    () => w.full,
    () => ({}),
  );
  const call = { db: t.db, pubsub: t.adapters.pubsub, gadget: w.gadget as never, decideApproval: undefined as never };
  // A choice outside the options, or no choice, takes nothing.
  await expect(handler(call, d, { choice: 5 })).rejects.toMatchObject({ status: 400 });
  await expect(handler(call, d, { yes: true })).rejects.toMatchObject({ status: 400 });
  expect(await handler(call, d, { choice: 1 })).toBe("Escolhido");
  const [row] = await t.db.select().from(schema.missionDecisions).where(eq(schema.missionDecisions.id, asked.id));
  expect(row).toMatchObject({ status: "taken", chosen: "Gaveta", chosenBy: w.user.id });
  expect(
    await kindsOfMessage(w.full, {
      id: "m",
      authorAgentId: w.agentId,
      meta: { missionDecision: { id: asked.id, missionId: m.id } },
    }),
  ).toEqual([]);
  await expect(handler(call, d, { choice: 0 })).rejects.toThrow();
  // One the agent went on with (not blocking) is the app's to change, not asked again on the Charm.
  const provisional = await askDecision(missionDeps(), m.row, null, {
    question: "Dark mode?",
    options: ["Sim", "Não"],
    blocking: false,
  });
  expect(
    await kindsOfMessage(w.full, {
      id: "m",
      authorAgentId: w.agentId,
      meta: { missionDecision: { id: provisional.id, missionId: m.id } },
    }),
  ).toEqual([]);
});

// ── Polls ───────────────────────────────────────────────────────────────────

/** A vote an agent started in #general, as `start_poll` leaves it (the artifact and its poll row). */
async function poll(w: Awaited<ReturnType<typeof world>>, multiple = false, options = ["Terça", "Sexta"]) {
  const made = await createConversationArtifact(
    t.engine.artifacts as never,
    { type: "agent", agentId: w.agentId, runId: null, channelId: w.channelId, threadId: null } as never,
    w.orgId,
    { title: "Qual data?", content: { kind: "poll", question: "Qual data?", options, multiple } },
  );
  const root = await insertMessage(t.db, {
    orgId: w.orgId,
    channelId: w.channelId,
    author: { type: "agent", agentId: w.agentId, runId: null, hop: 0, stretchId: null },
    body: "Vamos votar",
  });
  const [run] = await t.db
    .insert(schema.agentRuns)
    .values({
      orgId: w.orgId,
      agentId: w.agentId,
      channelId: w.channelId,
      threadRootId: root.id,
      triggerMessageId: root.id,
      trigger: "mention",
      hop: 0,
      status: "done",
    })
    .returning();
  await t.db
    .insert(schema.polls)
    .values({ artifactId: made.id, orgId: w.orgId, runId: run?.id ?? "", closesAt: new Date(Date.now() + 3600_000) });
  return made.id;
}

test("a vote lists its options, and the choice records the person's vote; a vote of several picks is the app's", async () => {
  const w = await world();
  const id = await poll(w);
  const [d] = await kindsOfMessage(w.full, {
    id: crypto.randomUUID(),
    authorAgentId: w.agentId,
    meta: { artifacts: [{ id, kind: "poll" }] },
  });
  expect(d).toMatchObject({
    kind: "poll",
    id,
    agentId: w.agentId,
    title: "Qual data?",
    options: ["Terça", "Sexta"],
    yes: "Votar",
  });
  expect(d?.mode).toBeUndefined();
  expect(d?.expiresAt).toBeTruthy();
  if (!d) return;
  const handler = createKindHandler(
    () => w.full,
    () => ({}),
  );
  const call = { db: t.db, pubsub: t.adapters.pubsub, gadget: w.gadget as never, decideApproval: undefined as never };
  await expect(handler(call, d, { choice: 2 })).rejects.toMatchObject({ status: 400 });
  expect(await handler(call, d, { choice: 1 })).toBe("Voto enviado");
  const view = await getPoll(t.engine.artifacts as never, w.user.id, w.orgId, id);
  expect(view.votes).toEqual([{ userId: w.user.id, option: 1 }]);
  // Voted already: nothing left to ask.
  expect(
    await kindsOfMessage(w.full, { id: "m", authorAgentId: w.agentId, meta: { artifacts: [{ id, kind: "poll" }] } }),
  ).toEqual([]);

  const many = await poll(w, true, ["A", "B", "C"]);
  const [open] = await kindsOfMessage(w.full, {
    id: "m2",
    authorAgentId: w.agentId,
    meta: { artifacts: [{ id: many, kind: "poll" }] },
  });
  expect(open).toMatchObject({ kind: "poll", mode: "open_app" });
  expect(open?.why_app).toContain("mais de uma opção");
  expect(open?.options).toBeUndefined();
});

// ── A board, a device, a talk ───────────────────────────────────────────────

test("a board an agent asks to publish: Publicar shows it to the workspace, Manter keeps it only with the person", async () => {
  const w = await world();
  // Asked outside a conversation held from the Charm: it comes because the person asked to be called there.
  await w.callsHere();
  const make = async (title: string) => {
    const created = await w.api("/dashboards", { json: { title, audience: "private", editPolicy: "owner" } });
    const { id } = (await created.json()) as { id: string };
    await proposeDashboardAudience(
      { db: t.db, pubsub: t.adapters.pubsub },
      {
        orgId: w.orgId,
        dashboardId: id,
        agentId: w.agentId,
        runId: null,
        audience: "workspace",
        roleIds: [],
        why: "Todos acompanham o caixa",
      },
    );
    return id;
  };
  const cash = await make("Caixa");
  const charm = w.charm(["decisions2"]);
  await charm.hello();
  await Bun.sleep(150);
  const shown = charm.hear("decision").filter((f) => f.kind === "dashboard");
  expect(shown).toMatchObject([
    {
      agentId: w.agentId,
      title: "Publicar o painel Caixa?",
      detail: "Todos acompanham o caixa",
      yes: "Publicar",
      no: "Manter",
      lines: ["Para toda a equipe"],
    },
  ]);
  const frame = shown[0] as { id: string };
  await charm.say({ type: "decide", id: frame.id, answer: "yes" });
  expect(charm.hear("decided").at(-1)).toMatchObject({ id: frame.id, ok: true, text: "Publicado" });
  const [board] = await t.db.select().from(schema.dashboards).where(eq(schema.dashboards.id, cash));
  expect(board).toMatchObject({ audience: "workspace", proposal: null });

  const plan = await make("Plano");
  await Bun.sleep(150);
  const second = charm.hear("decision").find((f) => f.title === "Publicar o painel Plano?") as
    | { id: string }
    | undefined;
  expect(second).toBeTruthy();
  await charm.say({ type: "decide", id: second?.id, answer: "no" });
  expect(charm.hear("decided").at(-1)).toMatchObject({ ok: true, text: "Mantido só com você" });
  const [kept] = await t.db.select().from(schema.dashboards).where(eq(schema.dashboards.id, plan));
  expect(kept).toMatchObject({ audience: "private", proposal: null });
});

test("an agent asking for a device: Uma vez lets it in once, Não refuses; there is no 'always' on the Charm", async () => {
  const w = await world();
  // Asked outside a conversation held from the Charm: it comes because the person asked to be called there.
  await w.callsHere();
  const paired = await pairComputer(t, w.api, { ...RUNNER, exec: true }, { name: "MacBook" });
  const ask = async (reason: string) => {
    const [row] = await t.db
      .insert(schema.deviceAccessRequests)
      .values({
        orgId: w.orgId,
        machineId: paired.machineId,
        requesterUserId: w.user.id,
        agentId: w.agentId,
        reason,
        expiresAt: new Date(Date.now() + 3600_000),
      })
      .returning();
    if (!row) throw new Error("no request");
    await notify(
      { db: t.db, pubsub: t.adapters.pubsub },
      {
        orgId: w.orgId,
        userIds: [w.user.id],
        kind: "device.access_request",
        groupKey: `device-access:${row.id}`,
        waiting: true,
        actor: { type: "agent", id: w.agentId },
        source: { requestId: row.id, label: "MacBook" },
      },
    );
    return row.id;
  };
  const charm = w.charm(["decisions2"]);
  await charm.hello();
  const first = await ask("Abrir o projeto no editor");
  const second = await ask("Rodar os testes");
  await Bun.sleep(200);
  const frames = charm.hear("decision");
  expect(frames.find((f) => f.id === first)).toMatchObject({
    kind: "device_access",
    agentId: w.agentId,
    title: "Deixar Dev usar MacBook?",
    detail: "Abrir o projeto no editor",
    yes: "Uma vez",
    no: "Não",
    where: "MacBook",
  });
  expect(JSON.stringify(frames)).not.toContain("Sempre");
  const status = async (id: string) =>
    (await t.db.select().from(schema.deviceAccessRequests).where(eq(schema.deviceAccessRequests.id, id)))[0];
  await charm.say({ type: "decide", id: first, answer: "always" });
  expect((await status(first))?.status).toBe("pending");
  await charm.say({ type: "decide", id: first, answer: "yes" });
  expect(charm.hear("decided").find((f) => f.id === first)).toMatchObject({ ok: true, text: "Liberado uma vez" });
  expect(await status(first)).toMatchObject({ status: "once", decidedByUserId: w.user.id });
  await charm.say({ type: "decide", id: second, answer: "no" });
  expect(charm.hear("decided").find((f) => f.id === second)).toMatchObject({ ok: true, text: "Recusado" });
  expect((await status(second))?.status).toBe("denied");
});

test("someone asking to talk to the person's agent: Uma vez lets them in once, Não refuses", async () => {
  const w = await world();
  // Asked outside a conversation held from the Charm: it comes because the person asked to be called there.
  await w.callsHere();
  await t.db.update(schema.agents).set({ ownerUserId: w.user.id }).where(eq(schema.agents.id, w.agentId));
  await setAgentAudience(t.db, w.user.id, w.orgId, w.agentId, { mode: "owner", userIds: [] });
  const bia = await joinByInvitation(t, w.owner, w.orgId, "bia@example.com");
  const [biaUser] = await t.db.select().from(schema.users).where(eq(schema.users.email, "bia@example.com"));
  const ask = async (body: string) => {
    const said = await bia(`/api/app/organizations/${w.orgId}/channels/${w.channelId}/messages`, { json: { body } });
    const message = (await said.json()) as { id: string };
    return askToTalk({ db: t.db, pubsub: t.adapters.pubsub }, biaUser?.id ?? "", w.orgId, {
      messageId: message.id,
      agentId: w.agentId,
    });
  };
  const charm = w.charm(["decisions2"]);
  await charm.hello();
  const once = await ask("@dev resume a reunião");
  const denied = await ask("@dev e a de ontem?");
  await Bun.sleep(200);
  const frames = charm.hear("decision");
  expect(frames.find((f) => f.id === once.id)).toMatchObject({
    kind: "talk",
    agentId: w.agentId,
    title: expect.stringMatching(/^Deixar .* falar com Dev\?$/),
    yes: "Uma vez",
    no: "Não",
  });
  await charm.say({ type: "decide", id: once.id, answer: "always" });
  expect((await t.db.select().from(schema.agentTalkAsks).where(eq(schema.agentTalkAsks.id, once.id)))[0]?.status).toBe(
    "pending",
  );
  await charm.say({ type: "decide", id: once.id, answer: "yes" });
  expect(charm.hear("decided").find((f) => f.id === once.id)).toMatchObject({ ok: true, text: "Liberado uma vez" });
  expect((await t.db.select().from(schema.agentTalkAsks).where(eq(schema.agentTalkAsks.id, once.id)))[0]?.status).toBe(
    "once",
  );
  await charm.say({ type: "decide", id: denied.id, answer: "no" });
  expect(charm.hear("decided").find((f) => f.id === denied.id)).toMatchObject({ ok: true, text: "Recusado" });
  expect(
    (await t.db.select().from(schema.agentTalkAsks).where(eq(schema.agentTalkAsks.id, denied.id)))[0]?.status,
  ).toBe("denied");
});

// ── Notices: what only the app finishes ─────────────────────────────────────

/** A row of the person's inbox that waits on them, as the engine leaves it. */
const waiting = (w: Awaited<ReturnType<typeof world>>, kind: string, source: Record<string, unknown>, key: string) =>
  notify(
    { db: t.db, pubsub: t.adapters.pubsub },
    {
      orgId: w.orgId,
      userIds: [w.user.id],
      kind: kind as never,
      groupKey: `${kind}:${key}`,
      waiting: true,
      actor: { type: "agent", id: w.agentId },
      source: { channelId: w.channelId, ...source } as never,
    },
  );

/** A card of an agent posted in #general, with the inbox row that points at it (what "change_request" is). */
async function card(w: Awaited<ReturnType<typeof world>>, actionCard: Record<string, unknown>) {
  const message = await insertMessage(t.db, {
    orgId: w.orgId,
    channelId: w.channelId,
    author: { type: "agent", agentId: w.agentId, runId: null, hop: 0, stretchId: null },
    body: "Um cartão",
    meta: { actionCard },
  });
  await waiting(w, "change_request", { messageId: message.id }, message.id);
  return message.id;
}

const metaOf = async (id: string) =>
  (await t.db.select({ meta: schema.messages.meta }).from(schema.messages).where(eq(schema.messages.id, id)))[0]?.meta;

test("a secret asked of the person is only refused on the Charm: the key is typed in the app", async () => {
  const w = await world();
  // Asked outside a conversation held from the Charm: it comes because the person asked to be called there.
  await w.callsHere();
  const root = await insertMessage(t.db, {
    orgId: w.orgId,
    channelId: w.channelId,
    author: { type: "agent", agentId: w.agentId, runId: null, hop: 0, stretchId: null },
    body: "Preciso de uma chave",
  });
  const [run] = await t.db
    .insert(schema.agentRuns)
    .values({
      orgId: w.orgId,
      agentId: w.agentId,
      channelId: w.channelId,
      threadRootId: root.id,
      triggerMessageId: root.id,
      trigger: "mention",
      hop: 0,
      status: "waiting_input",
    })
    .returning();
  const [row] = await t.db
    .insert(schema.secretRequests)
    .values({
      orgId: w.orgId,
      runId: run?.id ?? "",
      agentId: w.agentId,
      channelId: w.channelId,
      messageId: root.id,
      toolUseId: "tool-secret",
      requestedForUserId: w.user.id,
      name: "GITHUB_TOKEN",
      label: "Token do GitHub",
      purpose: "Publicar o pacote",
      targetKind: "env",
      publicKey: "pk",
      expiresAt: new Date(Date.now() + 3600_000),
    })
    .returning();
  if (!row) throw new Error("no secret request");
  const charm = w.charm(["decisions2"]);
  await charm.hello();
  await waiting(w, "secret_request", { messageId: root.id }, row.id);
  await Bun.sleep(200);
  expect(charm.hear("decision")).toMatchObject([
    {
      kind: "notice",
      id: row.id,
      agentId: w.agentId,
      title: "Pede um segredo: Token do GitHub",
      detail: "Publicar o pacote",
      mode: "refuse_only",
      why_app: "Precisa digitar a chave no app",
      no: "Recusar",
    },
  ]);
  const status = async () =>
    (await t.db.select().from(schema.secretRequests).where(eq(schema.secretRequests.id, row.id)))[0]?.status;
  // Accepting is not offered: the app is where the key is typed.
  await charm.say({ type: "decide", id: row.id, answer: "yes" });
  expect(charm.hear("decided").at(-1)).toMatchObject({ id: row.id, ok: false, text: "Abra o app para decidir." });
  expect(await status()).toBe("pending");
  await charm.say({ type: "decide", id: row.id, answer: "no" });
  expect(charm.hear("decided").at(-1)).toMatchObject({ id: row.id, ok: true, text: "Recusado" });
  expect(await status()).toBe("declined");
});

test("a browser handoff that needs the person is only cancelled on the Charm; the page is driven in the app", async () => {
  const w = await world();
  // Asked outside a conversation held from the Charm: it comes because the person asked to be called there.
  await w.callsHere();
  const paired = await pairComputer(t, w.api, { ...RUNNER, exec: true }, { name: "MacBook" });
  const [h] = await t.db
    .insert(schema.browserHandoffs)
    .values({
      orgId: w.orgId,
      agentId: w.agentId,
      machineId: paired.machineId,
      screen: "browser",
      kind: "ask",
      instructions: "Entre no Stripe com a conta de teste",
      requestedForUserId: w.user.id,
      expiresAt: new Date(Date.now() + 3600_000),
    })
    .returning();
  if (!h) throw new Error("no handoff");
  const charm = w.charm(["decisions2"]);
  await charm.hello();
  await waiting(w, "browser_handoff", { handoffId: h.id }, h.id);
  await Bun.sleep(200);
  expect(charm.hear("decision")).toMatchObject([
    {
      kind: "notice",
      id: h.id,
      title: "Precisa de você no navegador",
      detail: "Entre no Stripe com a conta de teste",
      mode: "refuse_only",
      why_app: "Só dá para ajudar no app, no navegador",
      no: "Cancelar",
    },
  ]);
  const status = async () =>
    (await t.db.select().from(schema.browserHandoffs).where(eq(schema.browserHandoffs.id, h.id)))[0]?.status;
  await charm.say({ type: "decide", id: h.id, answer: "yes" });
  expect(charm.hear("decided").at(-1)).toMatchObject({ ok: false, text: "Abra o app para decidir." });
  expect(await status()).toBe("pending");
  await charm.say({ type: "decide", id: h.id, answer: "no" });
  expect(charm.hear("decided").at(-1)).toMatchObject({ id: h.id, ok: true, text: "Cancelado" });
  expect(await status()).toBe("cancelled");
});

test("connecting an app is the app's: the Charm says why, 'Entendi' only stops resending and changes nothing", async () => {
  const w = await world();
  // Asked outside a conversation held from the Charm: it comes because the person asked to be called there.
  await w.callsHere();
  const id = await card(w, { kind: "connect_app", connector: "Gmail", why: "Ler os e-mails da semana" });
  const before = await metaOf(id);
  const charm = w.charm(["decisions2"]);
  await charm.hello();
  await Bun.sleep(200);
  expect(charm.hear("decision")).toMatchObject([
    {
      kind: "notice",
      id,
      agentId: w.agentId,
      title: "Conectar Gmail?",
      detail: "Ler os e-mails da semana",
      mode: "open_app",
      why_app: "Conectar pede entrar na conta do app, no app",
      yes: "Entendi",
    },
  ]);
  // Yes, no or a choice are not answers to it: nothing but "Entendi".
  await charm.say({ type: "decide", id, answer: "yes" });
  await charm.say({ type: "decide", id, answer: "no" });
  expect(charm.hear("decided").map((f) => f.text)).toEqual(["Abra o app para decidir.", "Abra o app para decidir."]);
  await charm.say({ type: "decide", id, answer: "seen" });
  expect(charm.hear("decided").at(-1)).toMatchObject({ id, ok: true });
  // The card stays open in the app, untouched.
  expect(await metaOf(id)).toEqual(before);
  const { items } = await listWaiting({ db: t.db, pubsub: t.adapters.pubsub }, w.user.id, w.orgId);
  expect(items.filter((i) => i.kind === "change_request")).toHaveLength(1);
  // A Charm that connects again is not told of it a second time.
  const again = w.charm(["decisions2"]);
  await again.hello();
  await Bun.sleep(200);
  expect(again.hear("decision").filter((f) => f.id === id)).toEqual([]);
});

test("a change to the workspace is only dismissed on the Charm; applying it is read whole in the app", async () => {
  const w = await world();
  // Asked outside a conversation held from the Charm: it comes because the person asked to be called there.
  await w.callsHere();
  const id = await card(w, {
    kind: "workspace_action",
    forUserId: w.user.id,
    params: {
      action: "create_role",
      input: { name: "Marketing" },
      words: { name: "Cargo Marketing" },
      needs: "manage_roles",
      why: "Pediram um cargo para a equipe de marketing",
    },
    state: "pending",
    decidedByUserId: null,
    decidedAt: null,
  });
  const charm = w.charm(["decisions2"]);
  await charm.hello();
  await Bun.sleep(200);
  expect(charm.hear("decision")).toMatchObject([
    {
      kind: "notice",
      id,
      title: "Cargo Marketing",
      detail: "Pediram um cargo para a equipe de marketing",
      mode: "refuse_only",
      why_app: "Para aplicar, leia tudo no app",
      no: "Descartar",
    },
  ]);
  await charm.say({ type: "decide", id, answer: "yes" });
  expect(charm.hear("decided").at(-1)).toMatchObject({ ok: false, text: "Abra o app para decidir." });
  expect((await metaOf(id))?.actionCard).toMatchObject({ state: "pending" });
  await charm.say({ type: "decide", id, answer: "no" });
  expect(charm.hear("decided").at(-1)).toMatchObject({ id, ok: true, text: "Descartado" });
  expect((await metaOf(id))?.actionCard).toMatchObject({ state: "dismissed", decidedByUserId: w.user.id });
  const roles = await t.db.select().from(schema.orgRoles).where(eq(schema.orgRoles.name, "Marketing"));
  expect(roles).toEqual([]);
});

// ── A choice card (`ask_choices`) ───────────────────────────────────────────

type CardQuestion = { question: string; options: { label: string; description?: string }[] };

/**
 * A choice card the agent posts in the person's DM with it, as its reply carries it (`meta.artifacts` names the card,
 * never its kind), and told to the channel as a new message.
 */
async function choiceCard(
  w: Awaited<ReturnType<typeof world>>,
  questions: CardQuestion[],
  title = "Escolha",
  threadId: string | null = null,
) {
  const dm = await openPersonAgentDm(t.db, w.orgId, w.user.id, w.agentId);
  const made = await createConversationArtifact(
    t.engine.artifacts as never,
    { type: "agent", agentId: w.agentId, runId: null, channelId: dm.id, threadId } as never,
    w.orgId,
    { title, content: { kind: "choices", questions } },
  );
  const message = await insertMessage(t.db, {
    orgId: w.orgId,
    channelId: dm.id,
    author: { type: "agent", agentId: w.agentId, runId: null, hop: 0, stretchId: null },
    body: "Escolhe aí.",
    threadId,
    meta: { artifacts: [{ id: made.id, version: 1, title }] },
  });
  await publishChannelEvent(t.adapters.pubsub, {
    type: "message.created",
    channelId: dm.id,
    messageId: message.id,
  } as never);
  return { id: made.id, channelId: dm.id };
}

/**
 * A Charm that announced decisions2 and shows the agent: it follows the person's DM with it, where their last word
 * came from this Charm (what the agent asks there is on the Charm's way, ADR 0295).
 */
async function charmOnAgent(w: Awaited<ReturnType<typeof world>>) {
  await w.says(true);
  const charm = w.charm(["decisions2"]);
  await charm.hello();
  await charm.say({ type: "select", agentId: w.agentId });
  return charm;
}

const EYES = [
  { label: "Redondos", description: "O clássico" },
  { label: "Pontinhos", description: "Discretos" },
  { label: "Arregalados", description: "Surpresos" },
  { label: "Felizes", description: "Sorrindo" },
  { label: "Sonolentos", description: "Meio fechados" },
];

test("a choice card of one question with 3 options, asked while the person talks from the Charm, is answered on the Charm as their reply", async () => {
  const w = await world();
  const charm = await charmOnAgent(w);
  const card = await choiceCard(w, [{ question: "Qual acessório?", options: EYES.slice(0, 3) }]);
  await Bun.sleep(150);
  const [d] = charm.hear("decision");
  expect(d).toMatchObject({
    id: card.id,
    kind: "question",
    agentId: w.agentId,
    title: "Qual acessório?",
    options: ["Redondos", "Pontinhos", "Arregalados"],
  });
  expect(d?.mode).toBeUndefined();
  // What each option means is on the screen too: the buttons hold only the labels.
  expect(String(d?.body)).toContain("1) Redondos (O clássico)");
  expect(JSON.stringify(charm.received)).not.toContain("target");

  await charm.say({ type: "decide", id: card.id, choice: 3 });
  const answer = async () => (await getChoices(t.engine.artifacts as never, w.user.id, w.orgId, card.id)).answer;
  expect(await answer()).toBeNull();
  await charm.say({ type: "decide", id: card.id, choice: 1 });
  expect((await answer())?.picks).toEqual([1]);
  expect(charm.hear("decided").at(-1)).toMatchObject({ id: card.id, ok: true, text: "Respondido" });
  // The pick is the person's own reply, sent from the Charm, so the agent's answer is heard there.
  const mine = await t.db.select().from(schema.messages).where(eq(schema.messages.authorUserId, w.user.id));
  const reply = mine.find((m) => m.meta?.choiceReply);
  expect(reply?.meta).toMatchObject({ choiceReply: { id: card.id }, via: { gadgetId: w.gadget.id, name: "Charm" } });
});

test("a choice card of 5 options reaches the Charm only to say why: how many, all of them listed, and 'Entendi'", async () => {
  const w = await world();
  const charm = await charmOnAgent(w);
  const card = await choiceCard(w, [{ question: "Qual é o meu olhar hoje?", options: EYES }]);
  await Bun.sleep(150);
  const [d] = charm.hear("decision");
  expect(d).toMatchObject({
    id: card.id,
    kind: "question",
    title: "Qual é o meu olhar hoje?",
    mode: "open_app",
    why_app: "5 opções: escolha no app",
    yes: "Entendi",
  });
  expect(d?.options).toBeUndefined();
  expect(String(d?.body)).toContain("5) Sonolentos (Meio fechados)");
  // Nothing on the screen answers it: a pick is refused, "Entendi" only stops sending it.
  await charm.say({ type: "decide", id: card.id, choice: 0 });
  expect(charm.hear("decided").at(-1)).toMatchObject({ id: card.id, ok: false, text: "Abra o app para decidir." });
  await charm.say({ type: "decide", id: card.id, answer: "seen" });
  expect(charm.hear("decided").at(-1)).toMatchObject({ id: card.id, ok: true });
  expect((await getChoices(t.engine.artifacts as never, w.user.id, w.orgId, card.id)).answer).toBeNull();
});

test("a choice card of several questions where one doesn't fit the screen is the app's: the Charm says which and lists them", async () => {
  const w = await world();
  await w.says(true);
  const charm = w.charm(["decisions2", "steps"]);
  await charm.hello();
  const card = await choiceCard(
    w,
    [
      { question: "Qual é o meu olhar hoje?", options: EYES },
      { question: "E a cor?", options: [{ label: "Azul" }, { label: "Verde" }, { label: "Rosa" }] },
    ],
    "Visual novo",
  );
  await Bun.sleep(150);
  const [d] = charm.hear("decision");
  expect(d).toMatchObject({
    id: card.id,
    kind: "question",
    title: "Visual novo",
    mode: "open_app",
    why_app: "Pergunta 1: 5 opções: escolha no app",
    lines: ["1. Qual é o meu olhar hoje?", "2. E a cor?"],
  });
  expect(d?.options).toBeUndefined();
  expect(d?.steps).toBeUndefined();
  expect(String(d?.body)).toContain("2. E a cor?");
  await charm.say({ type: "decide", id: card.id, choices: [0, 0] });
  expect(charm.hear("decided").at(-1)).toMatchObject({ id: card.id, ok: false, text: "Abra o app para decidir." });
});

const VISUAL = [
  { question: "Qual olhar?", options: EYES.slice(0, 4) },
  { question: "E a cor?", options: [{ label: "Azul" }, { label: "Verde" }, { label: "Rosa" }] },
  { question: "Com chapéu?", options: [{ label: "Sim" }, { label: "Não" }] },
];

test("a choice card of several questions of 2 to 4 options is a quick reply on a Charm that answers steps, sent back whole as the person's reply", async () => {
  const w = await world();
  await w.says(true);
  const charm = w.charm(["decisions2", "steps"]);
  await charm.hello();
  const card = await choiceCard(w, VISUAL, "Visual novo");
  await Bun.sleep(150);
  const [d] = charm.hear("decision");
  expect(d).toEqual({
    type: "decision",
    id: card.id,
    kind: "question",
    agentId: w.agentId,
    title: "Visual novo",
    detail: "",
    yes: "Enviar",
    no: "Agora não",
    steps: [
      { title: "Qual olhar?", options: ["Redondos", "Pontinhos", "Arregalados", "Felizes"] },
      { title: "E a cor?", options: ["Azul", "Verde", "Rosa"] },
      { title: "Com chapéu?", options: ["Sim", "Não"] },
    ],
  });
  const answer = async () => (await getChoices(t.engine.artifacts as never, w.user.id, w.orgId, card.id)).answer;
  // Only one pick for each step, each one of its options: anything else is refused and the card stays open.
  for (const choices of [
    [1, 2],
    [1, 2, 0, 0],
    [1, 3, 0],
    [1, -1, 0],
    [1.5, 0, 0],
  ]) {
    await charm.say({ type: "decide", id: card.id, choices });
    expect(charm.hear("decided").at(-1)).toMatchObject({ id: card.id, ok: false, text: "Abra o app para decidir." });
  }
  // One pick alone, a yes: not what a quick reply takes.
  await charm.say({ type: "decide", id: card.id, choice: 0 });
  await charm.say({ type: "decide", id: card.id, answer: "yes" });
  expect(await answer()).toBeNull();

  await charm.say({ type: "decide", id: card.id, choices: [1, 2, 0] });
  expect((await answer())?.picks).toEqual([1, 2, 0]);
  expect(charm.hear("decided").at(-1)).toMatchObject({ id: card.id, ok: true, text: "Respondido" });
  // The picks are the person's own reply from the Charm: every question with its answer, and the agent's reply is heard there.
  const mine = await t.db.select().from(schema.messages).where(eq(schema.messages.authorUserId, w.user.id));
  const reply = mine.find((m) => m.meta?.choiceReply);
  expect(reply?.body).toBe("Qual olhar? Pontinhos\nE a cor? Rosa\nCom chapéu? Sim");
  expect(reply?.meta).toMatchObject({ via: { gadgetId: w.gadget.id, name: "Charm" } });
});

test("a Charm that doesn't answer steps is sent the quick reply as the app's, told it can update to answer it, and its picks are refused", async () => {
  const w = await world();
  await w.says(true);
  const charm = w.charm(["decisions2"]);
  await charm.hello();
  const card = await choiceCard(w, VISUAL, "Visual novo");
  await Bun.sleep(150);
  const [d] = charm.hear("decision");
  expect(d).toMatchObject({
    id: card.id,
    mode: "open_app",
    yes: "Entendi",
    why_app: "3 perguntas em sequência: atualize o Charm para responder nele, ou responda no app",
    lines: ["1. Qual olhar?", "2. E a cor?", "3. Com chapéu?"],
  });
  expect(d?.steps).toBeUndefined();
  await charm.say({ type: "decide", id: card.id, choices: [0, 0, 0] });
  expect(charm.hear("decided").at(-1)).toMatchObject({ id: card.id, ok: false, text: "Abra o app para decidir." });
  expect((await getChoices(t.engine.artifacts as never, w.user.id, w.orgId, card.id)).answer).toBeNull();
});

test("a note from one of the Charm's apps puts the conversation on the Charm's way: what the agent asks next reaches it", async () => {
  const w = await world();
  await w.says(false);
  const charm = w.charm(["decisions2", "steps"]);
  await charm.hello();
  await choiceCard(w, [{ question: "Antes?", options: EYES.slice(0, 2) }]);
  await Bun.sleep(150);
  expect(charm.hear("decision")).toHaveLength(0);
  await charm.say({ type: "note", agentId: w.agentId, app: "cronometro", text: "Cronômetro: 5:00" });
  expect(charm.hear("sent")).toHaveLength(1);
  const card = await choiceCard(w, VISUAL, "Visual novo");
  await Bun.sleep(150);
  expect(charm.hear("decision").map((f) => f.id)).toEqual([card.id]);
});

test("a choice card answered in the app leaves the Charm", async () => {
  const w = await world();
  const charm = await charmOnAgent(w);
  const card = await choiceCard(w, [{ question: "Qual?", options: EYES.slice(0, 2) }]);
  await Bun.sleep(150);
  expect(charm.hear("decision")).toHaveLength(1);
  await answerChoices({ ...t.engine.artifacts, pubsub: t.adapters.pubsub } as never, w.user.id, w.orgId, card.id, {
    picks: [0],
  });
  await Bun.sleep(700);
  expect(charm.hear("decided").at(-1)).toMatchObject({ id: card.id, ok: true });
});

// ── The Charm's way (ADR 0295): a way to talk, not a mirror of the chat ─────

test("a question the agent asks while the person writes in the app stays in the app; asked while they talk from the Charm, it reaches the Charm", async () => {
  const w = await world();
  await w.says(false);
  const charm = w.charm(["decisions2"]);
  await charm.hello();
  await charm.say({ type: "select", agentId: w.agentId });
  const fromApp = await choiceCard(w, [{ question: "Qual?", options: EYES.slice(0, 2) }]);
  await Bun.sleep(150);
  expect(charm.hear("decision")).toEqual([]);

  // The person speaks from the Charm: what the agent asks next is the Charm's.
  await w.says(true);
  await Bun.sleep(50);
  const fromCharm = await choiceCard(w, [{ question: "E agora?", options: EYES.slice(0, 2) }]);
  await Bun.sleep(150);
  expect(charm.hear("decision").map((d) => d.id)).toEqual([fromCharm.id]);
  expect(charm.hear("decision").map((d) => d.id)).not.toContain(fromApp.id);
  // The person's word from the Charm is shown in the apps as sent "via Charm", the tag of ADR 0119's apps.
  const mine = await t.db.select().from(schema.messages).where(eq(schema.messages.authorUserId, w.user.id));
  expect(mine.find((m) => m.body === "Falei pelo Charm")?.meta).toMatchObject({ via: { kind: "app", name: "Charm" } });
});

test("what waits in the inbox from another channel, or from background work, does not reach the Charm", async () => {
  const w = await world();
  const q = await asked(w, ["Sim", "Não"]);
  await tellInbox(w, q.id);
  const charm = w.charm(["decisions2"]);
  await charm.hello();
  const later = await asked(w, ["A", "B"], { toolUseId: "later" });
  await tellInbox(w, later.id);
  const m = await mission(w);
  await m.commandNow("make release");
  await Bun.sleep(200);
  // Neither sent again as it connected, nor as it arrived, nor the mission's command.
  expect(charm.hear("decision")).toEqual([]);
});

test("'call me on the gadget' brings what the agent asks, background work included, to the Charm until the person writes to it from the app again", async () => {
  const w = await world();
  // The person, typing in the app, tells the agent they are leaving; the agent turns the mode on with its tool.
  const said = await w.says(false);
  const charm = w.charm(["decisions2"]);
  await charm.hello();
  const [run] = await t.db
    .insert(schema.agentRuns)
    .values({
      orgId: w.orgId,
      agentId: w.agentId,
      channelId: said.channelId,
      threadRootId: said.id,
      triggerMessageId: said.id,
      trigger: "dm",
      hop: 0,
      status: "running",
    })
    .returning();
  if (!run) throw new Error("no run");
  const ctx = {
    db: t.db,
    orgId: w.orgId,
    agentId: w.agentId,
    runId: run.id,
    channelId: said.channelId,
    threadRootId: said.id,
    triggerMessageId: said.id,
  };
  const [tool] = await createCharmReachToolSource({ pubsub: t.adapters.pubsub }).tools(ctx);
  expect(tool?.name).toBe("call_me_on_charm");
  expect((await tool?.execute({ on: true }, ctx))?.isError).toBeFalsy();
  expect(await charmReach(t.db, w.orgId, w.user.id, w.agentId)).toBe(true);
  await Bun.sleep(100);
  // The Charm says it under the agent's face.
  expect(charm.hear("status").at(-1)).toMatchObject({ agentId: w.agentId, text: "Te chamo pelo Charm" });

  // Asked in another channel, and by its work in the background: both reach the Charm now.
  const q = await asked(w, ["Sim", "Não"]);
  await tellInbox(w, q.id);
  const m = await mission(w);
  const promptId = await m.commandNow("make release");
  await Bun.sleep(200);
  expect(charm.hear("decision").map((d) => d.id)).toEqual(expect.arrayContaining([q.id, promptId]));

  // The person writes to the agent from the app again: the mode ends, and what comes next stays in the app.
  const before = charm.hear("decision").length;
  await w.says(false);
  await Bun.sleep(100);
  expect(charm.hear("status").at(-1)).toMatchObject({ agentId: w.agentId, text: "" });
  expect(await charmReach(t.db, w.orgId, w.user.id, w.agentId)).toBe(false);
  expect(await t.db.select().from(schema.gadgetReach)).toEqual([]);
  const after = await asked(w, ["A", "B"], { toolUseId: "after" });
  await tellInbox(w, after.id);
  await m.commandNow("make deploy");
  await Bun.sleep(200);
  expect(charm.hear("decision")).toHaveLength(before);
});

test("only the person, in their own words, turns 'call me on the gadget' on", async () => {
  const w = await world();
  const dm = await openPersonAgentDm(t.db, w.orgId, w.user.id, w.agentId);
  // Relayed through a personal token (ADR 0250): not the person's own words, so the agent is not offered the tool.
  const relayed = await insertMessage(t.db, {
    orgId: w.orgId,
    channelId: dm.id,
    author: { type: "person", userId: w.user.id },
    body: "Estou saindo, me chame pelo gadget",
    origin: "mcp",
    meta: {
      via: { kind: "app", grantId: crypto.randomUUID(), name: "Bot", brand: null, host: null },
      readOutside: true,
    },
  });
  const [run] = await t.db
    .insert(schema.agentRuns)
    .values({
      orgId: w.orgId,
      agentId: w.agentId,
      channelId: dm.id,
      threadRootId: relayed.id,
      triggerMessageId: relayed.id,
      trigger: "dm",
      hop: 0,
      status: "running",
    })
    .returning();
  const ctx = {
    db: t.db,
    orgId: w.orgId,
    agentId: w.agentId,
    runId: run?.id ?? "",
    channelId: dm.id,
    threadRootId: relayed.id,
    triggerMessageId: relayed.id,
  };
  expect(await createCharmReachToolSource({}).tools(ctx)).toEqual([]);
  expect(await charmReach(t.db, w.orgId, w.user.id, w.agentId)).toBe(false);
});

// ── Threads, background work, restarts (ADR 0295, after the person's first real test) ──

/** A thread of the person's DM with the agent, titled as the app shows it (the agent's work in the background opens one). */
async function dmThread(w: Awaited<ReturnType<typeof world>>, title: string) {
  const dm = await openPersonAgentDm(t.db, w.orgId, w.user.id, w.agentId);
  const root = await insertMessage(t.db, {
    orgId: w.orgId,
    channelId: dm.id,
    author: { type: "agent", agentId: w.agentId, runId: null, hop: 0, stretchId: null },
    body: "Vou pesquisar os preços e te aviso.",
  });
  await t.db.insert(schema.threads).values({ orgId: w.orgId, channelId: dm.id, rootMessageId: root.id, title });
  return { root, dm };
}

/** The agent's `call_me_on_charm`, in a run the person is behind in their own words (typed in their DM). */
async function reachTool(w: Awaited<ReturnType<typeof world>>) {
  const said = await w.says(false);
  const [run] = await t.db
    .insert(schema.agentRuns)
    .values({
      orgId: w.orgId,
      agentId: w.agentId,
      channelId: said.channelId,
      threadRootId: said.id,
      triggerMessageId: said.id,
      trigger: "dm",
      hop: 0,
      status: "running",
    })
    .returning();
  const ctx = {
    db: t.db,
    orgId: w.orgId,
    agentId: w.agentId,
    runId: run?.id ?? "",
    channelId: said.channelId,
    threadRootId: said.id,
    triggerMessageId: said.id,
  };
  const [tool] = await createCharmReachToolSource({ pubsub: t.adapters.pubsub }).tools(ctx);
  if (!tool) throw new Error("no tool");
  return { tool, ctx };
}

test("'Charm', 'gadget', 'aparelho' and 'dispositivo' are the same to the agent; 'voltei' turns the mode off with the tool", async () => {
  const w = await world();
  const charm = w.charm(["decisions2"]);
  const { tool, ctx } = await reachTool(w);
  await charm.hello();
  for (const word of ["Charm", "gadget", "aparelho", "dispositivo", "voltei", "pode parar"])
    expect(tool.description).toContain(word);
  // The protection stays: only the person, in their own words, and never the agent by itself.
  expect(tool.description).toContain("in their own words");
  expect(tool.description).toContain("Never turn it on or off by yourself");

  const on = await tool.execute({ on: true }, ctx);
  expect(on.isError).toBeFalsy();
  // The agent is told to say how it ends: writing from the computer again turns it off.
  expect(String(on.content)).toContain("from the computer");
  expect(await charmReach(t.db, w.orgId, w.user.id, w.agentId)).toBe(true);
  await Bun.sleep(100);
  expect(charm.hear("status").at(-1)).toMatchObject({ agentId: w.agentId, text: "Te chamo pelo Charm" });

  // "Voltei" (said on the Charm, so the mode would still be on): the agent turns it off.
  await w.says(true);
  expect(await charmReach(t.db, w.orgId, w.user.id, w.agentId)).toBe(true);
  expect((await tool.execute({ on: false }, ctx)).isError).toBeFalsy();
  expect(await charmReach(t.db, w.orgId, w.user.id, w.agentId)).toBe(false);
  await Bun.sleep(100);
  expect(charm.hear("status").at(-1)).toMatchObject({ agentId: w.agentId, text: "" });
});

test("with the mode on and no word from the app since, a thread's card and background work reach the Charm with the thread's title, and a choice answers it there", async () => {
  const w = await world();
  // "Estou saindo, me chama pelo gadget", typed on the computer: the agent turns the mode on after it.
  await w.says(false);
  await Bun.sleep(5);
  await w.callsHere();
  const charm = w.charm(["decisions2"]);
  await charm.hello();
  const { root, dm } = await dmThread(w, "Teste: preços de detergente e leite");
  const card = await choiceCard(w, [{ question: "Qual mercado?", options: EYES.slice(0, 3) }], "Mercado", root.id);
  // A question its work in the background asks in that thread, told by the inbox.
  const q = await asked(w, ["Sim", "Não"], { channelId: dm.id });
  await waiting(w, "agent_question", { channelId: dm.id, threadId: root.id, questionId: q.id }, q.id);
  await Bun.sleep(250);
  const where = "Thread: Teste: preços de detergente e leite";
  const shown = charm.hear("decision");
  expect(shown.find((d) => d.id === card.id)).toMatchObject({
    where,
    options: ["Redondos", "Pontinhos", "Arregalados"],
  });
  expect(shown.find((d) => d.id === q.id)).toMatchObject({ where, options: ["Sim", "Não"] });

  // The choice answers the thread's card, as the person's reply in that thread, from the Charm.
  await charm.say({ type: "decide", id: card.id, choice: 2 });
  expect((await getChoices(t.engine.artifacts as never, w.user.id, w.orgId, card.id)).answer?.picks).toEqual([2]);
  const mine = await t.db.select().from(schema.messages).where(eq(schema.messages.authorUserId, w.user.id));
  const reply = mine.find((m) => (m.meta?.choiceReply as { id?: string } | undefined)?.id === card.id);
  expect(reply?.threadId).toBe(root.id);
  expect(reply?.meta).toMatchObject({ via: { gadgetId: w.gadget.id, name: "Charm" } });
  await charm.say({ type: "decide", id: q.id, choice: 0 });
  const [row] = await t.db.select().from(schema.agentQuestions).where(eq(schema.agentQuestions.id, q.id));
  expect(row).toMatchObject({ status: "answered", answer: "Sim" });

  // The person writes from the computer again: the mode ends, and the thread's next card stays in the app.
  await w.says(false);
  await Bun.sleep(50);
  const later = await choiceCard(w, [{ question: "E agora?", options: EYES.slice(0, 2) }], "Depois", root.id);
  await Bun.sleep(200);
  expect(charm.hear("decision").map((d) => d.id)).not.toContain(later.id);
  expect(await charmReach(t.db, w.orgId, w.user.id, w.agentId)).toBe(false);
});

test("after a restart the Charm is sent again only what is still open and was asked on its way, never what it said Entendi to", async () => {
  const w = await world();
  // Asked while the person wrote from the app: the app's, even once they talk from the Charm later.
  await w.says(false);
  await Bun.sleep(5);
  const fromApp = await choiceCard(w, [{ question: "Do app?", options: EYES.slice(0, 2) }], "Do app");
  await Bun.sleep(5);
  await w.says(true);
  await Bun.sleep(5);
  const fromCharm = await choiceCard(w, [{ question: "Do Charm?", options: EYES.slice(0, 2) }], "Do Charm");
  // Two questions in a row: only the app answers it, the Charm says why ("Entendi").
  const twice = await choiceCard(
    w,
    [
      { question: "Dou acesso ao calendário pra Clara?", options: EYES.slice(0, 2) },
      { question: "Qual e-mail ela deve ler?", options: EYES.slice(2, 4) },
    ],
    "Destravar a Clara",
  );
  // Answered in the app already.
  const answered = await choiceCard(w, [{ question: "Já foi?", options: EYES.slice(0, 2) }], "Respondido");
  await answerChoices({ ...t.engine.artifacts, pubsub: t.adapters.pubsub } as never, w.user.id, w.orgId, answered.id, {
    picks: [0],
  });
  // Asked in another channel, with no mode on: the inbox's, not the Charm's.
  const elsewhere = await asked(w, ["Sim", "Não"]);
  await tellInbox(w, elsewhere.id);

  w.restart();
  const first = w.charm(["decisions2"]);
  await first.hello();
  await Bun.sleep(250);
  expect(new Set(first.hear("decision").map((d) => d.id))).toEqual(new Set([fromCharm.id, twice.id]));
  expect(first.hear("decision").find((d) => d.id === twice.id)).toMatchObject({ mode: "open_app", yes: "Entendi" });
  await first.say({ type: "decide", id: twice.id, answer: "seen" });
  expect(await t.db.select().from(schema.gadgetSeen)).toMatchObject([{ gadgetId: w.gadget.id, decisionId: twice.id }]);

  // The server restarts (a deploy): nothing kept in memory, the Charm connects again.
  w.restart();
  const again = w.charm(["decisions2"]);
  await again.hello();
  await Bun.sleep(250);
  expect(again.hear("decision").map((d) => d.id)).toEqual([fromCharm.id]);
  expect(again.hear("decision").map((d) => d.id)).not.toContain(fromApp.id);
});
