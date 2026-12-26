import {
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { useTranslation } from "react-i18next";
import { AppState, Keyboard, StyleSheet, TextInput, type TextInputInstance, View } from "react-native";
import { focusField } from "@/ui";
import { os } from "@/ui/Text";

/** What a page's fields tell it of its keyboard: one came for it, or the one that has it is going away. */
interface Keys {
  comes: () => void;
  goes: (field: TextInputInstance | null) => void;
}
const KeysOfPage = createContext<Keys | null>(null);

/** By then no other field came: writing is over, and the keyboard goes. */
const NOBODY_MS = 120;

/**
 * A page where one field gives way to another keeps the keyboard up in between (ADR 0339). React Native lets go of it as
 * the field that has it goes away, before the next one is there: at every Return in a document the iPhone's went down
 * and came back, and Android's stayed down. An unseen field of the page holds it for that moment. Place it around the
 * page, whose fields say so with `HandsKeysOn`.
 */
export function KeepsKeys({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const between = useRef<TextInputInstance>(null);
  const nobody = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const keys = useMemo<Keys>(
    () => ({
      comes: () => clearTimeout(nobody.current),
      goes: (field) => {
        // Android says who has it a moment after it moved: until then the last one heard of is the unseen field.
        if (!field?.isFocused() && !between.current?.isFocused()) return;
        between.current?.focus();
        clearTimeout(nobody.current);
        nobody.current = setTimeout(() => between.current?.blur(), NOBODY_MS);
      },
    }),
    [],
  );
  return (
    <KeysOfPage value={keys}>
      {children}
      {/* After the page, whose first part is the one that scrolls under the bar. */}
      <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {/* The kind of field the page's are, so the keyboard doesn't change on its way from one to the next. */}
        <TextInput
          ref={between}
          multiline
          value=""
          caretHidden
          importantForAutofill="no"
          accessibilityLabel={t("mobile.live.text.placeholder")}
          style={styles.between}
        />
      </View>
    </KeysOfPage>
  );
}

/**
 * Around a field that takes the keyboard as it comes (`autoFocus`): from the one before it, and as it goes away for the
 * next.
 */
export function HandsKeysOn({ input, children }: { input: RefObject<TextInputInstance | null>; children: ReactNode }) {
  const keys = useContext(KeysOfPage);
  useLayoutEffect(() => {
    keys?.comes();
    // iOS gave it the keyboard already. React Native hears of that only later, and it may be gone by then.
    // Android gives it as the field comes into the window, and what is asked here may get there first: a field that has
    // it before it is in sight never tells, and the page that follows the keyboard's field goes on following the last.
    if (os === "ios") input.current?.focus();
    // A part's effects are cleared before those of what stands in it, so this comes before React Native lets go.
    return () => keys?.goes(input.current);
  }, [keys, input]);
  useEffect(() => {
    if (os !== "android") return;
    // Android's menus are windows of their own, and no keyboard comes up for a field under one: opened by what was
    // picked there, it asks again once the menu is gone.
    const back = AppState.addEventListener("focus", () => {
      if (input.current?.isFocused() && !Keyboard.isVisible()) focusField(input.current);
    });
    return () => back.remove();
  }, [input]);
  return children;
}

const styles = StyleSheet.create({
  // Android gives the keyboard to nothing that has no size.
  between: { position: "absolute", left: 0, bottom: 0, width: 1, height: 1, padding: 0, opacity: 0 },
});
