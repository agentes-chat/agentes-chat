import { afterEach, expect, mock, test } from "bun:test";
import { NO_MARKS } from "@agenteschat/client/lib/call-room";
import type { ReactNode } from "react";
import { LODI_ID, withRightHand } from "../../../web/test/fake-api";
import type { RoomMember } from "../../src/features/calls/logic";
import type { CallsApi } from "../../src/features/calls/routes";
import type { MediaRequest } from "../../src/features/calls/types";
import { controls, phone, press, seedState, settle, show, words } from "../render";

/** The server as the screen asks it. */
let screenCalls: Partial<CallsApi> = {};
let connects: () => Promise<unknown> = async () => ({ disconnect: async () => undefined });
let signal: AbortSignal | undefined;
let media: (req: MediaRequest) => Promise<unknown> = async () => undefined;
let roomIs: (members: RoomMember[]) => void = () => undefined;
const order: string[] = [];
mock.module("../../src/features/calls/room-sfu", () => ({
  connectSfuRoom: (o: { signal: AbortSignal; media: typeof media }, h: { onMembers: typeof roomIs }) => {
    order.push("connect");
    roomIs = h.onMembers;
    signal = o.signal;
    media = o.media;
    return connects();
  },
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
/** A raised hand's own motion, which has no phone here. */
mock.module("../../src/features/calls/hand", () => ({
  HandFace: ({ children }: { children: ReactNode }) => children,
  HandChip: () => null,
}));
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

/** The call's screen with Lodi showing its computer; `control`: what the server says of who is in control. */
async function lodiShowing(control: { controlledBy?: string | null }) {
  connects = async () => ({ disconnect: async () => undefined });
  const s = server("in");
  screenCalls = {
    get: async () =>
      ({
        id: "call",
        channelId: "channel",
        kind: "channel",
        state: "live",
        participants: [
          { kind: "person", id: "me", state: "in", voice: null },
          { kind: "agent", id: LODI_ID, state: "in", voice: "on", ...control },
        ],
      }) as never,
  };
  await join(s.calls);
  const on = { speaking: false, mic: true, camera: false, attributes: {} };
  roomIs([
    { ...on, identity: "u:me", marks: NO_MARKS },
    { ...on, identity: `a:${LODI_ID}`, marks: { ...NO_MARKS, screen: true } },
  ]);
  await show(<CallScreen callId="call" />, { state: withRightHand(seedState()) });
  await settle(4);
}

test("an agent's shown computer in someone's control says who; a tap opens the place this call shows, for this call", async () => {
  await lodiShowing({ controlledBy: "u-joao" });
  expect(words()).toContain("João is in control");
  await press(/^Lodi, João is in control/);
  expect(phone.opened).toEqual([
    { pathname: "/computer/[agentId]", params: { agentId: LODI_ID, seat: "shared", call: "call" } },
  ]);
});

test("on a server whose calls share no control, a tap opens the computer for no call", async () => {
  await lodiShowing({});
  phone.opened.length = 0;
  await press(/^Lodi/);
  expect(phone.opened).toEqual([{ pathname: "/computer/[agentId]", params: { agentId: LODI_ID, seat: "shared" } }]);
});
