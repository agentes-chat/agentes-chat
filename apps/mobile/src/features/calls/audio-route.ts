import {
  AndroidAudioTypePresets,
  type AppleAudioConfiguration,
  AudioSession,
  setupIOSAudioManagement,
} from "@livekit/react-native";
import { AudioDeviceModule, AudioEngineAvailability, RTCAudioSession } from "@livekit/react-native-webrtc";
import { Platform } from "react-native";

/**
 * The iPhone's session for a call. WebRTC's audio engine never sets one by itself: left in the app's own category
 * (`appAudio`, which can't record), the microphone never opens and nobody hears this person. So it is set now, and kept
 * by the engine each time it starts or changes.
 */
function appleCallAudio(speaker: boolean) {
  const session: AppleAudioConfiguration = {
    audioCategory: "playAndRecord",
    audioCategoryOptions: speaker ? ["allowBluetooth", "defaultToSpeaker"] : ["allowBluetooth"],
    audioMode: "voiceChat",
  };
  setupIOSAudioManagement(speaker, { recording: session, playout: session });
  return AudioSession.setAppleAudioConfiguration(session);
}

/** An answer on Apple's call screen: iOS alone switches the sound on and off, and the call only sets how it is used. */
let bySystem = false;
/** Whether iOS has the sound of its call on now. */
let systemOn = false;

const { default: RUNS, none: HELD } = AudioEngineAvailability;

/** The engine is held until iOS switches the sound on: started before that, behind a locked screen, it is refused. */
export async function soundBySystem(on: boolean) {
  bySystem = on;
  await AudioDeviceModule.setEngineAvailability(on && !systemOn ? HELD : RUNS);
}

/** iOS switched the sound of its call on or off: the call library is told once, as it counts, and its engine follows. */
export async function systemSound(on: boolean) {
  if (on !== systemOn) {
    systemOn = on;
    if (on) RTCAudioSession.audioSessionDidActivate();
    else RTCAudioSession.audioSessionDidDeactivate();
  }
  if (bySystem) await AudioDeviceModule.setEngineAvailability(on ? RUNS : HELD);
}

/** The call's audio session: a voice call's mode, Bluetooth and headsets first, the loudspeaker by default. */
export async function startCallAudioSession() {
  await AudioSession.configureAudio({
    android: {
      preferredOutputList: ["bluetooth", "headset", "speaker", "earpiece"],
      audioTypeOptions: AndroidAudioTypePresets.communication,
    },
  });
  if (Platform.OS === "ios") await appleCallAudio(!bySystem);
  if (!bySystem) await AudioSession.startAudioSession();
}

export const stopCallAudioSession = async () => {
  if (!bySystem) await AudioSession.stopAudioSession();
};

export async function routeToSpeaker(on: boolean) {
  if (Platform.OS === "ios") return appleCallAudio(on);
  await AudioSession.selectAudioOutput(on ? "speaker" : "earpiece");
}
