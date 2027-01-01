import { useTranslation } from "react-i18next";
import Animated, { type SharedValue } from "react-native-reanimated";
import { Icon, Pressable, TakesOver, Text, useTheme } from "@/ui";
import { lettersOf } from "@/ui/button-sizes";
import { SPACE, TOUCH } from "@/ui/rhythm";
import { BAR_NAME, BarName, barTitle, GLYPH, useBarRoom, useBarStart } from "./BarTitle";

/** What the system's button that ends the bar takes around its word ("Change"). */
const BUTTON = 36;
/** The most a letter of it takes, in the system's 17-point type. */
const LETTER = 10;
/** What the glyph lacks of a finger's room, on each side of it. */
const AROUND = (TOUCH - GLYPH) / 2;

/**
 * A place's bar while its rows are being picked, in the place of its name: how many are, and the way out where the
 * menu's glyph stood. It folds as the name does, so a choice begun down the list keeps the bar it had. `action` is what
 * the bar's end says can be done with them.
 */
export function ChoiceTitle({
  y,
  title,
  action,
  onClose,
}: {
  y: SharedValue<number>;
  title: string;
  action: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const room = useBarRoom({ end: BUTTON + LETTER * lettersOf(action) });
  const starts = useBarStart();
  return (
    <TakesOver>
      <Animated.View style={[barTitle.press, barTitle.row, { maxWidth: room.bar }, starts]}>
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
      </Animated.View>
    </TakesOver>
  );
}

const PRESSED = { opacity: 0.5 };
