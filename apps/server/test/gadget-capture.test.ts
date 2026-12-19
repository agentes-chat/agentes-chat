import { afterEach, expect, test } from "bun:test";
import { channelTopic, type SpeechEngine, type SpeechProviderId, type VoiceOut } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import {
  CHARM_REC_RECAP_JOB,
  CHARM_SHORTCUTS,
  confirmGadgetPairing,
  gadgetPeers,
  openPersonAgentDm,
  pollGadgetPairing,
  postCharmRecap,
  startGadgetPairing,
  transcribeVoiceClip,
  type VoiceDeps,
  type VoiceLimits,
} from "@agenteschat/engine";
import { createLogger } from "../src/logger";
import { createGadgetSockets, type GadgetSocketData } from "../src/realtime/gadgets";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

/**
 * What a Charm captures (ADR 0320): its shortcuts, listed in `ready` to a firmware that keeps them, whose speech goes
 * to the shortcut's agent, and speech kept on the Charm while it was offline, sent later with when it was said.
 */

let t: TestServer;
afterEach(async () => {
  const current = t;
  t = undefined as unknown as TestServer;
  await current?.close();
});

/** A speech engine that hears `words` every time. */
const hears = (words: { text: string }): SpeechEngine => ({
  id: "groq" as SpeechProviderId,
  model: "fake",
  nanoUsdPerHour: 0,
  minBilledSeconds: 0,
  async file() {
    return { text: words.text };
  },
});

/** The voice deps of the last world, for a test that hears its clips itself. */
let voiceOf: () => VoiceDeps;

/** A second of speech, as the Charm sends it (16-bit PCM at 16 kHz). */
const SECOND = () => new Uint8Array(16_000 * 2).buffer as unknown as Buffer;

/** A paired Charm of Ana's, a workspace with an agent, and a way to connect it announcing `features`. */
async function world(options: { voice?: boolean; limits?: VoiceLimits; voiceOut?: VoiceOut } = {}) {
  t = await createTestServer();
  const b = browser(t);
  await signUp(b, "ana@example.com");
  const seeded = await seedOrg(b);
  const [user] = await t.db.select().from(schema.users).where(eq(schema.users.email, "ana@example.com"));
  if (!user) throw new Error("no user");
  const deps = { db: t.db, pubsub: t.adapters.pubsub, publicUrl: t.config.PUBLIC_URL };
  const started = await startGadgetPairing(deps, { model: "Test", firmware: "0.40.0" }, "203.0.113.90");
  await confirmGadgetPairing(deps, user.id, seeded.orgId, started.userCode);
  const [gadget] = await t.db.select().from(schema.gadgets);
  if (!gadget) throw new Error("no gadget");
  const { token } = (await pollGadgetPairing(
    { ...deps, now: () => new Date(Date.now() + 5_000) },
    started.deviceCode,
  )) as { token: string };
  const heard = { text: "gastei trinta reais no mercado" };
  const voice: VoiceDeps = {
    ...(t.engine.voice as VoiceDeps),
    engines: () => [hears(heard)],
    ...(options.limits ? { limits: options.limits } : {}),
  };
  const sockets = createGadgetSockets({
    db: t.db,
    pubsub: t.adapters.pubsub,
    voice: () => (options.voice === false ? undefined : voice),
    voiceOut: () => options.voiceOut ?? null,
    log: createLogger("error"),
  });
  const charm = async (features: string[]) => {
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
    await say({ type: "hello", token, firmware: "0.40.0", stream: true, features });
    /** Speech said on the Charm: `talk.start` with `fields`, `seconds` of it, `talk.end`. */
    const speak = async (fields: Record<string, unknown>, seconds = 1) => {
      await say({ type: "talk.start", ...fields });
      for (let i = 0; i < seconds; i++) await sockets.message(ws, SECOND());
      await say({ type: "talk.end" });
    };
    const session = () => (ws.data as GadgetSocketData).session;
    return { received, say, speak, session, hear: (type: string) => received.filter((f) => f.type === type) };
  };
  const rightHand = (await gadgetPeers(t.db, gadget)).find((p) => p.rightHand);
  if (!rightHand) throw new Error("no right hand");
  /** Ana's messages in her DM with `agentId`, once every clip waiting is heard. */
  const said = async (agentId: string) => {
    for (const clip of await t.db.select().from(schema.voiceClips).where(eq(schema.voiceClips.status, "pending")))
      await transcribeVoiceClip(voice, clip.id, { finalAttempt: true });
    const dm = await openPersonAgentDm(t.db, seeded.orgId, user.id, agentId);
    return t.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.channelId, dm.id), eq(schema.messages.authorUserId, user.id)));
  };
  voiceOf = () => voice;
  return { ...seeded, b, user, gadget, charm, rightHand, said, heard };
}

test("`ready` lists the shortcuts only to a firmware that keeps them, and the queue only where speech is heard", async () => {
  const w = await world();
  // What every Charm hears, whatever it announced: the apps' notes, reminders, screens and notices (ADR 0321, 0322).
  const base = ["note", "reminder", "views", "notices", "focus", "places"];
  const old = await w.charm(["find", "reminder"]);
  expect(old.hear("ready")[0]?.features).toEqual(base);
  expect(old.hear("ready")[0]?.shortcuts).toBeUndefined();
  const charm = await w.charm(["find", "reminder", "shortcuts", "queue"]);
  const ready = charm.hear("ready")[0];
  expect(ready?.features).toEqual([...base, "shortcuts", "queue"]);
  expect(ready?.shortcuts).toEqual(CHARM_SHORTCUTS.map((s) => ({ ...s })));
  // A server that hears no speech keeps nothing said offline: the Charm then says so instead of keeping it.
  await t.close();
  const deaf = await world({ voice: false });
  const quiet = await deaf.charm(["shortcuts", "queue"]);
  expect(quiet.hear("ready")[0]?.features).toEqual([...base, "shortcuts"]);
});

test("speech said in a shortcut goes to the right hand, whichever agent the Charm shows, with the shortcut's name", async () => {
  const w = await world();
  const charm = await w.charm(["shortcuts"]);
  await charm.say({ type: "select", agentId: w.agentId });
  await charm.speak({ app: "gastos" });
  expect(charm.hear("sent").at(-1)).toMatchObject({ agentId: w.rightHand.agentId });
  const [message] = await w.said(w.rightHand.agentId);
  expect(message?.body).toBe("gastei trinta reais no mercado");
  expect(message?.meta).toMatchObject({ via: { name: "Charm", gadgetId: w.gadget.id, app: "gastos" } });
  // Plain speech still goes to the agent the Charm shows.
  await charm.speak({});
  expect(charm.hear("sent").at(-1)).toMatchObject({ agentId: w.agentId });
  expect(await w.said(w.agentId)).toHaveLength(1);
});

test("speech kept offline is posted once with when it was said, acknowledged by its id, its answer never spoken", async () => {
  const w = await world();
  const charm = await w.charm(["shortcuts", "queue"]);
  const at = Math.floor(Date.now() / 1000) - 3600;
  const kept = { app: "gastos", queued: true, at, id: "q-0001-abcdef" };
  await charm.speak(kept);
  expect(charm.hear("sent").at(-1)).toEqual({ type: "sent", agentId: w.rightHand.agentId, id: "q-0001-abcdef" });
  // The `sent` was lost and the Charm sends it again: the same clip, acknowledged again, posted once.
  await charm.speak(kept);
  expect(charm.hear("sent").filter((f) => f.id === "q-0001-abcdef")).toHaveLength(2);
  expect(await t.db.select().from(schema.voiceClips)).toHaveLength(1);
  const [message] = await w.said(w.rightHand.agentId);
  expect(message?.meta).toMatchObject({
    via: { app: "gastos", queued: true, saidAt: new Date(at * 1000).toISOString() },
  });
  // A Charm without a clock (0) or one far ahead of ours: the time it arrived stands for when it was said.
  await charm.say({ type: "select", agentId: w.agentId });
  const before = Date.now();
  await charm.speak({ queued: true, at: 0, id: "q-0002-abcdef" });
  await charm.speak({ queued: true, at: at + 86_400 * 2, id: "q-0003-abcdef" });
  const late = (await w.said(w.agentId)).map((m) => String((m.meta?.via as { saidAt?: string } | undefined)?.saidAt));
  expect(late).toHaveLength(2);
  for (const saidAt of late) expect(Date.parse(saidAt)).toBeGreaterThanOrEqual(before - 1000);
});

test("a kept speech the server refuses says why and whether the Charm keeps it to send again", async () => {
  const w = await world();
  const charm = await w.charm(["queue"]);
  // Said in no shortcut, with no agent picked yet: nobody to hear it.
  await charm.speak({ queued: true, at: 0, id: "q-nobody-001" });
  expect(charm.hear("error").at(-1)).toMatchObject({ code: "voice_refused", id: "q-nobody-001", retry: false });
  await charm.say({ type: "select", agentId: w.agentId });
  // Too short to hear: dropped, with the reason.
  await charm.say({ type: "talk.start", queued: true, at: 0, id: "q-short-0001" });
  await charm.say({ type: "talk.end" });
  expect(charm.hear("error").at(-1)).toMatchObject({ code: "voice_refused", id: "q-short-0001", retry: false });
  expect(String(charm.hear("error").at(-1)?.message)).toContain("curta");
  // Past the day's voice limit (a second of speech already over it): kept on the Charm for later.
  await t.close();
  const limited = await world({
    limits: { personMinutesPerDay: 0.01, orgMinutesPerMember: 0, orgMinMinutesPerDay: 0 },
  });
  const full = await limited.charm(["queue"]);
  await full.say({ type: "select", agentId: limited.agentId });
  await full.speak({});
  expect(full.hear("sent")).toHaveLength(1);
  await full.speak({ queued: true, at: 0, id: "q-limit-0001" });
  const refused = full.hear("error").at(-1);
  expect(refused).toMatchObject({ code: "voice_refused", id: "q-limit-0001" });
  expect(full.hear("sent")).toHaveLength(1);
  expect(refused?.retry).toBe(true);
  // An id that isn't one: plain speech, answered as ever.
  await full.speak({ queued: true, at: 0, id: "x" });
  expect(full.hear("error").at(-1)?.id).toBeUndefined();
});

test("the answer to a kept speech shows on the Charm as text: what it says may find the person elsewhere", async () => {
  const spoken: string[] = [];
  const voiceOut: VoiceOut = {
    provider: "openai",
    async speak(text) {
      spoken.push(text);
      return new Uint8Array(3200);
    },
    async *stream(text) {
      spoken.push(text);
      yield new Uint8Array(3200);
    },
  };
  const w = await world({ voiceOut });
  const charm = await w.charm(["shortcuts", "queue"]);
  await charm.speak({ app: "gastos", queued: true, at: Math.floor(Date.now() / 1000) - 600, id: "q-reply-0001" });
  const [question] = await w.said(w.rightHand.agentId);
  if (!question) throw new Error("no message");
  const [run] = await t.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, question.id));
  if (!run) throw new Error("no run");
  const [answer] = await t.db
    .insert(schema.messages)
    .values({
      orgId: w.orgId,
      channelId: question.channelId,
      authorType: "agent",
      authorAgentId: w.rightHand.agentId,
      body: "Anotei R$ 30 em mercado.",
      agentRunId: run.id,
    })
    .returning();
  if (!answer) throw new Error("no answer");
  await t.adapters.pubsub.publish(channelTopic(question.channelId), { type: "message.created", messageId: answer.id });
  await Bun.sleep(100);
  await charm.session()?.speaking;
  expect(charm.hear("reply").at(-1)).toMatchObject({
    agentId: w.rightHand.agentId,
    text: "Anotei R$ 30 em mercado.",
    audio: 0,
  });
  expect(spoken).toHaveLength(0);
});

test("a recording's segments become words on the recording, no message; its minutes are a card, and the Charm told", async () => {
  const w = await world();
  const charm = await w.charm(["rec"]);
  expect(charm.hear("ready")[0]?.features).toContain("rec");
  const id = "rec-0001-abcdefghij";
  await charm.say({ type: "rec.start", id, at: Math.floor(Date.now() / 1000) - 120 });
  expect(charm.hear("rec.state").at(-1)).toEqual({ type: "rec.state", id, state: "live" });
  // The second segment first, then the first, then the first again (its `sent` was lost): stored once each.
  await charm.speak({ rec: id, seq: 2, ms: 30_000 }, 2);
  await charm.speak({ rec: id, seq: 1, ms: 0 }, 2);
  await charm.speak({ rec: id, seq: 1, ms: 0 }, 2);
  expect(charm.hear("sent").map((f) => f.seq)).toEqual([2, 1, 1]);
  expect(await t.db.select().from(schema.voiceClips)).toHaveLength(2);
  // A malformed segment is not heard at all.
  await charm.speak({ rec: "x", seq: 3 });
  expect(await t.db.select().from(schema.voiceClips)).toHaveLength(2);
  // Heard: on the recording, never a message in the DM.
  const words = ["", "vamos fechar com o fornecedor novo", "e o prazo fica para sexta, a Ana faz o orçamento"];
  for (const clip of await t.db.select().from(schema.voiceClips)) {
    w.heard.text = words[Number(clip.via?.seq)] ?? "";
    await transcribeVoiceClip(voiceOf(), clip.id, { finalAttempt: true });
  }
  expect(await w.said(w.rightHand.agentId)).toHaveLength(0);
  const segments = await t.db.select().from(schema.charmRecordingSegments);
  expect(segments.map((s) => s.state)).toEqual(["done", "done"]);
  await charm.say({ type: "rec.stop", id, segments: 2 });
  expect(charm.hear("rec.state").at(-1)).toMatchObject({ id, state: "ended" });
  const [job] = await t.db.select().from(schema.outbox).where(eq(schema.outbox.kind, CHARM_REC_RECAP_JOB));
  expect(job?.payload).toMatchObject({ recordingId: segments[0]?.recordingId });
  // The minutes, on a model that answers with the card's parts.
  const minutes = {
    title: "Fornecedor novo",
    summary: "Decidiram fechar com o fornecedor novo.",
    actionItems: [{ text: "Fazer o orçamento", owner: `u:${w.user.id}`, due: null }],
    decisions: ["Fechar com o fornecedor novo"],
    sections: [],
    minutes: "Fornecedor novo\n\nDecidiram fechar com o fornecedor novo.",
  };
  const asked: string[] = [];
  await postCharmRecap(
    {
      db: t.db,
      pubsub: t.adapters.pubsub,
      gateway: {
        complete: async (input: { messages: { content: unknown }[] }) => {
          asked.push(String(input.messages[0]?.content));
          return { text: JSON.stringify(minutes) } as never;
        },
      } as never,
      resolveModel: async () => "fake-model",
    },
    String(segments[0]?.recordingId),
  );
  expect(asked[0]).toContain("[0:00] vamos fechar com o fornecedor novo");
  expect(asked[0]).toContain("[0:30] e o prazo fica para sexta");
  const [card] = await w
    .said(w.rightHand.agentId)
    .then(() => t.db.select().from(schema.messages).where(eq(schema.messages.authorAgentId, w.rightHand.agentId)));
  expect(card?.body).toContain("Decidiram fechar");
  expect(card?.meta?.charmRecap).toMatchObject({
    title: "Fornecedor novo",
    actionItems: [{ text: "Fazer o orçamento", owner: { kind: "person", id: w.user.id } }],
    state: "posted",
  });
  await Bun.sleep(50);
  expect(charm.hear("rec.done").at(-1)).toEqual({
    type: "rec.done",
    id,
    title: "Fornecedor novo",
    summary: minutes.summary,
  });
  // Told once: a new connection hears nothing more of it.
  const again = await w.charm(["rec"]);
  await Bun.sleep(50);
  expect(again.hear("rec.done")).toHaveLength(0);
  // In the app, for whoever reads the DM: what was heard, and Make tasks, once from any device.
  const base = `/api/app/organizations/${w.orgId}/charm-recordings/${segments[0]?.recordingId}`;
  const transcript = (await (await w.b(`${base}/transcript`)).json()) as { items: { text: string; startMs: number }[] };
  expect(transcript.items).toMatchObject([
    { text: words[1], startMs: 0 },
    { text: words[2], startMs: 30_000 },
  ]);
  for (const _ of [1, 2]) {
    const made = await w.b(`${base}/tasks`, { json: {} });
    expect(made.status).toBe(200);
    expect(((await made.json()) as { state: string }).state).toBe("tasks_made");
  }
  expect(await t.db.select().from(schema.issues).where(eq(schema.issues.orgId, w.orgId))).toHaveLength(1);
  const stranger = (await w.b(`/api/app/organizations/${w.orgId}/charm-recordings/${crypto.randomUUID()}/transcript`))
    .status;
  expect(stranger).toBe(404);
});

test("past the voice limit a segment's audio is held and its words wait; the Charm hears why", async () => {
  const w = await world({ limits: { personMinutesPerDay: 0.01, orgMinutesPerMember: 0, orgMinMinutesPerDay: 0 } });
  const charm = await w.charm(["rec"]);
  const id = "rec-0002-abcdefghij";
  await charm.speak({ rec: id, seq: 1 }, 2);
  await charm.speak({ rec: id, seq: 2 }, 2);
  expect(charm.hear("sent").map((f) => f.seq)).toEqual([1, 2]);
  expect(charm.hear("rec.state").at(-1)).toMatchObject({ id, state: "live", why: expect.stringContaining("Limite") });
  const segments = await t.db.select().from(schema.charmRecordingSegments);
  expect(segments.map((s) => s.state).sort()).toEqual(["held", "pending"]);
});
