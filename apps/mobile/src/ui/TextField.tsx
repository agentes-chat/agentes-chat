import type { ReactNode, Ref } from "react";
import {
  type StyleProp,
  StyleSheet,
  TextInput,
  type TextInputInstance,
  type TextInputProps,
  View,
  type ViewStyle,
} from "react-native";
import { InfoHint } from "./InfoHint";
import { TOUCH } from "./rhythm";
import { SecretInput } from "./SecretInput";
import { Text, useFieldText } from "./Text";
import { useTheme } from "./theme";

/** What a key, a token or an address asks of the keyboard: nothing corrected, capitalised, suggested or kept. */
export const CODE_INPUT = {
  autoCapitalize: "none",
  autoCorrect: false,
  autoComplete: "off",
  spellCheck: false,
} as const satisfies TextInputProps;

export interface TextFieldProps extends Omit<TextInputProps, "ref" | "style" | "value"> {
  value: string;
  /** What the field is for: over it, and what a screen reader says. */
  label: string;
  /** Where the words around the field already name it: the label is only spoken. */
  bare?: boolean;
  /** Behind an ⓘ beside the label. */
  hint?: { name: string; text: string };
  /** Dots in place of the value, and `CODE_INPUT`. */
  secret?: boolean;
  /** With `secret`: a value that may hold several lines (`SecretInput`). */
  lines?: boolean;
  /** Refused: the edge turns red (the reason goes in a line under the form). */
  invalid?: boolean;
  /** Inside the field at its end (a Paste button). */
  end?: ReactNode;
  ref?: Ref<TextInputInstance | null>;
  style?: StyleProp<ViewStyle>;
}

/**
 * A field that stands on its own, in a sheet's form or a card. In a grouped list it is `GroupedTextField`, for a
 * paragraph `TextArea`.
 */
export function TextField({
  label,
  bare = false,
  hint,
  secret = false,
  lines = false,
  invalid = false,
  end,
  ref,
  style,
  ...input
}: TextFieldProps) {
  const { colors } = useTheme();
  const text = useFieldText("body");
  const words = [styles.words, text, { color: colors.ink }];
  const shared = { ref, placeholderTextColor: colors.faint, ...input };
  const field = (
    <View
      style={[
        styles.box,
        { backgroundColor: colors.raised, borderColor: invalid ? colors.danger : colors.line },
        bare && style,
      ]}
    >
      {secret ? (
        <SecretInput
          accessibilityLabel={label}
          lines={lines}
          {...shared}
          style={[lines ? null : styles.fill, ...words]}
        />
      ) : (
        <TextInput accessibilityLabel={label} {...shared} style={[styles.fill, ...words]} />
      )}
      {end}
    </View>
  );
  if (bare) return field;
  const name = (
    <Text variant="footnote" tone="muted" accessible={false}>
      {label}
    </Text>
  );
  return (
    <View style={[styles.stack, style]}>
      {hint ? (
        <InfoHint {...hint} variant="footnote">
          {name}
        </InfoHint>
      ) : (
        name
      )}
      {field}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 4 },
  box: {
    minHeight: TOUCH,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    paddingRight: 8,
  },
  // Its own height is the box's, so a tap anywhere in it types.
  fill: { flex: 1, minWidth: 0, alignSelf: "stretch" },
  // The words start where a row's do (16 in).
  words: { paddingLeft: 16, paddingRight: 8, paddingVertical: 8 },
});
