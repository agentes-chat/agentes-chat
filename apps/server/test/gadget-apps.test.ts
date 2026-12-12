import { afterEach, expect, test } from "bun:test";
import type { SpeechEngine, SpeechProviderId } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import {
  CHARM_NOTE_MAX,
  confirmGadgetPairing,
  openPersonAgentDm,
  pollGadgetPairing,
  startGadgetPairing,
  transcribeVoiceClip,
  type VoiceDeps,
} from "@agenteschat/engine";
import { createLogger } from "../src/logger";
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

/** A speech engine that hears `words` every time. */
const hears = (words: string): SpeechEngine => ({
  id: "groq" as SpeechProviderId,
  model: "fake",
  nanoUsdPerHour: 0,
  minBilledSeconds: 0,
  async file() {
    return { text: words };
  },
});

/** A paired Charm of the owner of a workspace with an agent, and a socket that records what the server sends. */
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
  const voice: VoiceDeps = { ...(t.engine.voice as VoiceDeps), engines: () => [hears("comi dois ovos")] };
  const sockets = createGadgetSockets({
    db: t.db,
    pubsub: t.adapters.pubsub,
    voice: () => voice,
    voiceOut: () => null,
    log: createLogger("error"),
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
  await say({ type: "hello", token, firmware: "0.30.0", features: ["find", "decisions2", "steps"] });
  const hear = (type: string) => received.filter((f) => f.type === type);
  const mine = async () => {
    const dm = await openPersonAgentDm(t.db, seeded.orgId, user.id, seeded.agentId);
    return t.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.channelId, dm.id), eq(schema.messages.authorUserId, user.id)));
  };
  return { ...seeded, user, gadget, voice, sockets, ws, say, hear, mine };
}

test("the server says in `ready` that it takes notes from the Charm's apps", async () => {
  const w = await world();
  expect(w.hear("ready")[0]).toMatchObject({ type: "ready", features: ["note"] });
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
