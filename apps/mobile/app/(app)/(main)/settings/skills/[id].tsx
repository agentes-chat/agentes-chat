import { BUILDING_GUIDE_PATH } from "@agenteschat/client/lib/skills";
import { useLocalSearchParams } from "expo-router";
import { BuildingGuideScreen } from "@/features/settings/BuildingGuideScreen";
import { SkillScreen } from "@/features/skills/SkillScreen";
import { SkillVersionScreen } from "@/features/skills/VersionScreen";

/**
 * A skill of the library (`id`), or the Building guide and its `topic`, pushed over Skills. `teach`: the skill was just
 * installed, so it asks who will know it. `change`: open on that change of it. `version`: that line of its history,
 * pushed over its page.
 */
export default function SettingsSkillRoute() {
  const { id, teach, topic, change, version } = useLocalSearchParams<{
    id: string;
    teach?: string;
    topic?: string;
    change?: string;
    version?: string;
  }>();
  if (id === BUILDING_GUIDE_PATH) return <BuildingGuideScreen topic={topic} />;
  if (version) return <SkillVersionScreen id={id ?? ""} event={version} />;
  return <SkillScreen id={id ?? ""} teach={teach === "1"} change={change} />;
}
