import { beforeEach, expect, mock, test } from "bun:test";

const platform = { OS: "ios" };
mock.module("react-native", () => ({ Platform: platform }));
const calls: unknown[][] = [];
mock.module("@livekit/react-native", () => ({
  AndroidAudioTypePresets: { communication: "communication" },
  setupIOSAudioManagement: (_speaker: boolean, policy: unknown) => void calls.push(["engine", policy]),
  AudioSession: {
    configureAudio: async () => void calls.push(["configure"]),
    setAppleAudioConfiguration: async (c: unknown) => void calls.push(["session", c]),
    startAudioSession: async () => void calls.push(["start"]),
    stopAudioSession: async () => void calls.push(["stop"]),
    selectAudioOutput: async (to: string) => void calls.push(["output", to]),
  },
}));
mock.module("@livekit/react-native-webrtc", () => ({
  AudioEngineAvailability: { default: "runs", none: "held" },
  AudioDeviceModule: { setEngineAvailability: async (to: string) => void calls.push([to]) },
  RTCAudioSession: {
    audioSessionDidActivate: () => void calls.push(["told on"]),
    audioSessionDidDeactivate: () => void calls.push(["told off"]),
  },
}));
const { routeToSpeaker, soundBySystem, startCallAudioSession, stopCallAudioSession, systemSound } = await import(
  "../../src/features/calls/audio-route"
);

const session = (audioCategoryOptions: string[]) => ({
  audioCategory: "playAndRecord",
  audioCategoryOptions,
  audioMode: "voiceChat",
});

beforeEach(() => {
  calls.length = 0;
  platform.OS = "ios";
});

test("on an iPhone a call can record before its session starts, and the audio engine keeps it so", async () => {
  await startCallAudioSession();
  const speaker = session(["allowBluetooth", "defaultToSpeaker"]);
  expect(calls).toEqual([
    ["configure"],
    ["engine", { recording: speaker, playout: speaker }],
    ["session", speaker],
    ["start"],
  ]);
});

test("off the loudspeaker, the engine starting again doesn't bring it back", async () => {
  await routeToSpeaker(false);
  const ear = session(["allowBluetooth"]);
  expect(calls).toEqual([
    ["engine", { recording: ear, playout: ear }],
    ["session", ear],
  ]);
});

test("Android routes the sound by its output and keeps the iPhone's session out of it", async () => {
  platform.OS = "android";
  await startCallAudioSession();
  await routeToSpeaker(false);
  expect(calls).toEqual([["configure"], ["start"], ["output", "earpiece"]]);
});

test("answered on Apple's screen, the call never switches the sound itself: the engine waits for iOS", async () => {
  await soundBySystem(true);
  await startCallAudioSession();
  // Said twice (as JavaScript starts, and by its event): the library counts, so it hears it once.
  await systemSound(true);
  await systemSound(true);
  await stopCallAudioSession();
  await systemSound(false);
  await soundBySystem(false);
  const ear = session(["allowBluetooth"]);
  expect(calls).toEqual([
    ["held"],
    ["configure"],
    ["engine", { recording: ear, playout: ear }],
    ["session", ear],
    ["told on"],
    ["runs"],
    ["runs"],
    ["told off"],
    ["held"],
    ["runs"],
  ]);
});
