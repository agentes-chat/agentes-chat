import { ActivityScreen } from "@/features/activity/ActivityScreen";
import { useTabRootShown } from "@/features/launch/tab-root";
import { useBarTab } from "@/features/tabs/use-bar";

/** Inbox (deep link `agenteschat://activity`). Drawn once shown or once the app has launched (`useTabRootShown`). */
export default function ActivityTab() {
  useBarTab("activity");
  return useTabRootShown() ? <ActivityScreen /> : null;
}
