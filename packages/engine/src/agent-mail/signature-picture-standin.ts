import { createHash } from "node:crypto";
import { rgbaPng } from "../site-icon-picture";

/**
 * Stands in for `signature-picture.ts` until it is here, with its functions: a plain color made of what it is given in
 * place of the drawing, and an upload stretched to the size.
 */

const [WIDTH, HEIGHT] = [800, 200];

export async function signaturePicture(drawing: {
  look: unknown;
  name: string;
  workspace: string;
  accent: string | null;
  background: "color" | "light" | "day" | "night" | { photo: string };
  photo: Uint8Array | null;
  logo: Uint8Array | null;
}): Promise<Uint8Array | null> {
  const [r = 0, g = 0, b = 0] = createHash("sha256").update(JSON.stringify(drawing)).digest();
  const pixels = new Uint8Array(WIDTH * HEIGHT * 4);
  for (let i = 0; i < pixels.length; i += 4) pixels.set([r, g, b, 255], i);
  return rgbaPng(pixels, WIDTH, HEIGHT);
}

/** Whether the picture says both names: Latin letters here. */
export const signatureSaysNames = (name: string, workspace: string): boolean =>
  /^[\p{Script=Latin}\p{Script=Common}]*$/u.test(name + workspace);

export async function redrawPicture(
  file: Uint8Array,
  _: { x: number; y: number; use: "picture" | "photo" },
): Promise<{ bytes: Uint8Array; contentType: "image/png" | "image/jpeg" } | null> {
  try {
    const picture = new Bun.Image(file, { maxPixels: 40_000_000 }).resize(WIDTH, HEIGHT);
    return { bytes: await picture.png().bytes(), contentType: "image/png" };
  } catch {
    return null;
  }
}
