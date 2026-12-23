import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { type IconName, LineIcon, Text } from "@/ui";
import { useColors } from "../shared/hooks";
import { useSurface } from "../shared/parts";

/**
 * A notice on top of Conversas: a neutral card with its color only on the icon, what happened in bold, the detail under
 * it, then its buttons (`children`). `waiting`: it waits on the person (amber), else it only tells (muted).
 */
export function HomeNotice({
  icon,
  waiting = false,
  title,
  sub,
  children,
}: {
  icon: IconName;
  waiting?: boolean;
  title: string;
  sub?: string;
  children?: ReactNode;
}) {
  const c = useColors();
  const surface = useSurface();
  return (
    <View style={styles.list}>
      <View style={[styles.card, surface]} accessibilityLiveRegion="polite">
        <View
          style={styles.line}
          accessible
          accessibilityRole="summary"
          accessibilityLabel={sub ? `${title}. ${sub}` : title}
        >
          <LineIcon name={icon} variant="callout" size={16} color={waiting ? c.amber : c.muted} />
          <View style={styles.tx}>
            <Text variant="callout" tone="ink" style={styles.bold}>
              {title}
            </Text>
            {sub ? (
              <Text variant="small" tone="muted">
                {sub}
              </Text>
            ) : null}
          </View>
        </View>
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 8 },
  card: { borderRadius: 20, paddingHorizontal: 12, paddingVertical: 12, gap: 12 },
  line: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  tx: { flex: 1, minWidth: 0 },
  bold: { fontWeight: "600" },
});
