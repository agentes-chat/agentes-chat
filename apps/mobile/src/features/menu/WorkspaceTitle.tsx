import { memo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import Animated, { Keyframe, type SharedValue, useAnimatedStyle } from "react-native-reanimated";
import { useOrg } from "@/providers/org";
import { Icon, PAGE_X, PressScale, Text, useTheme } from "@/ui";
import { router } from "@/ui/navigation";
import { useContentWidth } from "@/ui/pane";
import { SCREEN_X, SPACE, TOUCH } from "@/ui/rhythm";
import { systemText } from "@/ui/Text";
import { motion } from "@/ui/theme";
import { scaleMetrics, weights } from "@/ui/type-scale";
import { useDocked } from "../dock/here";
import { WorkspaceMark } from "../me/WorkspacesPages";
import { isMine, workspaceLabel } from "../me/workspaces-logic";
import { useMyFace } from "../shared/tabHeader";
import { useMenu } from "./control";
import { TITLE, titleScale } from "./logic";

const ANDROID = Platform.OS === "android";
const MARK = 36;
const ARROW = 20;
/** What the bar's end takes of its width, with the air before it: you, and the "+" where no toolbar has it. */
const END = ANDROID ? 112 : 120;
const END_DOCKED = 68;
/** The hold that opens the workspaces as a sheet (ADR 0154). */
const HOLD_MS = 350;

const LARGE = systemText("title1", weights.bold);
/** A step under a large title, as the mark beside it is a step under a row's picture. */
const NAME = { ...LARGE, ...scaleMetrics(LARGE.fontSize ?? 28, LARGE.lineHeight ?? 34, TITLE.size) };

/** Another workspace: its mark and its name come in as its home slides back over the menu. */
const MARK_IN = new Keyframe({
  0: { opacity: 0, transform: [{ scale: 0.5 }] },
  100: { opacity: 1, transform: [{ scale: 1 }], easing: motion.easeOut },
})
  .duration(320)
  .delay(80);
const NAME_IN = new Keyframe({
  0: { opacity: 0, transform: [{ translateY: 8 }] },
  100: { opacity: 1, transform: [{ translateY: 0 }], easing: motion.easeOut },
})
  .duration(motion.unfold)
  .delay(130);

/**
 * The workspace you are in, as Conversas' title (ADR 0035, addendum of 2026-12-22): its mark and its name, in the bar
 * itself, and the door to the menu under the home, where the others are. Where there is no menu (a wide window) it
 * opens the workspaces as a sheet, as holding it does anywhere. A personal workspace of yours is your name alone: your
 * photo already ends the bar. As the list goes under the bar it folds to about the size of a bar's own title.
 */
export const WorkspaceTitle = memo(function WorkspaceTitle({ y }: { y: SharedValue<number> }) {
  const { t } = useTranslation();
  const { colors, reducedMotion } = useTheme();
  const { org, orgs, orgId } = useOrg();
  const menu = useMenu();
  const docked = useDocked();
  const face = useMyFace();
  const room = useContentWidth() - PAGE_X - (docked ? END_DOCKED : END);
  // The first name is there with the bar; one that takes its place comes in.
  const [at, setAt] = useState({ orgId, moved: false });
  if (at.orgId !== orgId) setAt({ orgId, moved: true });
  const comes = at.moved && !reducedMotion;
  const folds = useAnimatedStyle(() => ({ transform: [{ scale: titleScale(y.get()) }] }));
  if (!org) return null;
  const name = workspaceLabel(org, orgs, face.name);
  const openSheet = () => router.push("/workspaces-sheet");
  return (
    <PressScale
      fill={false}
      onPress={menu ? menu.open : openSheet}
      onLongPress={openSheet}
      delayLongPress={HOLD_MS}
      accessibilityRole="button"
      accessibilityLabel={`${name}, ${t(menu ? "mobile.menu.title" : "mobile.me.workspaces")}`}
      accessibilityHint={t("mobile.me.workspacesHoldHint")}
      style={[styles.press, { maxWidth: room }]}
    >
      <Animated.View style={[styles.row, folds]}>
        {isMine(org) ? null : (
          <Animated.View key={`mark ${orgId}`} {...(comes ? { entering: MARK_IN } : {})}>
            <WorkspaceMark org={org} size={MARK} />
          </Animated.View>
        )}
        <Animated.View key={`name ${orgId}`} style={styles.words} {...(comes ? { entering: NAME_IN } : {})}>
          <Text variant="display2" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={NAME}>
            {name}
          </Text>
        </Animated.View>
        <View style={styles.arrow}>
          <Icon name="chev" size={ARROW} weight="semibold" color={colors.muted} />
        </View>
      </Animated.View>
    </PressScale>
  );
});

const styles = StyleSheet.create({
  // The bar holds a view 16 in: 4 more, and the mark stands over the list's pictures.
  press: { marginLeft: PAGE_X - SCREEN_X, borderRadius: SPACE[3] },
  row: { minHeight: TOUCH, flexDirection: "row", alignItems: "center", gap: SPACE[3], transformOrigin: "left center" },
  words: { flexShrink: 1 },
  // The arrow belongs to the name: 4 from its last letter.
  arrow: { marginLeft: -SPACE[2] },
});
