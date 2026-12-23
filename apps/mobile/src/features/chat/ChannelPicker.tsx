import { useChannels } from "@agenteschat/client";
import { channelOptions } from "@agenteschat/client/lib/channel-refs";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Icon, OPTION_ROW, RowPressable, Text, useTheme } from "@/ui";
import { useOrgId } from "../shared/hooks";
import { ComposerPopover } from "./ComposerPopover";

/**
 * The "#" picker (the "@" picker's card): channels I can see whose name has the query (`channelOptions`), each
 * with its topic. Tapping one inserts "#name ". Nothing when none matches.
 */
export function ChannelPicker({ query, pick }: { query: string; pick: (name: string) => void }) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const options = channelOptions(query, useChannels(useOrgId()).data ?? [], 6);
  if (options.length === 0) return null;
  return (
    <ComposerPopover label={t("mobile.channelRef.list")}>
      {options.map((o, i) => (
        <RowPressable
          key={o.id}
          onPress={() => pick(o.name)}
          accessibilityRole="button"
          accessibilityLabel={t("mobile.channelRef.a11y", { name: o.name })}
          style={styles.row}
        >
          {i > 0 ? <View style={[styles.divider, { backgroundColor: c.line2 }]} /> : null}
          <Icon name={o.visibility === "private" ? "lock" : "hash"} size={MARK} color={c.muted} />
          <View style={styles.tx}>
            <Text variant="body" numberOfLines={1} style={styles.name}>
              #{o.name}
            </Text>
            {o.topic || !o.isMember ? (
              <Text variant="footnote" tone="muted" numberOfLines={1}>
                {[o.topic, o.isMember ? null : t("mobile.channelRef.notMember")].filter(Boolean).join(" · ")}
              </Text>
            ) : null}
          </View>
        </RowPressable>
      ))}
    </ComposerPopover>
  );
}

/** A row's inset, its mark and the gap to the name: the hairline above starts where the name does. */
const INSET = 16;
const MARK = 18;
const GAP = 12;

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: GAP,
    paddingVertical: 8,
    paddingHorizontal: INSET,
    minHeight: OPTION_ROW.height,
  },
  divider: { position: "absolute", top: 0, left: INSET + MARK + GAP, right: 0, height: StyleSheet.hairlineWidth },
  tx: { flex: 1, minWidth: 0 },
  name: { fontWeight: "600" },
});
