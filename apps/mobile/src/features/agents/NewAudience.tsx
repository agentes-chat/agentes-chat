import type { Agent, AgentAudience, AudienceMode } from "@agenteschat/client";
import { useRoles } from "@agenteschat/client";
import { audienceModeKey, audienceSummary, PRIVATE_AUDIENCE } from "@agenteschat/client/lib/audience";
import { rolePicksInSight } from "@agenteschat/client/lib/personal-view";
import { isEveryone, sortRoles } from "@agenteschat/client/lib/roles";
import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native";
import { useOrg } from "@/providers/org";
import {
  GROUPED_ROW,
  type GroupedRowProps,
  Icon,
  type IconName,
  LineIcon,
  Pressable,
  RoleMark,
  Text,
  TOUCH,
  useTheme,
} from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { openOptionPick, type PickChoice } from "../dashboards/option-pick";
import { usePersonalView } from "../settings/hooks";
import { Face } from "../shared/Face";
import { useDirectory, useMeId } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";
import { pickStore } from "./pick-store";

const MODES: { mode: AudienceMode; icon: IconName }[] = [
  { mode: "owner", icon: "person" },
  { mode: "everyone", icon: "audienceEveryone" },
  { mode: "people", icon: "members" },
];

interface NewAudienceOf {
  value: AgentAudience;
  onChange: (next: AgentAudience) => void;
}

/**
 * Who will talk to an agent I am making, or to a team's, as the web's `NewAudience`: only me until I pick everyone, or
 * some people and roles on the screen that lists them. Whether other agents consult it for the rest starts off and is
 * its page's. Null for someone alone in a personal workspace, who has nobody else to pick.
 */
function useNewAudience({ value, onChange }: NewAudienceOf): { label: string; choose: () => void } | null {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const meId = useMeId() ?? "";
  const dir = useDirectory();
  const { solo } = usePersonalView();
  const roles = useRoles(orgId).data?.roles ?? [];
  if (solo && value.mode === "owner") return null;
  const only = t("audience.onlyYouForNow");
  const some = value.mode === "people";
  const pickSome = () => {
    const picked = some ? value : PRIVATE_AUDIENCE;
    const offered = rolePicksInSight(org, roles, picked.roleIds ?? [])
      ? sortRoles(roles.filter((r) => !isEveryone(r)))
      : [];
    const options: PickChoice[] = [
      ...offered.map((r) => ({
        key: `role:${r.id}`,
        label: r.name,
        leading: <RoleMark color={r.color} icon={r.icon} />,
        group: t("settings.section.roles"),
      })),
      ...[...dir.memberById.values()]
        .filter((m) => m.userId !== meId)
        .map((m) => ({
          key: `person:${m.userId}`,
          label: m.name,
          leading: <Face who={{ type: "person", id: m.userId }} size={GROUPED_ROW.lead} live={false} />,
          group: t("audience.people"),
          keywords: m.email,
        })),
    ];
    const idsOf = (keys: readonly string[], kind: string) =>
      keys.flatMap((key) => (key.startsWith(kind) ? [key.slice(kind.length)] : []));
    openOptionPick({
      title: t("audience.section"),
      many: true,
      options,
      values: [...(picked.roleIds ?? []).map((id) => `role:${id}`), ...picked.userIds.map((id) => `person:${id}`)],
      // With nobody checked it is mine alone, as it started.
      apply: (keys) =>
        onChange(
          keys.length === 0
            ? PRIVATE_AUDIENCE
            : {
                ...PRIVATE_AUDIENCE,
                mode: "people",
                roleIds: idsOf(keys, "role:"),
                userIds: idsOf(keys, "person:"),
              },
        ),
    });
    router.push("/option-pick");
  };
  const choose = async () => {
    const key = await pickOne({
      title: t("audience.section"),
      value: value.mode,
      options: MODES.map(({ mode, icon }) => ({
        key: mode,
        label: mode === "owner" ? only : t(audienceModeKey(org, mode)),
        leading: { kind: "icon", name: icon },
      })),
    });
    if (key === "people") pickSome();
    else if (key === "owner") onChange(PRIVATE_AUDIENCE);
    else if (key === "everyone") onChange({ ...PRIVATE_AUDIENCE, mode: "everyone" });
  };
  return {
    label:
      value.mode === "owner"
        ? only
        : audienceSummary(
            t,
            { audience: value, ownerUserId: meId } as Agent,
            (id) => dir.memberById.get(id)?.name,
            (id) => roles.find((r) => r.id === id)?.name,
            org,
          ),
    choose: () => void choose(),
  };
}

/** The choice as a row of a page's list. */
export function useNewAudienceRow(of: NewAudienceOf): GroupedRowProps | null {
  const { t } = useTranslation();
  const who = useNewAudience(of);
  return (
    who && {
      icon: "members",
      label: t("audience.section"),
      value: who.label,
      wholeValue: true,
      menu: true,
      onPress: who.choose,
    }
  );
}

/** The same choice on the card that proposes the agent, flat as its other lines are. */
export function NewAudienceLine({ disabled = false, ...of }: NewAudienceOf & { disabled?: boolean }) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const who = useNewAudience(of);
  if (!who) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${t("audience.section")}, ${who.label}`}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={who.choose}
      style={({ pressed }) => [styles.line, pressed && styles.pressed]}
    >
      <LineIcon name="members" size={15} color={c.muted} variant="small" />
      <Text variant="small" style={styles.words}>
        <Text variant="small" style={styles.bold}>
          {t("audience.section")}
        </Text>{" "}
        · {who.label}
      </Text>
      <Icon name="updown" size={14} color={c.faint} />
    </Pressable>
  );
}

/** What was picked on each card, by its message: a card far up the list is drawn anew when it comes back. */
const onCards = pickStore<ReadonlyMap<string, AgentAudience>>();

export function usePickedAudience(messageId: string) {
  const picked = useSyncExternalStore(onCards.subscribe, () => onCards.now()?.get(messageId));
  const pick = (next: AgentAudience) => onCards.open(new Map([...(onCards.now() ?? []), [messageId, next]]));
  return [picked, pick] as const;
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "center", gap: SPACE[2], minHeight: TOUCH },
  pressed: { opacity: 0.6 },
  words: { flex: 1 },
  bold: { fontWeight: "600" },
});
