import * as Clipboard from "expo-clipboard";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { Button, CODE_INPUT, GroupedTextField } from "@/ui";

/** The key's row: the field as a secret, "Colar" beside it while it is empty. */
export function KeyField({
  value,
  onChange,
  label,
  placeholder,
  onSubmit,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  /** Under no header of its own: the label inside the empty field (under one, it would say the header again). */
  placeholder?: string;
  onSubmit: () => void;
}) {
  return (
    <GroupedTextField
      headed
      label={label}
      value={value}
      onChangeText={onChange}
      secureTextEntry
      textContentType="none"
      {...CODE_INPUT}
      {...(placeholder ? { placeholder } : {})}
      returnKeyType="done"
      onSubmitEditing={onSubmit}
      end={value ? null : <PasteKey onPaste={onChange} />}
    />
  );
}

/** What the clipboard holds, into the field it stands in. */
export function PasteKey({ onPaste }: { onPaste: (value: string) => void }) {
  const { t } = useTranslation();
  return (
    // A button keeps to its row's top (`alignSelf: flex-start`): its box holds it on the field's middle.
    <View>
      <Button
        variant="secondary"
        size="sm"
        label={t("mobile.connectors.paste")}
        onPress={() => void Clipboard.getStringAsync().then((v) => onPaste(v.trim()))}
      />
    </View>
  );
}
