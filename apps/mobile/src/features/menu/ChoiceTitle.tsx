import { useTranslation } from "react-i18next";
import { View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle } from "react-native-reanimated";
import { Icon, Pressable, TakesOver, Text, useTheme } from "@/ui";
import { SPACE, TOUCH } from "@/ui/rhythm";
import { BAR_NAME, barTitle, GLYPH, useBarRoom } from "./BarTitle";
import { titleScale } from "./logic";

/** What the bar's end takes beside its word ("Change"): the system's button around that, and the air before it. */
const BUTTON = 70;
/** The most a letter of it takes in the system's 17-point type, and one of a wide script. */
const LETTER = 10;
const WIDE_LETTER = 18;
const WIDE = /[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uff00-\uffef]/;
const wordRoom = (word: string) =>
  [...word].reduce((room, letter) => room + (WIDE.test(letter) ? WIDE_LETTER : LETTER), 0);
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
  const room = useBarRoom(BUTTON + wordRoom(action));
  const folds = useAnimatedStyle(() => ({ transform: [{ scale: titleScale(y.get()) }] }));
  return (
    <TakesOver>
      <View style={[barTitle.press, barTitle.row, { maxWidth: room }]}>
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t("mobile.common.cancel")}
          hitSlop={{ top: AROUND, bottom: AROUND, left: AROUND, right: SPACE[2] }}
          style={({ pressed }) => [barTitle.glyph, pressed && PRESSED]}
        >
          <Icon name="x" size={GLYPH} color={colors.ink} />
        </Pressable>
        <Animated.View style={[barTitle.place, folds]}>
          <Text variant="display2" numberOfLines={1} accessibilityRole="header" style={[BAR_NAME, { flexShrink: 1 }]}>
            {title}
          </Text>
        </Animated.View>
      </View>
    </TakesOver>
  );
}

const PRESSED = { opacity: 0.5 };
