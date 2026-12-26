import { createContext, type ReactNode, type RefObject, useCallback, useContext, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, TextInput, type TextInputInstance, View } from "react-native";

/** Tells the page that the field with the keyboard is going away. */
const Leaves = createContext<(() => void) | null>(null);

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
  const hold = useCallback(() => {
    between.current?.focus();
    // Only where it is still the one with the keyboard.
    setTimeout(() => between.current?.blur(), NOBODY_MS);
  }, []);
  return (
    <Leaves value={hold}>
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
    </Leaves>
  );
}

/** Around a field that takes the keyboard as it comes: from the one before it, and as it goes away for the next. */
export function HandsKeysOn({ input, children }: { input: RefObject<TextInputInstance | null>; children: ReactNode }) {
  const leaves = useContext(Leaves);
  useLayoutEffect(() => {
    // The system gave it the keyboard already. React Native hears of that only later, and it may be gone by then.
    input.current?.focus();
    // A part's effects are cleared before those of what stands in it, so this comes before React Native lets go.
    return () => {
      if (input.current?.isFocused()) leaves?.();
    };
  }, [leaves, input]);
  return children;
}

const styles = StyleSheet.create({
  // Android gives the keyboard to nothing that has no size.
  between: { position: "absolute", left: 0, bottom: 0, width: 1, height: 1, padding: 0, opacity: 0 },
});
