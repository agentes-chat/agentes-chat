import { useLocalSearchParams } from "expo-router";
import type { AgentView } from "@/features/agents/view-link";
import { AgentViewScreen } from "@/features/agents/views/AgentViewScreen";
import { FocusLive } from "@/features/shared/parts";

const VIEWS: readonly AgentView[] = ["access", "memory", "did"];

/** One part of an agent on its own screen (`?v=access|memory|did`), pushed from its page. */
export default function AgentViewRoute() {
  const { id, v } = useLocalSearchParams<{ id: string; v?: string }>();
  const view = VIEWS.find((x) => x === v) ?? "access";
  return (
    <FocusLive>
      <AgentViewScreen key={`${id}:${view}`} id={id} view={view} />
    </FocusLive>
  );
}
