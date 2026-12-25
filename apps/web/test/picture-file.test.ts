import { afterEach, expect, test } from "bun:test";
import { ownLetters } from "../src/lib/font-letters";
import {
  drawablePictures,
  heicPixels,
  psdPixels,
  rawJpeg,
  tiffOrientation,
  tiffPages,
  turned,
} from "../src/lib/picture-file";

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
  const pages = await tiffPages(await fixture("four-colors.tiff"));
  expect(pages).toHaveLength(1);
  expect(quarters(pages[0]?.() as Picture)).toEqual(COLORS);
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
  const [page] = await tiffPages(huge);
  expect(page).toThrow("Not a picture we draw");
});

/** A TIFF of 2 × 1 pixels a page, each page its own tags over an ordinary RGB one's; `loop`: the last leads back. */
function tiff(pages: Record<number, number>[], loop = false) {
  const TAGS = 9;
  const size = 2 + TAGS * 12 + 4 + 6;
  const bytes = new Uint8Array(8 + pages.length * size);
  const view = new DataView(bytes.buffer);
  bytes.set([0x49, 0x49, 42, 0, 8, 0, 0, 0]);
  for (const [i, own] of pages.entries()) {
    const at = 8 + i * size;
    const pixels = at + size - 6;
    const plain = { 256: 2, 257: 1, 258: 8, 259: 1, 262: 2, 273: pixels, 277: 3, 279: 6, 284: 1 };
    view.setUint16(at, TAGS, true);
    for (const [n, [tag, value]] of Object.entries({ ...plain, ...own }).entries()) {
      view.setUint16(at + 2 + n * 12, Number(tag), true);
      view.setUint16(at + 4 + n * 12, 4, true);
      view.setUint32(at + 6 + n * 12, 1, true);
      view.setUint32(at + 10 + n * 12, value, true);
    }
    view.setUint32(pixels - 4, i + 1 < pages.length ? at + size : loop ? 8 : 0, true);
    bytes.set([10 + i, 20, 30, 40, 50, 60], pixels);
  }
  return bytes;
}

test("a TIFF UTIF would leave black, empty or in the wrong colors is refused, and one with no end", async () => {
  const first = async (tags: Record<number, number>) => (await tiffPages(tiff([tags])))[0] as () => Picture;
  expect(colorAt((await first({}))(), 1, 0)).toEqual([40, 50, 60]);
  // JPEG 2000, Zstd, WebP, LERC and JBIG; a Lab picture; one stored a plane at a time; one whose pixels aren't there.
  for (const packing of [34712, 50000, 50001, 34887, 34661])
    expect(await first({ 259: packing })).toThrow("don't draw");
  for (const colors of [8, 9, 10]) expect(await first({ 262: colors })).toThrow("don't draw");
  expect(await first({ 284: 2 })).toThrow("don't draw");
  expect(await first({ 273: 1_000_000 })).toThrow("don't draw");
  await expect(tiffPages(tiff([{}, {}], true))).rejects.toThrow("no end");
});

const real = { Image: globalThis.Image, ImageData: globalThis.ImageData, document: globalThis.document };
afterEach(() => {
  Object.assign(globalThis, real);
});
/** A browser that draws a TIFF's first page itself, as Safari does (`draws`), with a canvas that counts its pictures. */
function browser(draws: boolean, onPage: (page: number) => void = () => {}) {
  let made = 0;
  class Picture {
    naturalWidth = 2;
    naturalHeight = 1;
    decode = async () => {
      if (!draws) throw new Error("no");
    };
  }
  const canvas = () => ({
    getContext: () => ({ putImageData() {} }),
    toBlob: (done: (b: Blob) => void) => {
      onPage(++made);
      done(new Blob(["page"]));
    },
  });
  Object.assign(globalThis, { Image: Picture, ImageData: class {}, document: { createElement: canvas } });
}

test("every page of a scan shows, even where the browser would draw the first alone", async () => {
  browser(true);
  const three = new Blob([tiff([{}, {}, {}])]);
  expect(await drawablePictures(three, "scan.tif")).toMatchObject({ pictures: [{}, {}, {}], left: 0 });
  // One page goes to the browser first, which knows more kinds of them.
  const one = new Blob([tiff([{ 259: 50000 }])]);
  expect((await drawablePictures(one, "scan.tif")).pictures[0]?.blob).toBe(one);
});

test("a scan keeps the pages already drawn when one can't be, and stops once nobody looks", async () => {
  browser(false);
  const pages = await drawablePictures(new Blob([tiff([{}, {}, { 259: 50000 }, {}])]), "scan.tif");
  expect([pages.pictures.length, pages.left]).toEqual([2, 2]);
  await expect(drawablePictures(new Blob([tiff([{ 259: 50000 }, {}])]), "scan.tif")).rejects.toThrow("don't draw");
  const closed = new AbortController();
  browser(false, (page) => page === 2 && closed.abort());
  const { pictures } = await drawablePictures(new Blob([tiff([{}, {}, {}, {}])]), "scan.tif", closed.signal);
  expect(pictures).toHaveLength(2);
});

test("a font's own characters are told from the ones the browser fills in", () => {
  const has = "AB1";
  let font = "";
  const pen = {
    set font(value: string) {
      font = value;
    },
    measureText: (letter: string) => ({ width: has.includes(letter) ? 50 : font.endsWith("serif") ? 72 : 60 }),
  };
  Object.assign(globalThis, { document: { createElement: () => ({ getContext: () => pen }) } });
  expect(ownLetters("x", "ABC 123")).toBe("AB 1");
  expect(ownLetters("x", "abc")).toBe("");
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
  // Its rows aren't all there, plain or packed: a black picture otherwise.
  expect(() => psdPixels(psd(3, 3, [0, 0, 10, 20, 30, 40, 50]))).toThrow("cut short");
  expect(() => psdPixels(psd(3, 3, [0, 1]))).toThrow("cut short");
  expect(() => psdPixels(psd(3, 3, [0, 1, 0, 0, 0, 0, 0, 0]))).toThrow("cut short");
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

test("a raw file made to be walked again from every byte is given up on at once", () => {
  const crafted = new Uint8Array(16_000_000);
  for (let i = 0; i < crafted.length; i += 2) crafted.set([0xff, 0xd8], i);
  const start = performance.now();
  expect(rawJpeg(crafted)).toBeNull();
  // Seconds without the limit, and four times more for each doubling.
  expect(performance.now() - start).toBeLessThan(1_500);
});
