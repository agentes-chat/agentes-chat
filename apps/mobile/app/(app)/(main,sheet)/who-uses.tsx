import { useLocalSearchParams } from "expo-router";
import { WhoUsesScreen } from "@/features/ai/WhoUses";
import { type WhoUsesParams, whoSourceOf } from "@/features/ai/who-uses";

/** "Quem usa X?" for an AI account, an API key or a computer's own sign-in (`whoUsesHref`), `ids` starting checked. */
export default function WhoUsesRoute() {
  const p = useLocalSearchParams<WhoUsesParams & Record<string, string>>();
  return <WhoUsesScreen source={whoSourceOf(p)} agentIds={(p.ids ?? "").split(",").filter(Boolean)} />;
}
