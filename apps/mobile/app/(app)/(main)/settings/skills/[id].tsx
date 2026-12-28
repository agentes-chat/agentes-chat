import { BUILDING_GUIDE_PATH } from "@agenteschat/client/lib/skills";
import { useLocalSearchParams } from "expo-router";
import { BuildingGuideScreen } from "@/features/settings/BuildingGuideScreen";
import { SkillScreen } from "@/features/skills/SkillScreen";

/**
 * A skill of the library (`id`), or the Building guide and its `topic`, pushed over Skills. `teach`: the skill was just
 * installed, so it asks who will know it.
 */
export default function SettingsSkillRoute() {
  const { id, teach, topic } = useLocalSearchParams<{ id: string; teach?: string; topic?: string }>();
  if (id === BUILDING_GUIDE_PATH) return <BuildingGuideScreen topic={topic} />;
  return <SkillScreen id={id ?? ""} teach={teach === "1"} />;
}
