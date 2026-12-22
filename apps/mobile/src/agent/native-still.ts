import { ImageFormat, type SkCanvas, Skia } from "@shopify/react-native-skia";
import { hasNativeAvatar, storeNativeAvatar } from "@/lib/app-perf";

/**
 * Draws a still picture once on a CPU Skia surface, `width` by `height` points at `px` device pixels to one, and hands
 * its PNG to native memory under `key`: every row that shows it renders a plain native image (`StaticAvatarView`)
 * instead of a GPU canvas, a Metal layer, of its own. False when this build has no native store or the drawing failed.
 */
export function keepStill(
  key: string,
  width: number,
  height: number,
  px: number,
  draw: (canvas: SkCanvas) => void,
): boolean {
  if (hasNativeAvatar(key)) return true;
  const surface = Skia.Surface.Make(Math.max(1, Math.round(width * px)), Math.max(1, Math.round(height * px)));
  if (!surface) return false;
  try {
    const canvas = surface.getCanvas();
    canvas.scale(px, px);
    draw(canvas);
    surface.flush();
    const image = surface.makeImageSnapshot();
    try {
      const bytes = image.encodeToBytes(ImageFormat.PNG);
      return bytes.length > 0 && storeNativeAvatar(key, bytes, px);
    } finally {
      image.dispose();
    }
  } finally {
    surface.dispose();
  }
}
