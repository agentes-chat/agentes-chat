/**
 * The Charm's voice turn, end to end on the real server code, with the outside services replaced by fakes that take a
 * fixed, configurable time: how long from the person letting go of the button (`talk.end`) until the Charm gets the
 * first packet of the reply's voice, and where that time went.
 *
 *   bun apps/server/scripts/charm-latency.ts [--turns 12] [--mode ptt|call] [--json]
 *     [--stt-ms 350] [--ttft-ms 900] [--tok-ms 16] [--tts-ms 300] [--reply long|short]
 *
 * What is real: the gadget socket (`createGadgetSockets`), the voice clip and its blob, the outbox with the workers'
 * own loop (`startWorkers`), the transcription job, the person's message, the run (router, context, the Model Gateway,
 * the executor), the reply's delivery to the Charm and its voice encoded in Opus. The database is the
 * tests' in-memory PGlite. What is faked, always the same way so that two runs compare:
 *   - speech to text: `--stt-ms` plus 40 ms a second of speech, as a synchronous engine (Groq's Whisper) answers;
 *   - the model: its first token after `--ttft-ms`, then one token (about 4 characters) every `--tok-ms`;
 *   - text to speech: its first piece `--tts-ms` after the request, then PCM at the rate asked, 150 ms of it every 10 ms.
 * Every turn says the same 2.4 s of speech and gets the same reply (`REPLIES`).
 */
import { parseArgs } from "node:util";
import { loadOpus, type SpeechEngine, type SpeechProviderId, type VoiceOut } from "@agenteschat/adapters";
import { desc, eq, schema } from "@agenteschat/db";
import {
  confirmGadgetPairing,
  enableCaches,
  percentile,
  pollGadgetPairing,
  startGadgetPairing,
  type VoiceDeps,
} from "@agenteschat/engine";
import { createLogger } from "../src/logger";
import { createGadgetSockets, type GadgetSocketData } from "../src/realtime/gadgets";
import { startWorkers } from "../src/workers";
import { browser, createTestServer, seedOrg, signUp } from "../test/harness";

const { values } = parseArgs({
  options: {
    turns: { type: "string", default: "12" },
    mode: { type: "string", default: "ptt" },
    json: { type: "boolean", default: false },
    "stt-ms": { type: "string", default: "350" },
    "ttft-ms": { type: "string", default: "900" },
    "tok-ms": { type: "string", default: "16" },
    "tts-ms": { type: "string", default: "300" },
    reply: { type: "string", default: "long" },
  },
});
const TURNS = Number(values.turns);
const CALL = values.mode === "call";
const STT_MS = Number(values["stt-ms"]);
const TTFT_MS = Number(values["ttft-ms"]);
const TOK_MS = Number(values["tok-ms"]);
const TTS_MS = Number(values["tts-ms"]);

/** What the agent answers, every turn: a typical spoken reply (three sentences) or a short one. */
const REPLIES = {
  long:
    "Claro! Amanhã de manhã a previsão é de sol entre nuvens, com mínima de dezessete e máxima de vinte e seis graus. " +
    "À tarde pode chover rápido perto das quatro, então vale levar um guarda-chuva pequeno. " +
    "Quer que eu te lembre disso amanhã às oito?",
  short: "Pronto, anotei: dois ovos no café da manhã.",
} as const;
const REPLY = REPLIES[values.reply === "short" ? "short" : "long"];
const HEARD = "como vai estar o tempo amanhã?";
/** 2.4 s of speech at 16 kHz in 40 ms frames, sent as the Charm does in Opus packets: a quiet tone, the same every turn. */
const SPEECH_FRAMES = Array.from({ length: 60 }, (_, f) => {
  const pcm = new Int16Array(640);
  for (let i = 0; i < pcm.length; i++)
    pcm[i] = Math.round(2000 * Math.sin(((f * 640 + i) / 16000) * 2 * Math.PI * 220));
  return new Uint8Array(pcm.buffer);
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A fixed sequence in [0, 1) (mulberry32, seed 1): the pauses between turns, the same in every run. */
const pauses = (() => {
  let a = 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
})();

/** A synchronous speech engine: the whole clip in, its words out after a fixed time plus a little per second. */
const speech: SpeechEngine = {
  id: "groq" as SpeechProviderId,
  model: "fake",
  nanoUsdPerHour: 0,
  minBilledSeconds: 0,
  async file({ audio }) {
    const seconds = Math.max(0, (audio.byteLength - 44) / 32000);
    await sleep(STT_MS + seconds * 40);
    return { text: HEARD };
  },
};

/** A text-to-speech service: the first piece after `TTS_MS`, then 16 kHz PCM, 150 ms of it every 10 ms. */
const voiceOut: VoiceOut = {
  provider: "openai",
  async speak() {
    throw new Error("the Charm streams");
  },
  async *stream(text, { signal }) {
    await sleep(TTS_MS);
    // About 15 characters a second of speech, 16 kHz 16-bit mono: pieces of 150 ms.
    const pieces = Math.ceil(((text.length / 15) * 1000) / 150);
    for (let i = 0; i < pieces; i++) {
      if (signal?.aborted) return;
      yield new Uint8Array(4800);
      await sleep(10);
    }
  },
};

// The per-process caches, on as in the server (`startServer`); the tests keep them off.
enableCaches();
const t = await createTestServer({
  reply: () => ({ chunks: REPLY.match(/.{1,4}/gsu) ?? [REPLY] }),
});
// The model: the fake's words, spaced as a real stream comes. Wrapped here, so the gateway and the executor are real.
const fakeStream = t.provider.stream.bind(t.provider);
t.provider.stream = async (request, options) => {
  const deltas: string[] = [];
  const result = await fakeStream(request, { ...options, onDelta: (d: string) => deltas.push(d) });
  await sleep(TTFT_MS);
  for (const [i, d] of deltas.entries()) {
    if (i > 0) await sleep(TOK_MS);
    options.onDelta(d);
  }
  return result;
};

const b = browser(t);
await signUp(b, "ana@example.com");
const seeded = await seedOrg(b);
const [user] = await t.db.select().from(schema.users).where(eq(schema.users.email, "ana@example.com"));
if (!user) throw new Error("no user");
const deps = { db: t.db, pubsub: t.adapters.pubsub, publicUrl: t.config.PUBLIC_URL };
const started = await startGadgetPairing(deps, { model: "Bench", firmware: "0.30.0" }, "203.0.113.50");
await confirmGadgetPairing(deps, user.id, seeded.orgId, started.userCode);
const { token } = (await pollGadgetPairing(
  { ...deps, now: () => new Date(Date.now() + 5_000) },
  started.deviceCode,
)) as { token: string };

const quiet = createLogger("error");
const logs: { msg: string; [k: string]: unknown }[] = [];
const log = { ...quiet, info: (msg: string, fields?: Record<string, unknown>) => logs.push({ msg, ...fields }) };
// The transcription job reads the engine's own voice deps: the fake speech engine goes there, for the socket and the job.
const voice = t.engine.voice as VoiceDeps;
voice.engines = () => [speech];
const workers = startWorkers({ db: t.db, handlers: t.engine.handlers, pubsub: t.adapters.pubsub, log: quiet });
const sockets = createGadgetSockets({
  db: t.db,
  pubsub: t.adapters.pubsub,
  voice: () => voice,
  voiceOut: () => voiceOut,
  log,
  decisions: () => ({ wake: workers.wakeAll }),
  // As `startServer` wires it (a revision without it ignores it).
  wakeWorkers: workers.wakeAll,
} as Parameters<typeof createGadgetSockets>[0]);

/** When each kind of frame first came in this turn (ms since `talk.end`). */
let marks: Record<string, number> = {};
let t0 = 0;
let wall0 = 0;
let firstAudio = Promise.withResolvers<void>();
let ended = Promise.withResolvers<void>();
const ws = {
  data: { kind: "gadget", session: null } as GadgetSocketData,
  readyState: 1,
  send: (data: string | Uint8Array) => {
    const at = performance.now() - t0;
    if (typeof data !== "string") {
      if (marks.audio === undefined) {
        marks.audio = at;
        firstAudio.resolve();
      }
      return;
    }
    const frame = JSON.parse(data) as { type: string };
    if (marks[frame.type] === undefined) marks[frame.type] = at;
    if (frame.type === "reply.end") ended.resolve();
  },
  close: () => undefined,
} as unknown as Parameters<typeof sockets.open>[0];
sockets.open(ws);
const say = (frame: Record<string, unknown>) => sockets.message(ws, JSON.stringify(frame));
// As the Charm's firmware says it: Opus both ways where the host has libopus.
const opus = await loadOpus();
if (!opus) throw new Error("the benchmark needs libopus, as the Charm's server has it");
const upEncoder = opus.encoder(16000);
const SPEECH_PACKETS = SPEECH_FRAMES.map((f) => upEncoder.encode(new Int16Array(f.buffer)));
upEncoder.close();
await say({
  type: "hello",
  token,
  firmware: "0.30.0",
  stream: true,
  formats: ["opus"],
  features: ["find", "decisions2", "steps", "call"],
});
await say({ type: "select", agentId: seeded.agentId });
if (CALL) await say({ type: "call.start", agentId: seeded.agentId });

/** The last line the server logged with this message, its fields as numbers. */
const lastLog = (msg: string) => [...logs].reverse().find((l) => l.msg === msg) as Record<string, number> | undefined;
const rows: Record<string, number>[] = [];
for (let turn = 0; turn < TURNS; turn++) {
  marks = {};
  firstAudio = Promise.withResolvers<void>();
  ended = Promise.withResolvers<void>();
  await say({ type: "talk.start", format: "opus", ...(CALL ? { call: true } : {}) });
  for (const packet of SPEECH_PACKETS) await sockets.message(ws, Buffer.from(packet));
  t0 = performance.now();
  wall0 = Date.now();
  await say({ type: "talk.end" });
  const timeout = setTimeout(() => firstAudio.reject(new Error(`turn ${turn}: no voice in 30 s`)), 30_000);
  await firstAudio.promise;
  clearTimeout(timeout);
  await ended.promise;
  await ws.data.session?.speaking;
  const turnLog = lastLog("gadget turn");
  const voiced = lastLog("gadget voice");
  // Where the turn's time went, from what the server wrote: each step's time since talk.end.
  const since = (d: Date | null | undefined) => (d ? d.getTime() - wall0 : Number.NaN);
  const [clip] = await t.db.select().from(schema.voiceClips).orderBy(desc(schema.voiceClips.createdAt)).limit(1);
  const [run] = await t.db.select().from(schema.agentRuns).orderBy(desc(schema.agentRuns.createdAt)).limit(1);
  rows.push({
    clip: since(clip?.createdAt),
    runMade: since(run?.createdAt),
    runStarted: since(run?.startedAt),
    runFinished: since(run?.finishedAt),
    sent: marks.sent ?? Number.NaN,
    heard: turnLog?.heardMs ?? Number.NaN,
    text: marks.reply ?? Number.NaN,
    firstAudio: marks.audio ?? Number.NaN,
    ttsFirst: voiced?.firstMs ?? Number.NaN,
  });
  // A pause between turns, as a person takes: the run's own after-work settles, and the next turn ends at any moment of
  // the workers' one-second tick, as a person's does. The same pauses every run (`pauses`), so two runs compare.
  await sleep(300 + Math.floor(pauses() * 1000));
}

await workers.stop();
const [lastRun] = await t.db.select().from(schema.agentRuns).orderBy(desc(schema.agentRuns.createdAt)).limit(1);
const stat = (key: string) => {
  const xs = rows.slice(2).map((r) => r[key] as number); // the first two warm the caches
  return {
    p50: Math.round(percentile(xs, 0.5)),
    p90: Math.round(percentile(xs, 0.9)),
    mean: Math.round(xs.reduce((a, x) => a + x, 0) / xs.length),
  };
};
const STEPS = [
  "sent",
  "clip",
  "heard",
  "runMade",
  "runStarted",
  "runFinished",
  "text",
  "firstAudio",
  "ttsFirst",
] as const;
const summary = {
  mode: CALL ? "call" : "ptt",
  reply: REPLY.length,
  model: { sttMs: STT_MS, ttftMs: TTFT_MS, tokMs: TOK_MS, ttsMs: TTS_MS },
  turns: TURNS,
  ...Object.fromEntries(STEPS.map((k) => [k, stat(k)])),
  profile: lastRun?.profiles ?? null,
};
if (values.json) console.log(JSON.stringify(summary));
else {
  console.log(
    `Charm turn (${summary.mode}, reply ${summary.reply} chars), ms after talk.end, p50 / p90 / mean of ${TURNS - 2} warm turns`,
  );
  for (const key of STEPS) {
    const s = stat(key);
    console.log(
      `  ${key.padEnd(11)} ${String(s.p50).padStart(6)} ${String(s.p90).padStart(6)} ${String(s.mean).padStart(6)}`,
    );
  }
}
if (!values.json && process.env.CHARM_BENCH_PROFILE) console.log(JSON.stringify(summary.profile, null, 1));
await t.close();
process.exit(0);
