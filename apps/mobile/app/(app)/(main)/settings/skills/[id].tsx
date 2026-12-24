import { useLocalSearchParams } from "expo-router";
import { SkillScreen } from "@/features/settings/SkillsScreen";

/** A skill of the library (`id`), pushed over Skills; `?teach=1`, just installed: it asks which agents know it. */
export default function SettingsSkillRoute() {
  const { id, teach } = useLocalSearchParams<{ id: string; teach?: string }>();
  return <SkillScreen id={id ?? ""} teach={teach !== undefined} />;
}
