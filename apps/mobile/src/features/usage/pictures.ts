import {
  drawPoster,
  POSTER_SIZES,
  type PosterData,
  type PosterFormat,
  type PosterId,
  type PosterLook,
} from "@agenteschat/ui/usage/posters";
import { ImageFormat, type SkImage, Skia, type SkTypefaceFontProvider } from "@shopify/react-native-skia";
import { useEffect, useRef, useState } from "react";
import { penFaces, skiaPen } from "./poster-pen";

/*
 * The usage pictures on the phone (ADR 0296, addendum of 2026-12-23), as the web's `poster-canvas.ts`: small for the
 * screen, whole for a file. Drawn on the device, from numbers the screen already shows.
 */

export interface PosterShot {
  id: PosterId;
  format: PosterFormat;
  data: PosterData;
  look: PosterLook;
}

function draw(shot: PosterShot, width: number, faces: SkTypefaceFontProvider): SkImage {
  const { w, h } = POSTER_SIZES[shot.format];
  const surface = Skia.Surface.Make(Math.round(width), Math.round((width * h) / w));
  if (!surface) throw new Error("no surface");
  drawPoster(skiaPen(surface, width / w, faces), shot.id, shot.format, shot.data, shot.look);
  const image = surface.makeImageSnapshot();
  surface.dispose();
  return image;
}

/** A picture whole: a wide one half as large again, its words are small in a link's preview. Swappable for tests. */
export const posterPicture = {
  async png(shot: PosterShot): Promise<Uint8Array> {
    const { w } = POSTER_SIZES[shot.format];
    const image = draw(shot, shot.format === "wide" ? w * 1.5 : w, await penFaces());
    const bytes = image.encodeToBytes(ImageFormat.PNG);
    image.dispose();
    return bytes;
  },
};

/** Pictures are drawn one at a time, a breath apart, so a sheet that needs several never holds a finger. */
let last: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => T): Promise<T> {
  const next = last.then(() => new Promise<void>((go) => setTimeout(go, 0))).then(work);
  last = next.catch(() => {});
  return next;
}

/** `shot` as an image `width` pixels wide; the one before stands until it is ready. Null: not drawn yet. */
export function usePosterImage(shot: PosterShot | null, width: number): SkImage | null {
  const [image, setImage] = useState<SkImage | null>(null);
  const now = useRef(shot);
  now.current = shot;
  const { id, format, data } = shot ?? {};
  const { night, workspace, names, cost, reveal } = shot?.look ?? {};
  // biome-ignore lint/correctness/useExhaustiveDependencies: by what the picture says, not by the object handed in.
  useEffect(() => {
    if (!now.current || width < 1) return;
    let on = true;
    void penFaces()
      .then((faces) => inTurn(() => (on && now.current ? draw(now.current, width, faces) : null)))
      .then((made) => on && made && setImage(made))
      .catch(() => {});
    return () => {
      on = false;
    };
  }, [id, format, data, night, workspace, names, cost, reveal, width]);
  return image;
}
