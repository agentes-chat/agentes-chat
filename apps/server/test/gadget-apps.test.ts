import { afterEach, expect, test } from "bun:test";
import { channelTopic, type SpeechEngine, type SpeechProviderId, type VoiceOut } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import {
  CHARM_NOTE_MAX,
  confirmGadgetPairing,
  openPersonAgentDm,
  pollGadgetPairing,
  startGadgetPairing,
  transcribeVoiceClip,
  VOICE_JOB,
  type VoiceDeps,
} from "@agenteschat/engine";
import { createLogger } from "../src/logger";
import { asksToHangUp, GadgetCall, HANG_UP_GRACE_MS, heardKind, onlyCourtesy } from "../src/realtime/gadget-call";
import { createGadgetSockets, type GadgetSocketData } from "../src/realtime/gadgets";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

/**
 * The Charm's apps on the server (ADR 0295, "Apps do Charm"): `ready` says it takes notes, a note is the person's
 * message from the Charm, and what is said in an app carries the app's name to the agent.
 */

let t: TestServer;
afterEach(async () => {
  const current = t;
  t = undefined as unknown as TestServer;
  await current?.close();
});

/** A speech engine that hears `words` every time (`heard.text` as it is when it hears). */
const hears = (words: string | { text: string }): SpeechEngine => ({
  id: "groq" as SpeechProviderId,
  model: "fake",
  nanoUsdPerHour: 0,
  minBilledSeconds: 0,
  async file() {
    return { text: typeof words === "string" ? words : words.text };
  },
});

/** A paired Charm of the owner of a workspace with an agent, and a socket that records what the server sends. */
async function world(output?: VoiceOut) {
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
  // What the speech engine hears next: a test changes it to say something else.
  const heard = { text: "comi dois ovos" };
  const voice: VoiceDeps = { ...(t.engine.voice as VoiceDeps), engines: () => [hears(heard)] };
  // What the server logs, kept for the tests that read why a call ended (or did not).
  const logs: { msg: string; [k: string]: unknown }[] = [];
  const quiet = createLogger("error");
  // Each time the workers were woken: the kinds of job waiting then, as the outbox had them.
  const wakes: Promise<string[]>[] = [];
  const sockets = createGadgetSockets({
    db: t.db,
    pubsub: t.adapters.pubsub,
    voice: () => voice,
    voiceOut: () => output ?? null,
    log: { ...quiet, info: (msg: string, fields?: Record<string, unknown>) => logs.push({ msg, ...fields }) },
    wakeWorkers: () =>
      void wakes.push(
        t.db
          .select({ kind: schema.outbox.kind })
          .from(schema.outbox)
          .where(eq(schema.outbox.status, "pending"))
          .then((rows) => rows.map((r) => r.kind)),
      ),
  });
  const received: Record<string, unknown>[] = [];
  const ws = {
    data: { kind: "gadget", session: null } as GadgetSocketData,
    readyState: 1,
    send: (text: string | Uint8Array) => {
      if (typeof text === "string") received.push(JSON.parse(text));
    },
    close: () => undefined,
  } as unknown as Parameters<typeof sockets.open>[0];
  sockets.open(ws);
  const say = (frame: Record<string, unknown>) => sockets.message(ws, JSON.stringify(frame));
  await say({
    type: "hello",
    token,
    firmware: "0.30.0",
    stream: !!output,
    features: ["find", "decisions2", "steps", ...(output ? ["call"] : [])],
  });
  const hear = (type: string) => received.filter((f) => f.type === type);
  const mine = async () => {
    const dm = await openPersonAgentDm(t.db, seeded.orgId, user.id, seeded.agentId);
    return t.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.channelId, dm.id), eq(schema.messages.authorUserId, user.id)));
  };
  return { ...seeded, user, gadget, voice, sockets, ws, say, hear, mine, received, heard, logs, wakes };
}

test("the server says in `ready` that it takes notes from the Charm's apps, rings reminders, shows screens and takes notices, focus and places", async () => {
  const w = await world();
  expect(w.hear("ready")[0]).toMatchObject({
    type: "ready",
    features: ["note", "reminder", "views", "notices", "focus", "places"],
  });
});

test("a call streams the turn and interrupts TTS; hanging up leaves the run to finish in the conversation", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const w = await world({
    provider: "openai",
    async speak() {
      throw new Error("expected streaming");
    },
    async *stream(_, { signal }) {
      if (!signal) throw new Error("missing signal");
      yield new Uint8Array(16000);
      started.resolve(signal);
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    },
  });
  expect(w.hear("ready")[0]?.features).toContain("call");
  await w.say({ type: "call.start", agentId: crypto.randomUUID() });
  expect(w.hear("call.end")[0]).toMatchObject({ by: "server" });
  await w.say({ type: "call.start", agentId: w.agentId });
  expect(w.hear("call.ready")[0]).toMatchObject({ agentId: w.agentId });
  await w.say({ type: "talk.start", call: true });
  await w.sockets.message(w.ws, Buffer.alloc(32000));
  await w.say({ type: "call.end", reason: "touch" });
  await w.say({ type: "talk.end" });
  expect(w.hear("sent")).toHaveLength(0);
  await w.say({ type: "call.start", agentId: w.agentId });
  expect(w.hear("call.ready")).toHaveLength(2);
  await w.say({ type: "talk.start", call: true });
  for (let n = 0; n < 25; n++) await w.sockets.message(w.ws, Buffer.alloc(1280));
  await w.say({ type: "talk.end" });
  const [clip] = await t.db.select().from(schema.voiceClips);
  if (!clip) throw new Error("missing clip");
  expect(clip.durationMs).toBe(1000);
  await transcribeVoiceClip(w.voice, clip.id, { finalAttempt: true });
  const [question] = await w.mine();
  if (!question) throw new Error("missing transcript");
  expect(question.meta?.via).toMatchObject({ callId: expect.any(String), turn: 1 });
  const [run] = await t.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, question.id));
  if (!run) throw new Error("no call run");
  const [answer] = await t.db
    .insert(schema.messages)
    .values({
      orgId: w.orgId,
      channelId: clip.channelId,
      authorType: "agent",
      authorAgentId: w.agentId,
      body: "Agendei a reunião.",
      agentRunId: run.id,
    })
    .returning();
  if (!answer) throw new Error("missing answer");
  await t.adapters.pubsub.publish(channelTopic(clip.channelId), { type: "message.created", messageId: answer.id });
  const signal = await started.promise;
  expect(w.hear("reply")[0]).toMatchObject({ audio: -1, text: "Agendei a reunião." });
  await w.say({ type: "talk.interrupt" });
  expect(signal.aborted).toBe(true);
  await w.ws.data.session?.speaking;
  expect(w.hear("reply.end")).toHaveLength(1);
  await w.sockets.close(w.ws);
  // Hanging up is not the person pressing Stop: what they asked goes on, and its reply stays in the conversation.
  const [r] = await t.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, run.id));
  expect(r?.status).not.toBe("canceled");
  const notices = await t.db.select().from(schema.messages).where(eq(schema.messages.channelId, clip.channelId));
  expect(notices.some((m) => (m.meta?.notice as { kind?: string } | undefined)?.kind === "run_stopped")).toBe(false);
});

/** A voice that streams each reply whole: 0.5 s of speech. */
const shortVoice: VoiceOut = {
  provider: "openai",
  async speak() {
    throw new Error("expected streaming");
  },
  async *stream() {
    yield new Uint8Array(16000);
  },
};

/** One turn of the call: the person speaks, the speech engine hears it, and the run it starts. */
async function callTurn(w: Awaited<ReturnType<typeof world>>) {
  await w.say({ type: "talk.start", call: true });
  for (let n = 0; n < 25; n++) await w.sockets.message(w.ws, Buffer.alloc(1280));
  await w.say({ type: "talk.end" });
  const clips = await t.db.select().from(schema.voiceClips);
  const clip = clips.at(-1);
  if (!clip) throw new Error("missing clip");
  await transcribeVoiceClip(w.voice, clip.id, { finalAttempt: true });
  const turn = w.ws.data.session?.call?.turn;
  const question = (await w.mine()).find((m) => (m.meta?.via as { turn?: number } | undefined)?.turn === turn);
  if (!question) throw new Error("missing transcript");
  const [run] = await t.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, question.id));
  if (!run) throw new Error("no call run");
  return { clip, run };
}

/** The agent's reply to that turn, as its run posts it (`meta.endsCall` when it called `end_call`). */
async function replyTo(
  w: Awaited<ReturnType<typeof world>>,
  turn: Awaited<ReturnType<typeof callTurn>>,
  body: string,
  meta: Record<string, unknown> = {},
) {
  const [answer] = await t.db
    .insert(schema.messages)
    .values({
      orgId: w.orgId,
      channelId: turn.clip.channelId,
      authorType: "agent",
      authorAgentId: w.agentId,
      body,
      meta,
      agentRunId: turn.run.id,
    })
    .returning();
  if (!answer) throw new Error("missing answer");
  await t.adapters.pubsub.publish(channelTopic(turn.clip.channelId), { type: "message.created", messageId: answer.id });
  await Bun.sleep(100);
  await w.ws.data.session?.speaking;
  // Its run is over: the next turn starts a run of its own (no worker runs in this test).
  await t.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, turn.run.id));
}

test("the agent's end_call hangs up once the goodbye is heard, unless the person speaks again", async () => {
  const w = await world(shortVoice);
  await w.say({ type: "call.start", agentId: w.agentId });
  expect(w.hear("call.ready")).toHaveLength(1);

  // Asked by the agent alone, a reply that asks something keeps the call.
  await replyTo(w, await callTurn(w), "Enviei o relatório. Quer mais alguma coisa?", { endsCall: { by: "agent" } });
  expect(w.hear("reply").at(-1)?.text).toBe("Enviei o relatório. Quer mais alguma coisa?");
  await Bun.sleep(HANG_UP_GRACE_MS + 800);
  expect(w.hear("call.end")).toHaveLength(0);

  // The person asked to hang up, then said something real within the grace: the call goes on.
  await replyTo(w, await callTurn(w), "Até mais, Ana!", { endsCall: { by: "person" } });
  await Bun.sleep(300);
  w.heard.text = "Espera, me diz antes como fica o tempo amanhã.";
  const more = await callTurn(w);
  await Bun.sleep(HANG_UP_GRACE_MS + 800);
  expect(w.hear("call.end")).toHaveLength(0);
  expect(w.logs.find((l) => l.msg === "gadget call hang-up canceled")).toMatchObject({ why: "speech" });
  w.heard.text = "comi dois ovos";
  await replyTo(w, more, "Amanhã faz sol.");

  // Asked again, and nothing more said: the Charm hears the call is over. No marker anywhere.
  await replyTo(w, await callTurn(w), "Combinado, tchau!", { endsCall: { by: "person" } });
  await Bun.sleep(HANG_UP_GRACE_MS + 800);
  expect(w.hear("call.end")).toEqual([{ type: "call.end", agentId: w.agentId, by: "agent", text: "" }]);
  expect(w.received.every((f) => !JSON.stringify(f).includes("END_CALL"))).toBe(true);
}, 20_000);

test("the person asking to hang up ends the call once the reply is heard, though the agent wrote no end_call", async () => {
  const w = await world(shortVoice);
  await w.say({ type: "call.start", agentId: w.agentId });
  // What the agent of the lab did: a goodbye with no `end_call` (no `meta.endsCall`).
  w.heard.text = "Obrigado, Clara. Pode desligar agora.";
  await replyTo(w, await callTurn(w), "De nada. Até mais!");
  expect(w.hear("reply").at(-1)?.text).toBe("De nada. Até mais!");
  await Bun.sleep(HANG_UP_GRACE_MS + 800);
  expect(w.hear("call.end")).toEqual([{ type: "call.end", agentId: w.agentId, by: "agent", text: "" }]);
}, 20_000);

test("words that only mention hanging up keep the call", async () => {
  const w = await world(shortVoice);
  await w.say({ type: "call.start", agentId: w.agentId });
  w.heard.text = "Não desliga ainda, tenho mais uma pergunta.";
  await replyTo(w, await callTurn(w), "Claro, pode perguntar.");
  w.heard.text = "Desliga a luz da sala.";
  await replyTo(w, await callTurn(w), "Não consigo desligar a luz daqui.");
  await Bun.sleep(HANG_UP_GRACE_MS + 800);
  expect(w.hear("call.end")).toHaveLength(0);
}, 20_000);

/** A segment the Charm opens and drops: the tail of the goodbye, a cough, the room (`talk.start`, `talk.cancel`). */
async function echo(w: Awaited<ReturnType<typeof world>>) {
  await w.say({ type: "talk.start", call: true });
  for (let n = 0; n < 3; n++) await w.sockets.message(w.ws, Buffer.alloc(1280));
  await w.say({ type: "talk.cancel" });
}

test("after the goodbye, an echo, a dropped segment or a short one never keeps the call nor moves its turns", async () => {
  // Call d95d299f of the lab: the goodbye to "tchau, pode desligar" was heard, a segment opened on its tail (a board
  // with no echo cancelling), and the call stayed until the red button. Its turns skipped numbers the same way.
  const w = await world(shortVoice);
  await w.say({ type: "call.start", agentId: w.agentId });
  await replyTo(w, await callTurn(w), "Claro, anotei.");
  await echo(w);
  expect(w.ws.data.session?.call?.turn).toBe(1);
  w.heard.text = "Tchau, pode desligar.";
  await replyTo(w, await callTurn(w), "Combinado, até a próxima. Foi bom falar com você, tenha um ótimo dia!");
  expect(w.ws.data.session?.call?.turn).toBe(2);
  await Bun.sleep(200);
  await echo(w);
  // A segment too short to hear, sent whole (`talk.end` under the shortest speech).
  await w.say({ type: "talk.start", call: true });
  await w.sockets.message(w.ws, Buffer.alloc(1280));
  await w.say({ type: "talk.end" });
  expect(w.ws.data.session?.call?.turn).toBe(2);
  await Bun.sleep(HANG_UP_GRACE_MS + 800);
  expect(w.hear("call.end")).toEqual([{ type: "call.end", agentId: w.agentId, by: "agent", text: "" }]);
  const said = w.logs.map((l) => l.msg);
  expect(said).toContain("gadget call hang-up held");
  expect(w.logs.filter((l) => l.msg === "gadget call segment dropped").map((l) => l.kind)).toEqual([
    "noise",
    "noise",
    "short",
  ]);
  expect(w.logs.find((l) => l.msg === "gadget call hang-up resumed")).toMatchObject({ why: "noise" });
  expect(w.logs.find((l) => l.msg === "gadget call heard" && l.turn === 2)).toMatchObject({ asks_hang_up: true });
  expect(w.logs.find((l) => l.msg === "gadget call hang-up set")).toMatchObject({ turn: 2, by: "person" });
  expect(w.logs.find((l) => l.msg === "gadget call ended")).toMatchObject({ by: "agent", turns: 2 });
  // No transcript in the logs: only sizes.
  expect(JSON.stringify(w.logs)).not.toContain("desligar");
}, 20_000);

test("a segment opened before the reply to the request keeps the turns matched, and the call still ends", async () => {
  // The other half of the lab's failure: the turn count moved between what the person said and the reply to it.
  const w = await world(shortVoice);
  await w.say({ type: "call.start", agentId: w.agentId });
  w.heard.text = "Pode desligar.";
  const turn = await callTurn(w);
  await echo(w);
  await replyTo(w, turn, "Até mais!");
  expect(w.hear("reply").at(-1)?.text).toBe("Até mais!");
  await Bun.sleep(HANG_UP_GRACE_MS + 800);
  expect(w.hear("call.end")).toEqual([{ type: "call.end", agentId: w.agentId, by: "agent", text: "" }]);
}, 20_000);

test("a tchau after the goodbye, or a segment with no words, lets the call end", async () => {
  // Call 82a0ed1a of the lab: the person answered the goodbye and the call waited for the red button.
  const w = await world(shortVoice);
  await w.say({ type: "call.start", agentId: w.agentId });
  w.heard.text = "Obrigado, pode desligar.";
  await replyTo(w, await callTurn(w), "De nada, até logo!");
  await Bun.sleep(200);
  w.heard.text = "Tchau, valeu!";
  await callTurn(w);
  await Bun.sleep(HANG_UP_GRACE_MS + 800);
  expect(w.hear("call.end")).toEqual([{ type: "call.end", agentId: w.agentId, by: "agent", text: "" }]);
  expect(w.logs.find((l) => l.msg === "gadget call hang-up resumed")).toMatchObject({ why: "courtesy" });

  // Nothing heard in the segment after the goodbye (the speech engine found no words): the same.
  const v = await world(shortVoice);
  await v.say({ type: "call.start", agentId: v.agentId });
  v.heard.text = "Pode encerrar a ligação.";
  await replyTo(v, await callTurn(v), "Tchau!");
  await v.say({ type: "talk.start", call: true });
  for (let n = 0; n < 25; n++) await v.sockets.message(v.ws, Buffer.alloc(1280));
  await v.say({ type: "talk.end" });
  const clip = (await t.db.select().from(schema.voiceClips)).at(-1);
  if (!clip) throw new Error("missing clip");
  v.heard.text = "";
  await transcribeVoiceClip(v.voice, clip.id, { finalAttempt: true });
  await Bun.sleep(HANG_UP_GRACE_MS + 800);
  expect(v.hear("call.end")).toEqual([{ type: "call.end", agentId: v.agentId, by: "agent", text: "" }]);
  expect(v.logs.find((l) => l.msg === "gadget call hang-up resumed")).toMatchObject({ why: "empty" });
}, 30_000);

test("only real speech holds anything: courtesies and nothing are no answer", () => {
  for (const said of ["Tchau!", "Tchau, Clara.", "Valeu, obrigado. Tchau tchau.", "obrigada", "", "Ok."])
    expect([said, onlyCourtesy(said, ["Clara"])]).toEqual([said, true]);
  for (const said of ["Espera, mais uma coisa.", "Tchau. Ah, me lembra do médico amanhã.", "Qual a previsão?"])
    expect([said, heardKind(said, ["Clara"])]).toEqual([said, "speech"]);
  expect(heardKind("Tchau, pode desligar.", ["Clara"])).toBe("request");
  expect(heardKind("Valeu!", ["Clara"])).toBe("courtesy");
});

test("a request to hang up is the last sentence, in plain words, about the call and nothing else", () => {
  for (const said of [
    "Obrigado, Clara. Pode desligar agora.",
    "Pode desligar.",
    "desliga",
    "Tchau, pode encerrar.",
    "Pode encerrar a ligação, obrigado.",
    "Valeu, Clara, pode desligar",
    "Já pode desligar a chamada",
    "Ok, então desliga aí.",
    "Pode finalizar a ligação.",
    "Thanks. You can hang up now.",
    "Okay, end the call please.",
    "Era isso. Tchau, pode desligar!",
  ])
    expect([said, asksToHangUp(said, ["Clara"])]).toEqual([said, true]);
  for (const said of [
    "Não desliga ainda.",
    "Pode desligar a luz da sala?",
    "Desliga o alarme.",
    "Como eu desligo o Charm?",
    "Pode desligar, não, espera.",
    "Pode desligar. Na verdade, me fala o clima antes.",
    "Lembra de desligar o forno às seis.",
    "Ele pediu para desligar.",
    "Eu vou desligar o computador.",
    "Don't hang up yet.",
    "Termina o relatório.",
    "Encerra a reunião das três.",
    "",
  ])
    expect([said, asksToHangUp(said, ["Clara"])]).toEqual([said, false]);
});

test("a call keeps its timings and waits out the grace before it hangs up", async () => {
  const metrics: Record<string, unknown>[] = [];
  const call = new GadgetCall("agent", {
    ...createLogger("error"),
    info: (msg, fields) => {
      if (msg === "gadget call turn" || msg === "gadget call ended") metrics.push(fields ?? {});
    },
  });
  let ended = false;
  call.finish(() => {
    ended = true;
  }, 0);
  const old = call.output.signal;
  call.hearing();
  expect(call.turn).toBe(0);
  call.sent();
  expect(old.aborted).toBe(true);
  expect(call.output.signal.aborted).toBe(false);
  call.quiet(100, true);
  call.reply(560);
  call.quiet(performance.now(), false);
  const begin = performance.now();
  await new Promise<void>((resolve) => call.finish(resolve, 0));
  expect(performance.now() - begin).toBeGreaterThanOrEqual(HANG_UP_GRACE_MS - 10);
  expect(ended).toBe(false);
  call.close("agent");
  expect(metrics[0]).toMatchObject({ callId: call.id, turn: 1, reply_ms: 460 });
  expect(Number(metrics[1]?.max_silence_ms)).toBeGreaterThanOrEqual(HANG_UP_GRACE_MS - 10);
});

test("a note from the stopwatch is the person's message from the Charm, in their DM with the agent, and says it was sent", async () => {
  const w = await world();
  await w.say({ type: "note", agentId: w.agentId, app: "cronometro", text: "  Cronômetro: 12:34,5 · 3 voltas  " });
  expect(w.hear("sent").at(-1)).toMatchObject({ agentId: w.agentId });
  const [note] = await w.mine();
  expect(note?.body).toBe("Cronômetro: 12:34,5 · 3 voltas");
  expect(note?.origin).toBe("surface");
  // As what the person says on the Charm: their own words, "via Charm" in the app, the app's name for the agent.
  expect(note?.meta).toMatchObject({
    ownWords: true,
    via: { kind: "app", name: "Charm", gadgetId: w.gadget.id, app: "cronometro" },
  });
  expect(w.hear("error")).toHaveLength(0);
});

test("a note the server can't post says why on the Charm's screen, in full, and posts nothing", async () => {
  const w = await world();
  // An agent the Charm's list no longer has: a short line (no screen of that agent to show it on).
  await w.say({ type: "note", agentId: crypto.randomUUID(), app: "cronometro", text: "1:00" });
  expect(w.hear("error").at(-1)).toMatchObject({ code: "note_agent", message: "Agente fora da lista deste Charm" });
  // The rest: on the agent's own screen, the reason and what to do.
  const cases: [Record<string, unknown>, string, string][] = [
    [{ app: "Cronômetro!", text: "1:00" }, "note_app", "Atualize o Charm"],
    [{ app: "cronometro", text: "   " }, "note_empty", "nada foi enviado"],
    [{ app: "cronometro", text: "x".repeat(CHARM_NOTE_MAX + 1) }, "note_long", "Fale em vez"],
  ];
  for (const [frame, code, why] of cases) {
    await w.say({ type: "note", agentId: w.agentId, ...frame });
    const failed = w.hear("failed").at(-1);
    expect(failed).toMatchObject({ agentId: w.agentId, title: "Não anotei", code });
    expect(String(failed?.text)).toContain(why);
  }
  expect(w.hear("sent")).toHaveLength(0);
  expect(await w.mine()).toHaveLength(0);
});

test("speech from the Charm wakes the workers once its clip waits, so its words are heard without the outbox's tick", async () => {
  const w = await world();
  await w.say({ type: "select", agentId: w.agentId });
  await w.say({ type: "talk.start" });
  await w.sockets.message(w.ws, new Uint8Array(16_000 * 2).buffer as unknown as Buffer);
  await w.say({ type: "talk.end" });
  expect(w.hear("sent")).toHaveLength(1);
  expect(w.wakes).toHaveLength(1);
  expect(await w.wakes[0]).toContain(VOICE_JOB);
  // Speech too short to hear is no clip: nothing waits, nothing is woken.
  await w.say({ type: "talk.start" });
  await w.sockets.message(w.ws, new Uint8Array(320).buffer as unknown as Buffer);
  await w.say({ type: "talk.end" });
  expect(w.wakes).toHaveLength(1);
});

test("what is said in the calorie counter reaches the agent with the app's name; plain speech carries none", async () => {
  const w = await world();
  await w.say({ type: "select", agentId: w.agentId });
  const speak = async (app?: string) => {
    await w.say({ type: "talk.start", ...(app ? { app } : {}) });
    await w.sockets.message(w.ws, new Uint8Array(16_000 * 2).buffer as unknown as Buffer);
    await w.say({ type: "talk.end" });
  };
  await speak("calorias");
  await speak();
  expect(w.hear("sent")).toHaveLength(2);
  const clips = await t.db.select().from(schema.voiceClips);
  expect(clips).toHaveLength(2);
  for (const clip of clips) await transcribeVoiceClip(w.voice, clip.id, { finalAttempt: true });
  const said = (await w.mine()).map((m) => m.meta?.via as Record<string, unknown>);
  expect(said.filter((via) => via?.app === "calorias")).toHaveLength(1);
  expect(said.every((via) => via?.gadgetId === w.gadget.id && via.name === "Charm")).toBe(true);
});
