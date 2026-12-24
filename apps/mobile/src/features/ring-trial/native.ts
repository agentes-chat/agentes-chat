import { type EventSubscription, requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

/** The trial of Apple's call screen (modules/ring-trial): PushKit, CallKit, the asking and the log are all native. */
interface RingTrialNative {
  state(): Promise<{ log: string; pushReady: boolean; answerAtOnce: boolean }>;
  /** The call answered on Apple's screen, once: its ids and the sign-in kept for a locked phone. */
  takeAnswer(): Promise<Record<
    "server" | "orgId" | "meId" | "cookie" | "callId" | "channelId" | "audioOn",
    string
  > | null>;
  pushAddress(): Promise<string | null>;
  setSignIn(json: string): Promise<void>;
  ring(afterSeconds: number): Promise<void>;
  socketRing(): Promise<void>;
  connected(): Promise<void>;
  over(why: string): Promise<void>;
  setAnswerAtOnce(on: boolean): Promise<void>;
  say(line: string): Promise<void>;
  clean(): Promise<void>;
  addListener(event: "answer" | "end", listener: () => void): EventSubscription;
  addListener(event: "audio" | "mute", listener: (e: { on: boolean }) => void): EventSubscription;
}

export const ringTrial = Platform.OS === "ios" ? requireOptionalNativeModule<RingTrialNative>("RingTrial") : null;
