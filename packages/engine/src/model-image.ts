import { MODEL_IMAGE_BYTES } from "./avatars";

/** The longest side of a reduced copy: Anthropic's API scales a larger picture down to about this anyway. */
export const MODEL_IMAGE_SIDE = 1568;
/** JPEG qualities tried in turn until the copy fits `MODEL_IMAGE_BYTES`. */
const QUALITIES = [85, 70, 55, 40];
/** Past this many pixels a picture is not decoded at all: a 48 MP phone photo fits, a decompression bomb doesn't. */
const MAX_INPUT_PIXELS = 64_000_000;

type Size = { width: number; height: number };

/** A smaller copy of a picture for a model to look at, and the size of the picture it was made from. */
export type ReducedPicture = Size & { bytes: Uint8Array; original: Size };

/**
 * A picture past `MODEL_IMAGE_BYTES` as a JPEG an AI may be shown: turned upright, its longest side at most
 * `MODEL_IMAGE_SIDE`, transparency on white, its metadata dropped (EXIF, GPS), the first frame of an animation.
 * Null when its bytes can't be decoded or no quality brings it under the limit; the caller then says why. sharp is
 * loaded on first use: a server whose platform has no build of it still starts, and only refuses big pictures.
 */
export async function reducePictureForModel(bytes: Uint8Array): Promise<ReducedPicture | null> {
  try {
    const { default: sharp } = await import("sharp");
    const image = sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS });
    const { autoOrient: original } = await image.metadata();
    const reduced = image
      .autoOrient()
      .resize({ width: MODEL_IMAGE_SIDE, height: MODEL_IMAGE_SIDE, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" });
    for (const quality of QUALITIES) {
      const { data, info } = await reduced
        .clone()
        .jpeg({ quality, mozjpeg: true })
        .toBuffer({ resolveWithObject: true });
      if (data.byteLength <= MODEL_IMAGE_BYTES) {
        return { bytes: new Uint8Array(data), width: info.width, height: info.height, original };
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** "1920×1080": a picture's size as the notes an AI reads say it. */
export const sizeOf = ({ width, height }: Size) => `${width}×${height}`;
