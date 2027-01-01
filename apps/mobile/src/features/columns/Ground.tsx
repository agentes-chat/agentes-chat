import { rightHandOf } from "@agenteschat/client/lib/right-hand";
import { type ReactNode, useContext, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { LivePause } from "@/agent/live";
import { FROM_LEFT, SkyField, useSkyLook } from "@/sky/PixelSky";
import { SKY_MELT } from "@/sky/pixel-sky";
import { useInList } from "@/ui/area";
import { EmptyState } from "@/ui/EmptyState";
import { useTheme } from "@/ui/theme";
import { useDirectory } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { ColumnsContext } from "./context";
import { ListFocus } from "./focus";

/** How much of the window's height the sky takes beside the list with nothing open. */
const SKY = 0.3;

/**
 * The places in the app's stack (ADR 0212): drawn there on a phone, under what is pushed over them. In columns they
 * stand in the list's own (`Columns`), under the stack, whose root is nothing at all: what is pushed over it slides over
 * them.
 */
export function PlacesSeat({ navigation, children }: { navigation: object; children: ReactNode }) {
  const inList = useInList();
  const inColumns = useContext(ColumnsContext);
  if (inList) return <ListFocus navigation={navigation}>{children}</ListFocus>;
  return inColumns ? null : children;
}

/**
 * What stands beside the list, where it is a column always, until something is opened there: the workspace's sky and its
 * right hand under it, who says where what you open comes. `covered`: a page is over it.
 */
export function Ground({ covered }: { covered: boolean }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { width, height } = useWindowDimensions();
  const look = useSkyLook();
  const hand = rightHandOf(useDirectory().agents);
  const agent = useMemo(() => (hand ? agentLook(hand) : true), [hand]);
  return (
    <View
      style={[styles.fill, { backgroundColor: colors.bg }]}
      accessibilityElementsHidden={covered}
      importantForAccessibility={covered ? "no-hide-descendants" : "auto"}
    >
      <View style={[StyleSheet.absoluteFill, FROM_LEFT]} pointerEvents="none">
        <SkyField look={look} width={width} height={height * SKY} melt={SKY_MELT} />
      </View>
      <LivePause paused={covered}>
        <EmptyState size="page" agent={agent} title={t("mobile.columns.empty")} />
      </LivePause>
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1, overflow: "hidden" } });
