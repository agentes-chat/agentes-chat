import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { ApiError, type CallRing, type CallRingOverReason, type CallsRinging } from "@agenteschat/client";
import { forgetCallSeats } from "@agenteschat/client/lib/call-seat";
import { type SoundName, setSoundPlayer } from "@agenteschat/client/lib/sounds";
import { act } from "react";
import type { CallsApi } from "../../src/features/calls/routes";
import type { CallView } from "../../src/features/calls/types";
import { moveTo, pass, push, sockets, toMe } from "../chat";
import { controls, ORG_ID, phone, press, pressable, Stacked, seedState, show, words } from "../render";

/**
 * A call that rings in the open app, whichever workspace it is in and however the phone hears of it: over the real
 * socket, its screen on the stack. The server and the call's media are stand-ins.
 */

let api: Partial<CallsApi> = {};
mock.module("../../src/features/calls/api", () => ({ callsApiOf: () => api }));
mock.module("../../src/features/calls/room-sfu", () => ({
  connectSfuRoom: async () => ({ disconnect: async () => undefined }),
}));
mock.module("../../src/features/calls/call-service", () => ({
  startCallService: () => undefined,
  stopCallService: () => undefined,
}));
mock.module("expo-audio", () => ({
  setAudioModeAsync: async () => undefined,
  requestRecordingPermissionsAsync: async () => ({ granted: true }),
  createAudioPlayer: () => ({ volume: 1, play: () => undefined, seekTo: async () => undefined }),
}));
mock.module("expo-network", () => ({ addNetworkStateListener: () => ({ remove: () => undefined }) }));
const { CallScreen } = await import("../../src/features/calls/CallScreen");
const { useCallRings } = await import("../../src/features/calls/entry");
const { forgetRings } = await import("../../src/features/calls/rings");
const { callNow, forgetCall, leaveCall } = await import("../../src/features/calls/session");
const { RealtimeProvider } = await import("../../src/providers/realtime");
const { orgValueName, placeKey } = await import("../../src/lib/server");
const { writeValue } = await import("../../src/lib/storage");
const { router } = await import("../../src/ui/navigation");
const { useLocalSearchParams } = await import("expo-router");

const ME = seedState().me?.user.id ?? "";
const NORTH = "0192f1a0-7c3e-7a11-9b2c-3d4e5f600001";
const CALL = "0192f1a0-7c3e-7a11-9b2c-3d4e5f600002";

let rung = 0;
const ring = (more: Partial<CallRing> = {}): CallRing => ({
  ringId: `0192f1a0-7c3e-7a11-9b2c-3d4e5f61${String(++rung).padStart(4, "0")}`,
  callId: CALL,
  orgId: NORTH,
  orgName: "Northwind",
  channelId: "dm-north",
  kind: "dm",
  from: { kind: "person", id: "u-rita", name: "Rita Alves", image: null },
  endsAt: new Date(Date.now() + 45_000).toISOString(),
  ...more,
});
const says = (r: CallRing) => toMe({ type: "call.ring", ...r } as never);
const saysOver = (r: CallRing, reason: CallRingOverReason) =>
  toMe({ type: "call.ring_over", ringId: r.ringId, callId: r.callId, orgId: r.orgId, reason } as never);
/** An older server's two, in the call's own workspace. */
const oldRing = () =>
  toMe({
    type: "call.ringing",
    callId: CALL,
    channelId: "dm-1",
    kind: "dm",
    from: { kind: "person", id: "u-joao" },
  } as never);
const oldOver = () => toMe({ type: "call.ring_ended", callId: CALL, channelId: "dm-1", reason: "answered" } as never);

/** What the server was asked, and what it says rings me now. */
let asked: unknown[][] = [];
let now: CallsRinging | null = null;
let myState: "ringing" | "in" | "left" = "ringing";
let token: () => Promise<unknown> = async () => ({ kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" });
let sounds: SoundName[] = [];
const view = (): CallView =>
  ({
    id: CALL,
    channelId: "dm-1",
    kind: "dm",
    state: "live",
    startedAt: new Date().toISOString(),
    participants: [
      { kind: "person", id: "u-joao", state: "in", voice: null },
      { kind: "person", id: ME, state: myState, voice: null },
    ],
  }) as CallView;

function CallRoute() {
  const { callId, answer } = useLocalSearchParams<{ callId: string; answer?: string }>();
  return <CallScreen callId={callId ?? ""} answer={answer === "1"} />;
}
function Home() {
  useCallRings();
  return <p>Home</p>;
}

beforeEach(() => {
  asked = [];
  now = { rings: [], over: null };
  myState = "ringing";
  sounds = [];
  setSoundPlayer((name) => void sounds.push(name));
  token = async () => ({ kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" });
  api = {
    ringing: async (id?: string) => {
      asked.push(["ringing", id]);
      if (!now) throw new ApiError(404, "not_found", "No such route");
      return now;
    },
    get: async (org: string) => {
      if (org !== ORG_ID) return { ...view(), channelId: "dm-north" };
      return view();
    },
    token: (async (org: string, call: string) => {
      asked.push(["token", org, call]);
      return token();
    }) as CallsApi["token"],
    decline: async (org: string, call: string) => void asked.push(["decline", org, call]),
    leave: async () => undefined,
    marks: async () => undefined,
    live: async () => [],
    available: async () => ({ available: true }),
  };
});
afterEach(async () => {
  await leaveCall();
  forgetCall();
  forgetCallSeats();
  act(forgetRings);
});

const ready = () => push({ type: "ready", orgId: ORG_ID, userId: ME });
/** The app open on its home, in "Acme", its live connection up; I am in "Northwind" too. */
async function open() {
  sockets.length = 0;
  await writeValue(orgValueName(placeKey()), ORG_ID);
  const state = seedState();
  const [acme] = state.me?.organizations ?? [];
  if (acme) state.me?.organizations.push({ ...acme, id: NORTH, name: "Northwind" });
  await show(
    <RealtimeProvider>
      <Stacked first={<Home />} screens={{ "/call/[callId]": CallRoute }} />
    </RealtimeProvider>,
    { state },
  );
  await pass();
  await act(async () => sockets.at(-1)?.open());
  await ready();
  phone.opened = [];
  asked = [];
}
const opened = () => phone.opened.filter((to) => String(to).startsWith("/call/"));
const RINGING = ["Decline", "Answer"];

test("a call in another workspace rings by the names its event carries, and Decline is told to that workspace", async () => {
  await open();
  await says(ring());
  expect(opened()).toEqual([`/call/${CALL}`]);
  expect(words()).toContain("Rita Alves");
  expect(words()).toContain("A call in Northwind");
  expect(controls()).toEqual(RINGING);
  expect(sounds).toContain("ring");
  await press("Decline");
  await pass();
  expect(asked).toEqual([["decline", NORTH, CALL]]);
  expect(words()).toBe("Home");
});

test("Answer moves to the call's workspace first, then joins that very call on that workspace's connection", async () => {
  await open();
  await says(ring());
  await press("Answer");
  await pass();
  expect(opened().at(-1)).toBe(`/call/${CALL}?answer=1`);
  expect(asked).toEqual([["token", NORTH, CALL]]);
  expect(sockets.at(-1)?.url).toContain(NORTH);
  expect(callNow()).toMatchObject({ orgId: NORTH, callId: CALL, channelId: "dm-north" });
});

test("one ring told twice opens one screen; its end closes it, and it never starts again", async () => {
  await open();
  const r = ring({ orgId: ORG_ID, orgName: "Acme", channelId: "dm-1", from: { ...ring().from, id: "u-joao" } });
  await says(r);
  await oldRing();
  await says(r);
  expect(opened()).toHaveLength(1);
  expect(words()).toContain("Calling you");
  // Answered on the computer: closed, never "Join".
  myState = "in";
  await saysOver(r, "answered");
  await oldOver();
  expect(words()).toBe("Home");
  await says(r);
  await oldRing();
  expect(opened()).toHaveLength(1);
});

test("a second ring of the same call opens the ring again, from an older server too", async () => {
  await open();
  const first = ring();
  await says(first);
  await press("Decline");
  await pass(620);
  await says(ring());
  expect(opened()).toHaveLength(2);
  // The first one's end come late ends nothing of the second.
  await saysOver(first, "declined");
  expect(controls()).toEqual(RINGING);
  await press("Decline");
  await pass(620);
  act(forgetRings);

  phone.opened = [];
  await oldRing();
  expect(controls()).toEqual(RINGING);
  myState = "in";
  await oldOver();
  expect(words()).toBe("Home");
  myState = "ringing";
  await pass(620);
  await oldRing();
  expect(opened()).toHaveLength(2);
  expect(controls()).toEqual(RINGING);
});

test("pulled down, a ring is put away on this phone; the same call rings again when someone calls again", async () => {
  await open();
  const r = ring();
  await says(r);
  await act(async () => router.back());
  await pass();
  await says(r);
  expect(words()).toBe("Home");
  await pass(620);
  await says(ring());
  expect(controls()).toEqual(RINGING);
});

test("put away before its id was known, a ring read again after stays away", async () => {
  await open();
  const r = ring();
  await act(async () => router.push(`/call/${CALL}`));
  await pass();
  expect(controls()).toEqual(RINGING);
  await act(async () => router.back());
  await pass();
  await says({ ...r, orgId: ORG_ID });
  expect(words()).toBe("Home");
});

test("a ring nobody ends stops by itself when its time is up", async () => {
  await open();
  await says(ring({ endsAt: new Date(Date.now() + 400).toISOString() }));
  expect(controls()).toEqual(RINGING);
  await pass(500);
  expect(words()).toBe("Home");
});

test("away, the app finds what rings as it comes back, and that what rang is over", async () => {
  await open();
  const r = ring();
  await moveTo({ app: "background" });
  now = { rings: [r], over: null };
  await moveTo({ app: "active" });
  await act(async () => sockets.at(-1)?.open());
  await ready();
  expect(opened()).toHaveLength(1);
  expect(words()).toContain("Rita Alves");

  await moveTo({ app: "background" });
  now = { rings: [], over: "answered" };
  asked = [];
  await moveTo({ app: "active" });
  await act(async () => sockets.at(-1)?.open());
  await ready();
  expect(asked).toEqual([["ringing", r.ringId]]);
  expect(words()).toBe("Home");
});

test("a ring whose end reads as past here is asked about: a wrong clock rings, one come late doesn't", async () => {
  await open();
  const late = ring({ endsAt: new Date(Date.now() - 60_000).toISOString() });
  await says(late);
  expect(asked).toEqual([["ringing", undefined]]);
  expect(opened()).toEqual([]);
  now = { rings: [late], over: null };
  await says(late);
  expect(controls()).toEqual(RINGING);
});

test("an answer the server refuses says why, and the ring stays until it is over", async () => {
  await open();
  const r = ring({ orgId: ORG_ID, channelId: "dm-1" });
  await says(r);
  token = async () => {
    throw new ApiError(500, "internal", "Down");
  };
  await press("Answer");
  expect(controls()).toEqual(RINGING);
  let refuse: (error: Error) => void = () => undefined;
  token = () => new Promise((_, no) => (refuse = no));
  await press("Answer");
  expect(pressable("Decline")).toBeNull();
  // Over while the answer is on its way: it may be my own answer, so the screen waits for it.
  await saysOver(r, "ended");
  expect(words()).not.toBe("Home");
  await act(async () => refuse(new ApiError(409, "call.ended", "Over")));
  await pass();
  expect(words()).toStartWith("Home");
});

test("a call opened by its push goes by what the call says, and closes when it is answered elsewhere", async () => {
  now = null;
  await open();
  await act(async () => router.push(`/call/${CALL}`));
  await pass();
  expect(controls()).toEqual(RINGING);
  myState = "in";
  await oldOver();
  await pass();
  expect(words()).toBe("Home");
});

test("a guest's ring names no conversation: the call says which one it is, and who is a guest in it", async () => {
  await open();
  const { channelId: _, ...r } = ring({ orgId: ORG_ID });
  api.get = async () => ({ ...view(), guest: true });
  await says(r);
  expect(words()).toContain("Direct call");
  await press("Answer");
  await pass();
  expect(callNow()).toMatchObject({ callId: CALL, channelId: "dm-1", guest: true });
});

test("Answer on a notification answers that ring, never the call's next one", async () => {
  await open();
  await act(async () => router.push(`/call/${CALL}?answer=1`));
  await pass();
  expect(asked).toEqual([["token", ORG_ID, CALL]]);
  await act(async () => leaveCall("ended"));
  await pass();
  myState = "ringing";
  await says(ring({ orgId: ORG_ID, channelId: "dm-1" }));
  expect(controls()).toEqual(RINGING);
  expect(asked).toHaveLength(1);
});

test("a ring opens nothing over the call this phone is in", async () => {
  await open();
  await says(ring({ orgId: ORG_ID, channelId: "dm-1" }));
  await press("Answer");
  await pass();
  phone.opened = [];
  await says(ring({ callId: "0192f1a0-7c3e-7a11-9b2c-3d4e5f600003" }));
  expect(opened()).toEqual([]);
});
