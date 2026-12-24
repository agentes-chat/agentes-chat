import { Redirect, useLocalSearchParams } from "expo-router";
import { AgentMemoriesScreen } from "@/features/memory/AgentMemoriesScreen";
import { isSafeId } from "@/features/shared/logic";

/** All an agent knows (`/agent-memories/<id>`), pushed from its page and from Memória. */
export default function AgentMemoriesRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  if (!isSafeId(id)) return <Redirect href="/memory" />;
  return <AgentMemoriesScreen key={id} agentId={id} />;
}
