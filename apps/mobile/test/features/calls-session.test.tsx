import { afterEach, expect, mock, test } from "bun:test";
import type { DesktopViewState } from "@agenteschat/client";
import { NO_MARKS } from "@agenteschat/client/lib/call-room";
import type { RoomMember } from "../../src/features/calls/logic";
import type { RoomHandlers } from "../../src/features/calls/room-sfu";
import type { CallsApi } from "../../src/features/calls/routes";
import type { MediaRequest } from "../../src/features/calls/types";
import { ADA_ID, controls, on, press, settle, show, until } from "../render";

/** The server as the screen asks it. */
let screenCalls: Partial<CallsApi> = {};
let connects: () => Promise<unknown> = async () => ({ disconnect: async () => undefined });
let signal: AbortSignal | undefined;
let media: (req: MediaRequest) => Promise<unknown> = async () => undefined;
let room: RoomHandlers | undefined;
const order: string[] = [];
mock.module("../../src/features/calls/room-sfu", () => ({
  connectSfuRoom: (o: { signal: AbortSignal; media: typeof media }, h: RoomHandlers) => {
    order.push("connect");
    room = h;
    signal = o.signal;
    media = o.media;
    return connects();
  },
}));
/** What each agent's screen says of itself, by agent. */
const watching = new Map<string, (state: DesktopViewState) => void>();
mock.module("../../src/features/computer/ScreenWatch", () => ({
  ScreenWatch: (o: { agentId: string; onState: (state: DesktopViewState) => void }) => {
    watching.set(o.agentId, o.onState);
    return <p>the screen of {o.agentId}</p>;
  },
}));
mock.module("@livekit/react-native-webrtc", () => ({
  RTCView: (o: { streamURL: string }) => <p>video {o.streamURL}</p>,
}));
mock.module("../../src/features/calls/call-service", () => ({
  startCallService: () => void order.push("service"),
  stopCallService: () => undefined,
}));
mock.module("expo-audio", () => ({
  setAudioModeAsync: async () => undefined,
  requestRecordingPermissionsAsync: async () => ({ granted: true }),
  createAudioPlayer: () => ({ volume: 1, play: () => undefined, seekTo: async () => undefined }),
}));
mock.module("expo-network", () => ({ addNetworkStateListener: () => ({ remove: () => undefined }) }));
mock.module("../../src/features/calls/api", () => ({ callsApiOf: () => screenCalls }));
const { callLeft, callNow, forgetCall, joinCall, leaveCall } = await import("../../src/features/calls/session");
const { CallScreen } = await import("../../src/features/calls/CallScreen");

/** The server, where I am in the call from another device (`in`) or only on my way (`joining`). */
function server(state: "in" | "joining") {
  const asked: string[] = [];
  let answered: () => void = () => undefined;
  const calls = {
    media: async (_: string, __: string, req: MediaRequest) => ({ op: req.op }),
    get: async () => ({ participants: [{ kind: "person", id: "me", state }] }),
    activity: async () => undefined,
    leave: () => {
      asked.push("leave");
      return new Promise<void>((r) => {
        answered = r;
      });
    },
  } as unknown as CallsApi;
  return { asked, calls, answer: () => answered() };
}
const join = (calls: CallsApi, kind?: string) =>
  joinCall({
    calls,
    ...(kind ? { kind } : {}),
    orgId: "org",
    callId: "call",
    channelId: "channel",
    meId: "me",
    join: { kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" },
  });

afterEach(async () => {
  void leaveCall();
  forgetCall();
});

test("leaving while it connects stops the join, and leaves my other device in the call", async () => {
  connects = () => new Promise((_, no) => signal?.addEventListener("abort", () => no(new Error("left"))));
  const s = server("in");
  const joining = join(s.calls);
  await Bun.sleep(5);
  await show(<CallScreen callId="call" />);
  expect(controls()).toEqual(expect.arrayContaining(["Mute (off)", "Camera (off)", "Speaker (off)", "Leave"]));
  await press("Leave");
  await joining;
  expect(signal?.aborted).toBe(true);
  expect(callNow()?.end).toBe("left");
  expect(s.asked).toEqual([]);
});

test("a join that fails says so with Try again, which waits for the leave before asking for a seat", async () => {
  connects = async () => {
    throw new Error("The call's media didn't connect in time");
  };
  const s = server("joining");
  const joining = join(s.calls);
  await Bun.sleep(20);
  expect(callNow()?.end).toBe("failed");
  expect(s.asked).toEqual(["leave"]);
  let gone = false;
  void callLeft().then(() => {
    gone = true;
  });
  await Bun.sleep(5);
  expect(gone).toBe(false);
  s.answer();
  await joining;
  await callLeft();
  await show(<CallScreen callId="call" />);
  expect(controls()).toEqual(["Try again", "Close"]);
});

test("left once this phone has the seat, though its media never came: the server is told at once", async () => {
  connects = async () => {
    await media({ op: "open" });
    return new Promise((_, no) => signal?.addEventListener("abort", () => no(new Error("left"))));
  };
  const s = server("in");
  const joining = join(s.calls);
  await Bun.sleep(5);
  void leaveCall("left");
  await joining;
  await Bun.sleep(5);
  expect(s.asked).toEqual(["leave"]);
  s.answer();
});

test("Android's call service starts before the media connects, while the app is still in view", async () => {
  order.length = 0;
  connects = async () => ({ disconnect: async () => undefined });
  const s = server("joining");
  await join(s.calls);
  expect(order).toEqual(["service", "connect"]);
  void leaveCall("left");
  await Bun.sleep(5);
  s.answer();
});

test("Try again on a call I started starts it again: leaving it alone ended it", async () => {
  connects = async () => {
    throw new Error("The call's media didn't connect in time");
  };
  const s = server("joining");
  const joining = join(s.calls, "dm");
  await Bun.sleep(20);
  s.answer();
  await joining;
  const asked: string[] = [];
  screenCalls = {
    get: async () => new Promise<never>(() => undefined),
    start: async (_, channelId) => {
      asked.push(`start ${channelId}`);
      throw new Error("no server");
    },
    token: async () => {
      asked.push("token");
      throw new Error("ended");
    },
  };
  await show(<CallScreen callId="call" />);
  await press("Try again");
  expect(asked).toEqual(["start channel"]);
});

/** What has arrived of the others' videos, as `identity/name`. */
const sends = new Set<string>();

/** In the call, connected, its screen drawn, the room heard from by `room`. */
async function inCall() {
  connects = async () => ({
    disconnect: async () => undefined,
    setFacing: async () => undefined,
    videoOf: (who: string, name?: string) => (sends.has(`${who}/${name}`) ? { streamURL: `${who}/${name}` } : null),
    watch: () => () => undefined,
  });
  const s = server("in");
  Object.assign(s.calls, { token: async () => ({ kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" }) });
  screenCalls = { get: async () => new Promise<never>(() => undefined) };
  await join(s.calls);
  room?.onStatus("connected");
  await show(<CallScreen callId="call" />);
}
const there = (identity: string, more: Partial<RoomMember> = {}): RoomMember => ({
  identity,
  speaking: false,
  mic: true,
  camera: false,
  attributes: {},
  marks: NO_MARKS,
  ...more,
});

test("a microphone nobody hears says so with Try again, which opens it anew in the same call", async () => {
  await inCall();
  room?.onMicTrouble("silent");
  await settle();
  expect(on().getByRole("alert").textContent).toContain("We can't hear your microphone.");
  order.length = 0;
  await press("Try again");
  await until(() => expect(order).toEqual(["connect"]));
  room?.onStatus("connected");
  await settle();
  expect(on().queryByRole("alert")).toBeNull();
  expect(callNow()?.status).toBe("connected");
});

test("a person whose connection dropped shows as Reconnecting on their tile", async () => {
  await inCall();
  room?.onMembers([there("u:me"), there("u:u-joao", { reconnecting: true })]);
  await settle();
  expect(on().getByText("Reconnecting")).toBeTruthy();
});

test("a person's shared screen takes the main place, opening until its picture comes, with their name out of it", async () => {
  await inCall();
  const people = [there("u:me"), there("u:u-joao", { screen: true })];
  room?.onMembers(people);
  await settle();
  expect(on().getByText("Opening the screen…")).toBeTruthy();
  // Under the picture, and on their tile in the strip.
  expect(on().getAllByText("Sharing their screen")).toHaveLength(2);
  sends.add("u:u-joao/screen");
  room?.onMembers([...people]);
  await settle();
  expect(on().queryByText("Opening the screen…")).toBeNull();
  expect(on().getByText("video u:u-joao/screen")).toBeTruthy();
  room?.onMembers([there("u:me"), there("u:u-joao")]);
  await settle();
  expect(on().queryByText("video u:u-joao/screen")).toBeNull();
  expect(on().queryByText("Sharing their screen")).toBeNull();
});

test("an agent's screen this person can't watch gives the stage back to the tiles until it is shared again", async () => {
  await inCall();
  const sharing = there(`a:${ADA_ID}`, { marks: { ...NO_MARKS, screen: true } });
  room?.onMembers([there("u:me"), sharing]);
  await settle();
  expect(on().getByText(`the screen of ${ADA_ID}`)).toBeTruthy();
  watching.get(ADA_ID)?.("live");
  await settle();
  expect(on().getByText(`the screen of ${ADA_ID}`)).toBeTruthy();
  watching.get(ADA_ID)?.("offline");
  await settle();
  expect(on().queryByText(`the screen of ${ADA_ID}`)).toBeNull();
  room?.onMembers([there("u:me"), there(`a:${ADA_ID}`)]);
  await settle();
  room?.onMembers([there("u:me"), sharing]);
  await settle();
  expect(on().getByText(`the screen of ${ADA_ID}`)).toBeTruthy();
});
