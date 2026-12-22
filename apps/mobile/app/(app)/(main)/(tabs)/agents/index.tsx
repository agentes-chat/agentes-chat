import { AgentsScreen } from "@/features/agents/AgentsScreen";
import { useTabRootShown } from "@/features/launch/tab-root";
import { useBarTab } from "@/features/tabs/use-bar";

/** Agents. Drawn once shown or once the app has launched (`useTabRootShown`). */
export default function AgentsTab() {
  useBarTab("agents");
  return useTabRootShown() ? <AgentsScreen /> : null;
}
