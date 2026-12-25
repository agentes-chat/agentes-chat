import { expect, test } from "bun:test";
import { heicPixels, psdPixels, rawJpeg, tiffOrientation, tiffPages, turned } from "../src/lib/picture-file";

const fixture = async (name: string) =>
  new Uint8Array(await Bun.file(new URL(`fixtures/pictures/${name}`, import.meta.url)).arrayBuffer());
type Picture = ReturnType<typeof psdPixels>;
const colorAt = ({ rgba, width }: Picture, x: number, y: number) => [
  ...rgba.slice((y * width + x) * 4, (y * width + x) * 4 + 3),
];
/** The fixtures are 64 × 48, a color a quarter. */
const quarters = (p: Picture) => [colorAt(p, 5, 5), colorAt(p, 58, 5), colorAt(p, 5, 42), colorAt(p, 58, 42)];
const COLORS = [
  [220, 200, 90],
  [20, 200, 90],
  [220, 30, 90],
  [20, 30, 90],
];

test("an iPhone's HEIC decodes to its colors", async () => {
  const wasm = await Bun.file(new URL(import.meta.resolve("libheif-js/libheif-wasm/libheif.wasm"))).arrayBuffer();
  const picture = await heicPixels(await fixture("four-colors.heic"), wasm);
  expect([picture.width, picture.height]).toEqual([64, 48]);
  for (const [i, color] of quarters(picture).entries())
    for (const [n, v] of color.entries()) expect(Math.abs(v - (COLORS[i]?.[n] ?? 0))).toBeLessThan(4);
  await expect(heicPixels(new Uint8Array(64), wasm)).rejects.toThrow("No picture in this file");
});

test("a TIFF gives its pages; one that says it is huge is refused", async () => {
  const pages: Picture[] = [];
  for await (const page of tiffPages(await fixture("four-colors.tiff"))) pages.push(page);
  expect(pages).toHaveLength(1);
  expect(quarters(pages[0] as Picture)).toEqual(COLORS);
  const huge = new Uint8Array(await fixture("four-colors.tiff"));
  const view = new DataView(huge.buffer);
  const little = huge[0] === 0x49;
  const first = view.getUint32(4, little);
  // Its first two tags are its sides: a width past what is decoded is refused before any memory is taken.
  for (let at = first + 2; at < first + 2 + 12 * view.getUint16(first, little); at += 12)
    if ([256, 257].includes(view.getUint16(at, little))) {
      view.setUint16(at + 2, 4, little);
      view.setUint32(at + 8, 60_000, little);
    }
  await expect(tiffPages(huge).next()).rejects.toThrow("Not a picture we draw");
});

test("pixels turn upright", () => {
  const [a, b] = [new Uint8ClampedArray([1, 1, 1, 255]), new Uint8ClampedArray([2, 2, 2, 255])];
  const picture = { width: 2, height: 1, rgba: new Uint8ClampedArray([...a, ...b]) };
  expect(turned(picture, 1)).toBe(picture);
  expect(turned(picture, 3)).toEqual({ width: 2, height: 1, rgba: new Uint8ClampedArray([...b, ...a]) });
  expect(turned(picture, 6)).toEqual({ width: 1, height: 2, rgba: new Uint8ClampedArray([...a, ...b]) });
  expect(turned(picture, 8)).toEqual({ width: 1, height: 2, rgba: new Uint8ClampedArray([...b, ...a]) });
});

/** A Photoshop file of 2 × 1 pixels: `body` is its flat picture, with how it is packed first. */
function psd(mode: number, channels: number, body: number[], flat = 1) {
  const u16 = (n: number) => [n >> 8, n & 255];
  const u32 = (n: number) => [0, 0, ...u16(n)];
  const info = [...u32(1057).slice(2), 0, 0, ...u32(5), 0, 0, 0, 1, flat, 0];
  const resource = [0x38, 0x42, 0x49, 0x4d, ...info];
  return new Uint8Array([
    ...[0x38, 0x42, 0x50, 0x53, ...u16(1), 0, 0, 0, 0, 0, 0, ...u16(channels), ...u32(1), ...u32(2), ...u16(8)],
    ...[...u16(mode), ...u32(0), ...u32(resource.length), ...resource, ...u32(0), ...body],
  ]);
}

test("a Photoshop file shows the flat picture it keeps, plain or packed, and says when it keeps none", () => {
  const rgb = psdPixels(psd(3, 3, [0, 0, 10, 20, 30, 40, 50, 60]));
  expect([colorAt(rgb, 0, 0), colorAt(rgb, 1, 0)]).toEqual([
    [10, 30, 50],
    [20, 40, 60],
  ]);
  // One run of two, two as they are, one run of two.
  const packed = psdPixels(psd(3, 3, [0, 1, 0, 2, 0, 3, 0, 2, 255, 7, 1, 8, 9, 255, 5]));
  expect([colorAt(packed, 0, 0), colorAt(packed, 1, 0)]).toEqual([
    [7, 8, 5],
    [7, 9, 5],
  ]);
  const inks = psdPixels(psd(4, 4, [0, 0, 255, 0, 255, 0, 255, 0, 255, 0]));
  expect([colorAt(inks, 0, 0), colorAt(inks, 1, 0)]).toEqual([
    [255, 255, 255],
    [0, 0, 0],
  ]);
  expect(() => psdPixels(psd(3, 3, [0, 0, 1, 1, 1, 1, 1, 1], 0))).toThrow("Saved without its flat picture");
  expect(() => psdPixels(psd(9, 3, [0, 0]))).toThrow("don't draw");
});

test("a raw file's largest ordinary JPEG is found, never the sensor's own data", async () => {
  const jpeg = await fixture("four-colors.jpg");
  const lossless = new Uint8Array(jpeg);
  for (let at = 0; at < lossless.length - 1; at++)
    if (lossless[at] === 0xff && lossless[at + 1] === 0xc0) lossless[at + 1] = 0xc3;
  const head = new Uint8Array([0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 18, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0]);
  const raw = new Uint8Array([...head, 0xff, 0xd8, 0xff, 1, ...lossless, 0, 0, ...jpeg, 9, 9]);
  expect(rawJpeg(raw)?.jpeg).toEqual(jpeg);
  expect(tiffOrientation(raw)).toBe(6);
  expect(rawJpeg(new Uint8Array([...head, ...lossless]))).toBeNull();
  expect(tiffOrientation(jpeg)).toBe(0);
});
