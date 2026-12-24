import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { CallJoin, CallView } from "../../src/features/calls/types";
import { controls, ORG_ID, press, show, words } from "../render";

/**
 * A call declined or answered with the phone locked (Android), where none of the app's screens run: what reaches which
 * server, as whom, and what shows over the lock screen.
 */

const left: string[] = [];
mock.module("../../src/features/calls/system-ring", () => ({
  ringIsOver: () => undefined,
  leaveLocked: () => void left.push("leave"),
  openUnlocked: () => void left.push("unlock"),
}));
/** The call's media, as the last join opened it. */
let media: { me: string; realtime: unknown } | null = null;
mock.module("../../src/features/calls/room-sfu", () => ({
  connectSfuRoom: async (o: { me: string; realtime: unknown }, handlers: { onStatus: (s: string) => void }) => {
    media = o;
    queueMicrotask(() => handlers.onStatus("connected"));
    return { disconnect: async () => undefined, setMic: async () => undefined };
  },
}));
const service: { place: string }[] = [];
mock.module("../../src/features/calls/call-service", () => ({
  onCallHangUp: () => undefined,
  startCallService: (c: { place: string }) => void service.push(c),
  stopCallService: () => undefined,
}));
mock.module("expo-audio", () => ({
  setAudioModeAsync: async () => undefined,
  requestRecordingPermissionsAsync: async () => ({ granted: true }),
  createAudioPlayer: () => ({ volume: 1, play: () => undefined, seekTo: async () => undefined }),
}));
mock.module("expo-network", () => ({ addNetworkStateListener: () => ({ remove: () => undefined }) }));
const sockets: { url: string; closed: boolean }[] = [];
class Socket {
  closed = false;
  constructor(readonly url: string) {
    sockets.push(this);
  }
  send() {}
  close() {
    this.closed = true;
  }
}
Object.assign(globalThis, { WebSocket: Socket });

// Each place's own sign-in, told apart by where the phone keeps it.
const { createAuthClient } = await import("better-auth/react");
mock.module("@better-auth/expo/client", () => ({ expoClient: (o: { storagePrefix: string }) => o }));
mock.module("better-auth/react", () => ({
  createAuthClient: (o: { plugins: { storagePrefix: string }[] }) =>
    new Proxy(createAuthClient(o as never) as object, {
      get: (client, key) =>
        key === "getCookie" ? () => `session=${o.plugins[0]?.storagePrefix}` : Reflect.get(client, key),
    }),
}));

const { declineRing } = await import("../../src/features/calls/decline");
const { LockedCall } = await import("../../src/features/calls/LockedCall");
const { forgetRings, isRinging, startRing } = await import("../../src/features/calls/rings");
const { callNow, forgetCall, leaveCall } = await import("../../src/features/calls/session");
const { markSignedIn, markSignedOut, placeKey, rememberAccount, forgetAccount, prefixOf } = await import(
  "../../src/lib/server"
);

const WORK = "https://work.example.com";
/** Two accounts on one more server, beside the one the app is on. */
const FIRST = WORK;
const SECOND = `${WORK}#second`;
const CALL = "0192f1a0-7c3e-7a11-9b2c-3d4e5f600002";
const RING = "0192f1a0-7c3e-7a11-9b2c-3d4e5f600003";
const push = (more: Record<string, unknown> = {}) =>
  JSON.stringify({
    kind: "call_incoming",
    server: WORK,
    user: "u-second",
    orgId: ORG_ID,
    callId: CALL,
    notificationId: RING,
    channelId: "dm-1",
    endsAt: new Date(Date.now() + 45_000).toISOString(),
    ...more,
  });

let asked: { to: string; cookie: string | null }[] = [];
let answers: ((path: string) => Response | Error)[] = [];
const ok = () => new Response(null, { status: 204 });
const refused = (status: number, code: string) => () => Response.json({ error: { code, message: code } }, { status });
const offline = () => new TypeError("Network request failed");
/** The waits between tries, none of them slept. */
let waits = 0;
const wait = async () => void waits++;

beforeEach(() => {
  asked = [];
  answers = [];
  waits = 0;
  left.length = 0;
  sockets.length = 0;
  service.length = 0;
  media = null;
  for (const [place, id] of [
    [FIRST, "u-first"],
    [SECOND, "u-second"],
  ] as const) {
    markSignedIn(place);
    rememberAccount(place, { id, name: id, email: `${id}@example.com` });
  }
  const inner = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: string, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.origin !== WORK) return inner(input, init);
      const path = url.pathname + url.search;
      asked.push({ to: `${init?.method ?? "GET"} ${path}`, cookie: new Headers(init?.headers).get("cookie") });
      const said = (answers.shift() ?? ok)(path);
      if (said instanceof Error) throw said;
      return said;
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
});
afterEach(async () => {
  await leaveCall();
  forgetCall();
  forgetRings();
  for (const place of [FIRST, SECOND]) {
    markSignedOut(place);
    forgetAccount(place);
  }
});

const DECLINE = `POST /api/app/organizations/${ORG_ID}/calls/${CALL}/decline`;
const ASK = `GET /api/app/calls/ringing?ring=${RING}`;
const to = () => asked.map((a) => a.to);

test("Decline goes to the push's server as the account it was for, once, and the open app stops ringing", async () => {
  startRing({ ringId: RING, callId: CALL, orgId: ORG_ID, orgName: "Acme", kind: "dm", from: null });
  await declineRing(push(), wait);
  expect(asked).toEqual([{ to: DECLINE, cookie: `session=${prefixOf(SECOND)}` }]);
  expect(isRinging({ ringId: RING, callId: CALL })).toBe(false);
  expect(placeKey()).not.toBe(SECOND);
});

test("a Decline that finds no network or a server failing is tried again while the ring lasts", async () => {
  const going = () => Response.json({ rings: [], over: null });
  answers = [offline, going, refused(500, "internal"), offline, going, ok];
  await declineRing(push(), wait);
  expect(to()).toEqual([DECLINE, ASK, DECLINE, ASK, ASK, DECLINE]);
  expect(waits).toBe(3);
});

test("a try whose answer was lost isn't followed by another: the call may ring anew by then", async () => {
  answers = [offline, () => Response.json({ rings: [], over: "declined" })];
  await declineRing(push(), wait);
  expect(to()).toEqual([DECLINE, ASK]);
});

test("a server that refuses isn't asked again, nor any once the ring's time is up", async () => {
  answers = [refused(404, "call.not_found")];
  await declineRing(push(), wait);
  expect(to()).toEqual([DECLINE]);

  asked = [];
  answers = Array.from({ length: 9 }, () => offline);
  const now = Date.now;
  await declineRing(push(), async () => {
    Date.now = () => now() + 46_000;
  });
  Date.now = now;
  expect(to()).toEqual([DECLINE]);
});

test("a ring of a server this phone left, or that can't be read, asks nobody", async () => {
  await declineRing(push({ server: "https://gone.example.com" }), wait);
  await declineRing(push({ user: "u-nobody" }), wait);
  await declineRing("not a push", wait);
  expect(asked).toEqual([]);
});

const call = { id: CALL, channelId: "dm-1", kind: "dm", state: "live", participants: [] } as unknown as CallView;
const join = { kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" } as CallJoin;
const settle = () => new Promise((done) => setTimeout(done, 30));

test("answered on the lock screen, that very call is joined on its server as its account, and nothing else shows", async () => {
  answers = [() => Response.json(call), () => Response.json(join)];
  await show(<LockedCall push={push()} name="Rita Alves" />);
  await settle();
  expect(to().slice(0, 2)).toEqual([
    `GET /api/app/organizations/${ORG_ID}/calls/${CALL}`,
    `POST /api/app/organizations/${ORG_ID}/calls/${CALL}/token`,
  ]);
  expect(asked.every((a) => a.cookie === `session=${prefixOf(SECOND)}`)).toBe(true);
  expect(callNow()).toMatchObject({ callId: CALL, orgId: ORG_ID, me: "u:u-second", status: "connected" });
  expect(media?.realtime).toBeTruthy();
  expect(sockets.map((s) => new URL(s.url).host)).toEqual(["work.example.com"]);
  expect(service.at(-1)?.place).toBe("Rita Alves");
  // Her initial, her name, the call's clock and the buttons.
  expect(words().replace(/\d+:\d\d/, "0:00")).toBe("RRita Alves0:00Open the appMuteSpeakerLeave");

  await press("Open the app");
  expect(left).toEqual(["unlock"]);
  await press("Leave");
  expect(left).toEqual(["unlock", "leave"]);
  await settle();
  expect(callNow()?.status).toBe("ended");
  expect(sockets[0]?.closed).toBe(true);
});

test("a call over by the time it is answered says so and offers nothing: no new call is ever started", async () => {
  answers = [() => Response.json(call), refused(409, "call.ended")];
  await show(<LockedCall push={push()} name="Rita Alves" />);
  await settle();
  expect(asked).toHaveLength(2);
  expect(callNow()).toBeNull();
  expect(words()).toContain("Rita Alves");
  expect(controls()).toEqual([]);
});
