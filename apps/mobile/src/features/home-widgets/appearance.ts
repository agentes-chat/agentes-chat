import { LANDSCAPE_H, LANDSCAPE_W, landscape } from "@agenteschat/ui/widgets/landscape";
import type { WidgetGround } from "@agenteschat/ui/widgets/look";
import { ImageFormat } from "@shopify/react-native-skia";
import { cellImage } from "../dashboards/cell-image";
import { widgetTones } from "../dashboards/logic";
import { stillFace } from "../live-activity/faces";
import type { Directory } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import type { CardLook, HomeCard } from "./card";

// A dashboard's byline, drawn with the same avatar as the Live Activity. No directory ids or file URLs in a card.
const looks = new WeakMap<object, CardLook>();

export function cardLook(dir: Directory, agentId: string): CardLook {
  const agent = dir.anyAgent(agentId);
  const cached = agent && looks.get(agent);
  if (cached) return cached;
  const look = agentLook(agent);
  const colors: CardLook = {
    light: widgetTones(look.color, false).stroke,
    dark: widgetTones(look.color, true).stroke,
  };
  if (agent) {
    colors.agent = agent.name;
    try {
      colors.face = stillFace(agent.id, look, 48)?.encodeToBase64(ImageFormat.PNG, 100);
    } catch {
      // The name is still useful on its own.
    }
    looks.set(agent, colors);
  }
  return colors;
}

// No images from the network or the agent. These ten possible drawings contain only the kit's pixels.
const scenes = new Map<WidgetGround, NonNullable<HomeCard["art"]>>();

export function homeLandscape(ground: WidgetGround): HomeCard["art"] {
  const cached = scenes.get(ground);
  if (cached) return cached;
  const encode = (dark: boolean) => {
    const { cells, tones } = landscape(ground, dark);
    const image = cellImage(cells, LANDSCAPE_W, LANDSCAPE_H, tones);
    try {
      return image?.encodeToBase64(ImageFormat.PNG, 100);
    } finally {
      image?.dispose();
    }
  };
  try {
    const light = encode(false);
    const dark = encode(true);
    if (!light || !dark) return;
    const art = { light, dark };
    scenes.set(ground, art);
    return art;
  } catch {
    // Pictures are optional, including during a cold background refresh.
    return;
  }
}
