import { afterEach, expect, test } from "bun:test";
import { createFakeVoiceService } from "@agenteschat/adapters";
import { schema } from "@agenteschat/db";
import { forgetVoiceConfig, type MeetingsEngine } from "@agenteschat/engine";
import { createLogger } from "../src/logger";
import { operatorFetch } from "../src/operator/app";
import { VOICE_PREFIX } from "../src/voice-bridge/app";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

/** Bringing an agent to an outside meeting: off until switched on, its page's secret, and the voice service's word. */

const VOICE = "voice-bridge-test-token-".padEnd(48, "z");
const LINK = "https://meet.google.com/abc-defg-hij";

let t: TestServer | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
  forgetVoiceConfig();
});

async function start() {
  forgetVoiceConfig();
  const voice = createFakeVoiceService({ meetings: { browser: true, guest: ["meet"] } });
  const server = await createTestServer({
    env: {
      ALLOW_SIGNUP: "true",
      VOICE_SERVICE_URL: "http://voice.example.com:7890",
      VOICE_SERVICE_TOKEN: "voice-service-test-token-".padEnd(48, "v"),
      VOICE_BRIDGE_TOKEN: VOICE,
    },
    voice,
  });
  t = server;
  const owner = browser(server);
  await signUp(owner, "owner@example.com");
  const org = await seedOrg(owner);
  const base = `/api/app/organizations/${org.orgId}`;
  const bring = (link = LINK) =>
    owner(`${base}/channels/${org.channelId}/meetings`, { json: { agentId: org.agentId, way: "guest", link } });
  const bridge = operatorFetch({
    db: server.db,
    config: server.config,
    version: "test",
    log: createLogger("error"),
    calls: server.engine.calls,
    surface: server.services,
  });
  const voiceApi = async (path: string, json?: unknown) => {
    const res = await bridge?.(
      new Request(`http://127.0.0.1:3001${VOICE_PREFIX}${path}`, {
        method: json ? "POST" : "GET",
        headers: { authorization: `Bearer ${VOICE}`, "content-type": "application/json" },
        ...(json ? { body: JSON.stringify(json) } : {}),
      }),
    );
    if (!res) throw new Error("no bridge");
    return res;
  };
  const page = (path: string, token: string) =>
    server.app.request(path, { headers: { authorization: `Bearer ${token}` } });
  const on = () => {
    (server.engine.calls as MeetingsEngine).meetings = {
      keyWrappers: [server.adapters.keyWrapper],
      appUrl: "https://app.example.com",
    };
  };
  return { server, voice, owner, base, bring, voiceApi, page, on, ...org };
}

const code = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

test("off as the server ships, even where the voice service offers it", async () => {
  const s = await start();
  expect(await (await s.owner(`${s.base}/meetings/ways`)).json()).toEqual({ browser: false, guest: [] });
  const res = await s.bring();
  expect([res.status, await code(res)]).toEqual([409, "meeting.off"]);
  // Nor is its permission drawn in Roles, until there is something it opens.
  const keys = async () =>
    ((await (await s.owner(`${s.base}/roles`)).json()) as { areas: { keys: string[] }[] }).areas.flatMap((a) => a.keys);
  expect(await keys()).not.toContain("bring_agents_out");
  s.on();
  expect(await keys()).toContain("bring_agents_out");
  expect(s.voice.rooms.size).toBe(0);
});

test("a guest's page, the voice service's events and the end of the meeting", async () => {
  const s = await start();
  s.on();
  const wrong = await s.bring("https://meet.google.com.example.com/abc-defg-hij?secret=1");
  expect(wrong.status).toBe(400);
  // What was pasted is never said back: it may be a meeting's address with its passcode.
  expect(await wrong.text()).not.toContain("secret=1");

  const made = await s.bring();
  expect(made.status).toBe(201);
  const m = (await made.json()) as { meetingId: string; callId: string; state: string };
  expect(JSON.stringify(m)).not.toContain("abc-defg-hij");
  const token = s.voice.seats.at(-1)?.token ?? "";

  const session = await s.page("/api/meeting/v1/session", token);
  expect(session.status).toBe(200);
  expect(session.headers.get("cache-control")).toBe("no-store");
  const body = await session.text();
  expect(JSON.parse(body)).toMatchObject({ agent: { id: s.agentId }, meeting: { meetingId: m.meetingId } });
  expect(body).not.toContain("owner@example.com");
  // The secret opens nothing else, and a signed-in person's cookies don't open the page.
  for (const path of [`${s.base}/meetings/${m.meetingId}`, "/api/app/me", "/api/recorder/v1/session"]) {
    expect([path, (await s.page(path, token)).status]).toEqual([path, 401]);
  }
  expect((await s.owner("/api/meeting/v1/session")).status).toBe(401);

  const context = await s.voiceApi(`/calls/${m.callId}/context?agentId=${s.agentId}`);
  expect(await context.json()).toMatchObject({
    org: { name: "", context: "" },
    recentChat: [],
    outside: { brief: "", files: [] },
  });

  const at = new Date().toISOString();
  const event = (body: Record<string, unknown>) =>
    s.voiceApi("/events", {
      events: [{ id: crypto.randomUUID(), callId: m.callId, seatId: m.meetingId, ...body }],
    });
  const state = async () =>
    ((await (await s.owner(`${s.base}/meetings/${m.meetingId}`)).json()) as { state: string; reason: string }) ?? null;
  expect((await event({ type: "seat", state: "in", at })).ok).toBe(true);
  expect((await state()).state).toBe("in");
  expect((await event({ type: "seat_speakers", items: [{ at, name: "Someone" }] })).ok).toBe(true);
  expect((await event({ type: "seat", state: "ended", at })).status).toBe(400);
  expect((await event({ type: "seat", state: "ended", reason: "meeting_ended", at })).ok).toBe(true);
  expect(await state()).toMatchObject({ state: "ended", reason: "meeting_ended" });
  for (const path of ["session", "events"]) expect((await s.page(`/api/meeting/v1/${path}`, token)).status).toBe(401);
});

test("a guest's page that starts listening as its meeting ends is told so", async () => {
  const s = await start();
  s.on();
  expect((await s.bring()).status).toBe(201);
  const { pubsub } = s.server.adapters;
  const real = pubsub.subscribe.bind(pubsub);
  // Ends between the page's check and its first listen.
  pubsub.subscribe = (topic, on) => {
    if (topic.startsWith("recorder:")) void s.server.db.update(schema.callMeetings).set({ state: "ended" }).execute();
    return real(topic, on);
  };
  const res = await s.page("/api/meeting/v1/events", s.voice.seats.at(-1)?.token ?? "");
  expect(await res.text()).toMatch(/^event: ended/);
});
