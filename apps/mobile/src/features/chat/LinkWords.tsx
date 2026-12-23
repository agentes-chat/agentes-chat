import type { ComponentProps } from "react";
import { Text as RNText } from "react-native";
import { useTap } from "@/ui/tap";

/**
 * The words of a message that open something (a link, the name of a file, a task or a channel), inside its paragraph: a
 * tap opens it, and a flick that begins on them only moves the conversation (`useTap`). A piece of its own, so only a
 * paragraph with a link in it pays for it.
 */
export function LinkWords({ onPress, ...rest }: ComponentProps<typeof RNText> & { onPress: () => void }) {
  const tap = useTap();
  return <RNText accessibilityRole="link" {...rest} onResponderGrant={tap.landed} onPress={tap.only(onPress)} />;
}
