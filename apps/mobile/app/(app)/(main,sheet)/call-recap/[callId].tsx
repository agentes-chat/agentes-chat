import { useLocalSearchParams } from "expo-router";
import { RecapScreen } from "@/features/calls/RecapScreen";

/**
 * A call's whole recap and its transcript, pushed from its card in the conversation; `?source=charm` for the minutes
 * of a conversation a Charm recorded (ADR 0320), named by its recording.
 */
export default function CallRecapRoute() {
  const { callId, source } = useLocalSearchParams<{ callId: string; source?: string }>();
  return <RecapScreen callId={callId ?? ""} source={source === "charm" ? "charm" : "call"} />;
}
