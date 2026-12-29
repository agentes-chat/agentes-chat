import { type SignatureBackground, type SignatureOf, useSignaturePreview } from "@agenteschat/client";
import type { SignatureDraft } from "@agenteschat/client/lib/agent-email";
import type { AgentColorName } from "@agenteschat/ui/agent/engine";
import {
  AlphaType,
  Canvas,
  ColorType,
  FilterMode,
  MipmapMode,
  Image as Pixels,
  Skia,
} from "@shopify/react-native-skia";
import { Image } from "expo-image";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { useOrg } from "@/providers/org";
import { haptics, Icon, PictureTile, SCREEN_X, TOUCH } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { useColors } from "../shared/hooks";
import { SIGNATURE_SKIES, type SignatureSky, signatureSky } from "./signature-sky";

const GAP = SPACE[2];
/** The skies and the photo, in one row. */
const TILES = SIGNATURE_SKIES.length + 1;
const WIDEST = 72;
/** Points to a sky's pixel, as in the picture itself. */
const PIXEL = 3;
const NEAREST = { filter: FilterMode.Nearest, mipmap: MipmapMode.None };

function SkyTile({ sky, color, width, height }: { sky: SignatureSky; color: AgentColorName } & Size) {
  const w = Math.ceil(width / PIXEL);
  const h = Math.ceil(height / PIXEL);
  const image = useMemo(
    () =>
      Skia.Image.MakeImage(
        { width: w, height: h, alphaType: AlphaType.Opaque, colorType: ColorType.RGBA_8888 },
        Skia.Data.fromBytes(signatureSky(sky, color, w, h)),
        w * 4,
      ),
    [sky, color, w, h],
  );
  return image ? (
    <Canvas style={{ width, height }}>
      <Pixels image={image} x={0} y={0} width={w * PIXEL} height={h * PIXEL} fit="fill" sampling={NEAREST} />
    </Canvas>
  ) : null;
}

type Size = { width: number; height: number };

/** The photo as it stands behind the agent, by the picture's own end, where nothing is over it. */
function PhotoTile({ of, photo, width, height }: { of: SignatureOf; photo: string } & Size) {
  const { data } = useSignaturePreview(useOrg().orgId, of, {
    kind: "made",
    background: { photo },
    logo: false,
    line: null,
  });
  return data?.picture ? (
    <Image source={{ uri: data.picture }} contentFit="cover" contentPosition="right" style={{ width, height }} />
  ) : null;
}

/**
 * What stands behind the agent in a picture made for it: four skies, and a photo of one's own. The photo's tile takes
 * one the first time, puts it back after another background, and pressed once more takes another.
 */
export function SignatureBackgrounds({
  of,
  color,
  draft: { background, photo },
  onPick,
  onPhoto,
}: {
  of: SignatureOf;
  color: AgentColorName;
  draft: Pick<SignatureDraft, "background" | "photo">;
  onPick: (background: SignatureBackground) => void;
  onPhoto: () => void;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const { width: screen } = useWindowDimensions();
  const width = Math.min(WIDEST, Math.floor((screen - SCREEN_X * 2 - GAP * (TILES - 1)) / TILES));
  const size = { width, height: TOUCH };
  const pick = (next: SignatureBackground) => {
    haptics.selection();
    onPick(next);
  };
  const own = typeof background === "object";
  return (
    <View
      style={styles.row}
      accessibilityRole="radiogroup"
      accessibilityLabel={t("settings.account.chat.wallpaper.title")}
    >
      {SIGNATURE_SKIES.map((sky) => (
        <PictureTile
          key={sky}
          {...size}
          on={background === sky}
          label={t(`agentEmail.signature.sky.${sky}`)}
          onPress={() => {
            if (background !== sky) pick(sky);
          }}
        >
          <SkyTile sky={sky} color={color} {...size} />
        </PictureTile>
      ))}
      <PictureTile
        {...size}
        on={own}
        label={t("settings.account.chat.wallpaper.name.photo")}
        onPress={() => (photo && !own ? pick({ photo }) : onPhoto())}
        style={[styles.photo, { backgroundColor: c.raised }]}
      >
        {photo ? <PhotoTile of={of} photo={photo} {...size} /> : <Icon name="image" size={20} color={c.ink2} />}
      </PictureTile>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: GAP },
  photo: { alignItems: "center", justifyContent: "center" },
});
