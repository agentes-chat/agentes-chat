import i18n from "i18next";
import { Alert } from "react-native";

/**
 * The system's confirmation before something that can't be undone here (the web's confirm dialogs). Leaving it is one
 * word everywhere, Cancel: `action` names what happens, so it is never "Cancel" itself.
 */
export function confirmAction({
  title,
  text,
  action,
  destructive = true,
  onConfirm,
}: {
  title: string;
  text?: string | undefined;
  action: string;
  destructive?: boolean;
  onConfirm: () => void;
}) {
  Alert.alert(title, text, [
    { text: i18n.t("common.cancel"), style: "cancel" },
    { text: action, style: destructive ? "destructive" : "default", onPress: onConfirm },
  ]);
}
