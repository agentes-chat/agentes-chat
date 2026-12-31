import { rightHandOf } from "@agenteschat/client/lib/right-hand";
import { type ReactNode, useContext, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { FROM_LEFT, SkyField, useSkyLook } from "@/sky/PixelSky";
import { SKY_MELT } from "@/sky/pixel-sky";
import { useInList } from "@/ui/area";
import { EmptyState } from "@/ui/EmptyState";
import { useTheme } from "@/ui/theme";
import { useDirectory } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { ShapeContext } from "./context";
import { ListFocus } from "./focus";

/** How much of the window's height the sky takes over a page with nothing open. */
const SKY = 0.3;

/**
 * The places in the app's stack (ADR 0212): drawn there on a phone, under what is pushed over them. In columns they are
 * drawn in their own (`Columns`), and here stands the page while nothing is open.
 */
export function PlacesSeat({ navigation, children }: { navigation: object; children: ReactNode }) {
  const inList = useInList();
  const shape = useContext(ShapeContext);
  if (inList) return <ListFocus navigation={navigation}>{children}</ListFocus>;
  return shape ? <Ground beside={shape.kind === "beside" ? 0 : shape.list} /> : children;
}

/**
 * Nothing open yet: the workspace's sky and its right hand under it, who says where what you open comes. `beside`: how
 * much of it the list stands over, which it keeps clear of.
 */
function Ground({ beside }: { beside: number }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { width, height } = useWindowDimensions();
  const look = useSkyLook();
  const hand = rightHandOf(useDirectory().agents);
  const agent = useMemo(() => (hand ? agentLook(hand) : true), [hand]);
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg }]}>
      <View style={[StyleSheet.absoluteFill, FROM_LEFT]} pointerEvents="none">
        <SkyField look={look} width={width} height={height * SKY} melt={SKY_MELT} />
      </View>
      <View style={[styles.fill, { paddingLeft: beside }]}>
        <EmptyState size="page" agent={agent} title={t("mobile.columns.empty")} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
