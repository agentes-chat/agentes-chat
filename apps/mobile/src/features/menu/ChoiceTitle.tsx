import { useTranslation } from "react-i18next";
import { View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle } from "react-native-reanimated";
import { Icon, Pressable, TakesOver, Text, useTheme } from "@/ui";
import { SPACE, TOUCH } from "@/ui/rhythm";
import { os } from "@/ui/Text";
import { widthOf } from "@/ui/word-width";
import { BAR_NAME, barTitle, GLYPH, useBarRoom } from "./BarTitle";
import { titleScale } from "./logic";

/** What ends the bar beside its word ("Change"): the system's button around that, and the air before it. */
const BUTTON = 54;
/** How large the system writes that word. */
const WORD = 17;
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
  const room = useBarRoom(BUTTON + WORD * widthOf(action));
  const folds = useAnimatedStyle(() => ({ transform: [{ scale: titleScale(y.get()) }] }));
  return (
    <TakesOver>
      <View style={[barTitle.press, barTitle.row, room]}>
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t("mobile.common.cancel")}
          hitSlop={{ top: AROUND, bottom: AROUND, left: AROUND, right: SPACE[2] }}
          style={({ pressed }) => [barTitle.glyph, pressed && PRESSED]}
        >
          <Icon name="x" size={GLYPH} color={colors.ink} />
        </Pressable>
        <Animated.View style={[barTitle.place, WORDS, folds]}>
          <Text
            variant="display2"
            numberOfLines={1}
            // Beside a long word it gets a little smaller before it is cut.
            adjustsFontSizeToFit
            minimumFontScale={0.8}
            accessibilityRole="header"
            style={[BAR_NAME, COUNT]}
          >
            {title}
          </Text>
        </Animated.View>
      </View>
    </TakesOver>
  );
}

/** Nothing stands past them, as the dot past a name's arrow does. */
const WORDS = { paddingRight: 0 };
/**
 * As tall as its letters on an iPhone, which sets what it makes smaller under the middle of a line of a fixed height.
 * Android keeps it in the middle, and sets letters that have no such line a little low.
 */
const COUNT = os === "ios" ? { flexShrink: 1, lineHeight: undefined } : { flexShrink: 1 };
const PRESSED = { opacity: 0.5 };
