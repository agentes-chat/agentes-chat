import { useLocalSearchParams } from "expo-router";
import { CharmConfirmSheet } from "@/features/devices/CharmConfirmSheet";
import { goBack } from "@/features/shared/parts";

/** A Charm asks to connect: its confirmation, from its notification or the inbox (presentation set in `_layout`). */
export default function CharmConfirmRoute() {
  const { code } = useLocalSearchParams<{ code?: string }>();
  return <CharmConfirmSheet code={code ?? ""} onClose={goBack} />;
}
