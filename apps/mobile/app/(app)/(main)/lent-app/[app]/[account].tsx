import { useLocalSearchParams } from "expo-router";
import { AccountKeysScreen } from "@/features/workspace-apps/AccountKeys";

/** My own accounts of one kind that a Workspace app uses (`/lent-app/<id>/<name>`, ADR 0408 §7), which nobody else reads. */
export default function OwnAccountKeysRoute() {
  const { app = "", account = "" } = useLocalSearchParams<{ app: string; account: string }>();
  return <AccountKeysScreen app={app} account={account} own />;
}
