import { Image } from "expo-image";
import { useEffect, useMemo, useState } from "react";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { appHeaders, useSessionCookie } from "@/lib/auth";
import { photoSource } from "@/lib/photo";
import { serverUrl } from "@/lib/server";
import { useTheme } from "@/ui/theme";

/**
 * An agent's own image (ADR 0282) in its tile, the web's `ac-avatar--image`: a rounded square with a hairline at
 * every size, the image covering it, loaded with the session (the server's file is the workspace's). `fallback` (its
 * drawn face) shows while the session is read and if the image fails.
 */
export function AgentImage({
  image,
  size,
  radius,
  label,
  fallback,
}: {
  image: string;
  size: number;
  radius: number | undefined;
  label: string;
  fallback: React.ReactNode;
}) {
  const { colors: c } = useTheme();
  const cookie = useSessionCookie();
  const source = useMemo(() => {
    const s = photoSource(image, serverUrl(), appHeaders(cookie ?? ""));
    // Asked for without the session's cookie, the server refuses it: wait for it.
    return s?.headers && cookie === undefined ? null : s;
  }, [image, cookie]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (image) setFailed(false);
  }, [image]);
  if (!source || failed) return <>{fallback}</>;
  const tile: StyleProp<ViewStyle> = {
    width: size,
    height: size,
    borderRadius: radius ?? size * 0.3,
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.line,
  };
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label} style={tile}>
      <Image
        source={source}
        // Never on the phone's disk: the server asks again who may see it (`no-cache`), and someone who leaves the
        // workspace stops seeing it once the app starts again.
        cachePolicy="memory"
        recyclingKey={source.uri}
        transition={0}
        contentFit="cover"
        onError={() => setFailed(true)}
        style={StyleSheet.absoluteFill}
        accessibilityIgnoresInvertColors
      />
    </View>
  );
}
