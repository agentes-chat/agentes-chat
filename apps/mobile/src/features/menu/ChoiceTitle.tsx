import { useTranslation } from "react-i18next";
import { View } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import { Icon, Pressable, TakesOver, Text, useTheme } from "@/ui";
import { SPACE, TOUCH } from "@/ui/rhythm";
import { BAR_NAME, BarName, barTitle, GLYPH, useBarRoom } from "./BarTitle";

/** What the bar's end takes with a word in it ("Change"), and the air before that. */
const ACTION = 128;
/** What the glyph lacks of a finger's room, on each side of it. */
const AROUND = (TOUCH - GLYPH) / 2;

/**
 * A place's bar while its rows are being picked, in the place of its name: how many are, and the way out where the
 * menu's glyph stood. It folds as the name does, so a choice begun down the list keeps the bar it had.
 */
export function ChoiceTitle({ y, title, onClose }: { y: SharedValue<number>; title: string; onClose: () => void }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const room = useBarRoom({ end: ACTION });
  return (
    <TakesOver>
      <View style={[barTitle.press, barTitle.row, { maxWidth: room.bar }]}>
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t("mobile.common.cancel")}
          hitSlop={{ top: AROUND, bottom: AROUND, left: AROUND, right: SPACE[2] }}
          style={({ pressed }) => [barTitle.glyph, pressed && PRESSED]}
        >
          <Icon name="x" size={GLYPH} color={colors.ink} />
        </Pressable>
        <BarName y={y} room={room.name}>
          <Text variant="display2" numberOfLines={1} accessibilityRole="header" style={[BAR_NAME, { flexShrink: 1 }]}>
            {title}
          </Text>
        </BarName>
      </View>
    </TakesOver>
  );
}

const PRESSED = { opacity: 0.5 };
