import { extensionOf, isRawPicture } from "@agenteschat/client/lib/files";

/**
 * Pictures most browsers can't draw (`isConvertedPicture`), as ones they can. The browser goes first (but for a TIFF of
 * many pages): Safari and the Mac app draw most of them. Then an iPhone's HEIC through libheif and a TIFF through UTIF, each loaded only when such
 * a file is opened; a Photoshop file from the flat picture it keeps; a camera's raw file from the JPEG the camera put
 * in it.
 */

interface Pixels {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

/** What is used of libheif's own decoder, which its types leave out. */
interface Heif {
  HeifDecoder: new () => { decode(bytes: Uint8Array): HeifPicture[] };
}
interface HeifPicture {
  is_primary(): boolean;
  get_width(): number;
  get_height(): number;
  display(target: { data: Uint8ClampedArray; width: number; height: number }, done: (shown: unknown) => void): void;
  free(): void;
}

/** A picture an `<img>` draws, with its sides, so its place is kept before it does. */
export interface DrawablePicture {
  blob: Blob;
  width: number;
  height: number;
}

/** More than this isn't decoded: its pixels alone would take gigabytes. Over one picture, and over a TIFF's pages. */
const PICTURE_PIXELS = 100_000_000;
const PAGES_PIXELS = 500_000_000;

const ascii = (bytes: Uint8Array, at: number, length: number) =>
  String.fromCharCode(...bytes.subarray(at, at + length));
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/**
 * The pictures to show for a file: one, or a TIFF's pages in order, up to the first that can't be drawn or is past what
 * is decoded (`left`: how many aren't there). Rejects when there is none. `closed`: nobody is looking anymore.
 */
export async function drawablePictures(
  file: Blob,
  name: string,
  closed?: AbortSignal,
): Promise<{ pictures: DrawablePicture[]; left: number }> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const tiff = !isRawPicture(name) && /^(?:II\*\0|MM\0\*)/.test(ascii(bytes, 0, 4));
  const pages = tiff ? await tiffPages(bytes).catch(() => []) : [];
  if (pages.length > 1) return drawnPages(pages, closed);
  return { pictures: [await onePicture(file, bytes, name, pages[0])], left: 0 };
}

async function onePicture(file: Blob, bytes: Uint8Array, name: string, page?: () => Pixels): Promise<DrawablePicture> {
  const own = await drawnHere(file);
  if (own) return own;
  // By its bytes over its name: a renamed file is what it holds.
  if (ascii(bytes, 0, 4) === "8BPS") return drawn(psdPixels(bytes), "image/png");
  if (isRawPicture(name)) return rawPicture(bytes);
  if (ascii(bytes, 4, 4) === "ftyp") return drawn(await heicPixels(bytes), "image/jpeg");
  if (page) return drawn(page(), "image/png");
  throw new Error(`No picture in this .${extensionOf(name)} file`);
}

/** A TIFF of many pages, never left to the browser: an `<img>` draws the first one and says nothing of the others. */
async function drawnPages(pages: (() => Pixels)[], closed?: AbortSignal) {
  const pictures: DrawablePicture[] = [];
  for (const page of pages) {
    if (closed?.aborted) break;
    try {
      pictures.push(await drawn(page(), "image/png"));
    } catch (error) {
      if (pictures.length === 0) throw error;
      break;
    }
  }
  return { pictures, left: pages.length - pictures.length };
}

/** The picture as it is, where this browser draws it itself. */
async function drawnHere(blob: Blob): Promise<DrawablePicture | null> {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img.naturalWidth > 0 ? { blob, width: img.naturalWidth, height: img.naturalHeight } : null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A canvas's picture as a blob; its memory given back at once, which Safari otherwise holds on to. */
async function canvasPicture(canvas: HTMLCanvasElement, type: string): Promise<DrawablePicture> {
  const { width, height } = canvas;
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, type, 0.92));
  canvas.width = 0;
  if (!blob) throw new Error("The picture is too large to draw");
  return { blob, width, height };
}

function drawn({ width, height, rgba }: Pixels, type: string): Promise<DrawablePicture> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")?.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
  return canvasPicture(canvas, type);
}

const checked = (width: number, height: number) => {
  if (!(width > 0 && height > 0 && width * height <= PICTURE_PIXELS)) throw new Error("Not a picture we draw");
};

// ponytail: decoded on the page's own thread, about a second for a phone's photo; a worker if that ever shows.
/** A HEIC's main picture, turned as it was taken. */
export async function heicPixels(bytes: Uint8Array, wasm?: ArrayBuffer): Promise<Pixels> {
  const [{ default: load }, wasmBinary] = await Promise.all([
    import("libheif-js/libheif-wasm/libheif.js"),
    wasm ??
      import("libheif-js/libheif-wasm/libheif.wasm?url").then(async (m) => (await fetch(m.default)).arrayBuffer()),
  ]);
  const heif = load({ wasmBinary }) as unknown as Heif;
  const images = new heif.HeifDecoder().decode(bytes);
  try {
    const image = images.find((i) => i.is_primary()) ?? images[0];
    if (!image) throw new Error("No picture in this file");
    const [width, height] = [image.get_width(), image.get_height()];
    checked(width, height);
    const target = { data: new Uint8ClampedArray(width * height * 4), width, height };
    await new Promise<void>((done, fail) =>
      image.display(target, (shown) => (shown ? done() : fail(new Error("The picture couldn't be decoded")))),
    );
    return { width, height, rgba: target.data };
  } finally {
    for (const image of images) image.free();
  }
}

/** The packings of a TIFF that UTIF undoes. For any other it says nothing and leaves the picture black. */
const TIFF_PACKINGS = new Set([1, 2, 3, 4, 5, 6, 7, 8, 32773, 32809, 32946, 34676]);

/** A TIFF's pages in order, each decoded when it is asked for; the small copies some keep of a page left out. */
export async function tiffPages(bytes: Uint8Array): Promise<(() => Pixels)[]> {
  checkDirectories(bytes);
  const { default: UTIF } = await import("utif2");
  const buffer = bytes.slice().buffer;
  let left = PAGES_PIXELS;
  return UTIF.decode(buffer).flatMap((page) => {
    const tags = (n: number) => (page[`t${n}`] as number[] | undefined) ?? [];
    const tag = (n: number) => Number(tags(n)[0] ?? 0);
    const [width, height] = [tag(256), tag(257)];
    if (!width || !height || tag(254) & 1) return [];
    return () => {
      checked(width, height);
      left -= width * height;
      if (left < 0) throw new Error("Too many pages to draw");
      const parts = [...tags(273), ...tags(324)];
      const whole = parts.length > 0 && parts.every((at) => at < bytes.length);
      const byPlane = tag(284) === 2 && tag(277) > 1;
      if (!whole || byPlane || !TIFF_PACKINGS.has(tag(259) || 1)) throw new Error("A TIFF we don't draw");
      UTIF.decodeImage(buffer, page);
      const rgba = UTIF.toRGBA8(page);
      // Kept by the page otherwise, for as long as the others take.
      page.data = new Uint8Array();
      // A kind of color or a depth UTIF doesn't know: every pixel is left unset, its opacity too.
      if (rgba.every((v) => v === 0)) throw new Error("A TIFF we don't draw");
      return turned({ width, height, rgba: new Uint8ClampedArray(rgba.buffer as ArrayBuffer) }, tag(274));
    };
  });
}

/** Refuses a TIFF whose list of pages comes back to one already seen: UTIF would follow it for ever. */
function checkDirectories(bytes: Uint8Array) {
  const view = viewOf(bytes);
  const little = bytes[0] === 0x49;
  const seen = new Set<number>();
  for (let at = view.getUint32(4, little); at > 0 && at + 2 <= bytes.length; ) {
    if (seen.has(at)) throw new Error("A TIFF whose pages have no end");
    seen.add(at);
    const next = at + 2 + view.getUint16(at, little) * 12;
    at = next + 4 <= bytes.length ? view.getUint32(next, little) : 0;
  }
}

/** Pixels turned upright from an orientation tag (3, 6 and 8: what scanners and cameras write). */
export function turned(picture: Pixels, orientation: number): Pixels {
  if (![3, 6, 8].includes(orientation)) return picture;
  const { width: w, height: h, rgba } = picture;
  const from = new Uint32Array(rgba.buffer, rgba.byteOffset, w * h);
  const to = new Uint32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const at =
        orientation === 3
          ? (h - 1 - y) * w + (w - 1 - x)
          : orientation === 6
            ? x * h + (h - 1 - y)
            : (w - 1 - x) * h + y;
      to[at] = from[y * w + x] as number;
    }
  const upright = orientation === 3 ? { width: w, height: h } : { width: h, height: w };
  return { ...upright, rgba: new Uint8ClampedArray(to.buffer) };
}

// ── Photoshop ────────────────────────────────────────────────────────────────

const PSD_MODE = { gray: 1, indexed: 2, rgb: 3, cmyk: 4 } as const;
/** The image resource that says whether the file keeps a flat picture at all. */
const PSD_VERSION_INFO = 1057;

/** The flat picture a Photoshop file (`.psd`, `.psb`) keeps beside its layers, at 8 or 16 bits a channel. */
export function psdPixels(bytes: Uint8Array): Pixels {
  const view = viewOf(bytes);
  const big = view.getUint16(4) === 2;
  const channels = view.getUint16(12);
  const height = view.getUint32(14);
  const width = view.getUint32(18);
  const depth = view.getUint16(22);
  const mode = view.getUint16(24);
  const colors = mode === PSD_MODE.rgb ? 3 : mode === PSD_MODE.cmyk ? 4 : 1;
  checked(width, height);
  const known = Object.values(PSD_MODE).some((m) => m === mode);
  if (!known || channels < colors || (depth !== 8 && depth !== 16)) throw new Error("A Photoshop file we don't draw");

  const palette = bytes.subarray(30, 30 + view.getUint32(26));
  let at = 30 + view.getUint32(26);
  const resources = at + 4 + view.getUint32(at);
  for (at += 4; at + 12 <= resources && ascii(bytes, at, 4) === "8BIM"; ) {
    const id = view.getUint16(at + 4);
    const data = at + 6 + (((bytes[at + 6] ?? 0) + 2) & ~1);
    if (id === PSD_VERSION_INFO && bytes[data + 8] === 0) throw new Error("Saved without its flat picture");
    at = data + 4 + ((view.getUint32(data) + 1) & ~1);
  }
  at = resources;
  at += big ? 8 + Number(view.getBigUint64(at)) : 4 + view.getUint32(at);

  const packed = view.getUint16(at);
  if (packed > 1) throw new Error("A Photoshop file we don't draw");
  at += 2;
  const step = depth / 8;
  const row = width * step;
  let lengths = at;
  at += channels * height * (packed ? (big ? 4 : 2) : row);
  // Before any memory is taken: a few bytes may say they are a huge picture.
  if (at > bytes.length) throw new Error("A Photoshop file cut short");
  if (!packed) at = lengths;
  const planes = Array.from({ length: colors }, () => new Uint8Array(width * height));
  const line = new Uint8Array(row);
  for (const plane of planes)
    for (let y = 0; y < height; y++) {
      let from: Uint8Array = line;
      if (packed) {
        const length = big ? view.getUint32(lengths) : view.getUint16(lengths);
        lengths += big ? 4 : 2;
        if (unpackBits(bytes.subarray(at, at + length), line) < row) throw new Error("A Photoshop file cut short");
        at += length;
      } else {
        from = bytes.subarray(at, at + row);
        at += row;
      }
      for (let x = 0; x < width; x++) plane[y * width + x] = from[x * step] ?? 0;
    }

  const rgba = new Uint8ClampedArray(width * height * 4);
  const [a, b, c, k] = planes as [Uint8Array, Uint8Array, Uint8Array, Uint8Array];
  for (let i = 0, o = 0; i < width * height; i++, o += 4) {
    const v = a[i] ?? 0;
    if (mode === PSD_MODE.indexed) {
      for (let n = 0; n < 3; n++) rgba[o + n] = palette[v + n * 256] ?? 0;
    } else if (mode === PSD_MODE.gray) {
      rgba.fill(v, o, o + 3);
    } else {
      // CMYK is kept as how much of each ink is missing.
      const ink = mode === PSD_MODE.cmyk ? (k[i] ?? 0) / 255 : 1;
      rgba[o] = v * ink;
      rgba[o + 1] = (b[i] ?? 0) * ink;
      rgba[o + 2] = (c[i] ?? 0) * ink;
    }
    rgba[o + 3] = 255;
  }
  return { width, height, rgba };
}

/** How many bytes came out, `to` at most. */
function unpackBits(from: Uint8Array, to: Uint8Array): number {
  let out = 0;
  for (let at = 0; at < from.length && out < to.length; ) {
    const n = from[at++] as number;
    if (n < 128) {
      const run = from.subarray(at, at + Math.min(n + 1, to.length - out));
      to.set(run, out);
      at += n + 1;
      out += n + 1;
    } else if (n > 128) {
      to.fill(from[at++] ?? 0, out, out + 257 - n);
      out += 257 - n;
    }
  }
  return out;
}

// ── Raw files ────────────────────────────────────────────────────────────────

/** Segments looked at in one raw file: far more than its pictures have, few enough that a crafted file can't hang the page. */
const RAW_SEGMENTS = 1_000_000;

/** The largest ordinary JPEG inside a camera's raw file, and whether it says itself which way is up. */
export function rawJpeg(bytes: Uint8Array): { jpeg: Uint8Array; oriented: boolean } | null {
  let best: { jpeg: Uint8Array; exif: number; area: number } | null = null;
  let segments = RAW_SEGMENTS;
  const view = viewOf(bytes);
  for (
    let start = bytes.indexOf(0xff);
    start >= 0 && start + 4 < bytes.length;
    start = bytes.indexOf(0xff, start + 1)
  ) {
    if (bytes[start + 1] !== 0xd8 || bytes[start + 2] !== 0xff) continue;
    let area = 0;
    let exif = 0;
    let at = start + 2;
    // Its segments, each skipped by its length (a thumbnail inside one is no picture of its own), up to the image.
    while (segments-- > 0 && at + 9 < bytes.length && bytes[at] === 0xff) {
      const marker = bytes[at + 1] as number;
      if (marker === 0xda) break;
      // Baseline and progressive alone: the sensor's own data may be a lossless JPEG (0xc3) no browser draws.
      if (marker >= 0xc0 && marker <= 0xc2) area = view.getUint16(at + 5) * view.getUint16(at + 7);
      if (marker === 0xe1 && ascii(bytes, at + 4, 4) === "Exif") exif = at + 10;
      at += 2 + view.getUint16(at + 2);
    }
    if (bytes[at] !== 0xff || bytes[at + 1] !== 0xda) continue;
    let end = bytes.indexOf(0xff, at + 2);
    while (end >= 0 && bytes[end + 1] !== 0xd9) end = bytes.indexOf(0xff, end + 1);
    // No picture ends after here, so none that starts later does either.
    if (end < 0) break;
    if (area > (best?.area ?? 0)) best = { jpeg: bytes.subarray(start, end + 2), exif, area };
    start = end;
  }
  return best && { jpeg: best.jpeg, oriented: best.exif > 0 && tiffOrientation(bytes.subarray(best.exif)) > 0 };
}

/** The orientation a TIFF's first directory gives (most raw files are one, and a JPEG's Exif too); 0 when it gives none. */
export function tiffOrientation(bytes: Uint8Array): number {
  const view = viewOf(bytes);
  const little = ascii(bytes, 0, 2) === "II";
  if (bytes.length < 8 || (!little && ascii(bytes, 0, 2) !== "MM")) return 0;
  const first = view.getUint32(4, little);
  if (first + 2 > bytes.length) return 0;
  const count = view.getUint16(first, little);
  for (let i = 0, at = first + 2; i < count && at + 12 <= bytes.length; i++, at += 12)
    if (view.getUint16(at, little) === 274) return view.getUint16(at + 8, little);
  return 0;
}

async function rawPicture(bytes: Uint8Array): Promise<DrawablePicture> {
  const found = rawJpeg(bytes);
  if (!found) throw new Error("This raw file carries no picture");
  const jpeg = new Blob([found.jpeg as Uint8Array<ArrayBuffer>], { type: "image/jpeg" });
  const degrees = { 3: 180, 6: 90, 8: 270 }[tiffOrientation(bytes)];
  if (!degrees || found.oriented) {
    const upright = await drawnHere(jpeg);
    if (upright) return upright;
    throw new Error("The picture in this raw file is damaged");
  }
  const picture = await createImageBitmap(jpeg);
  const canvas = document.createElement("canvas");
  const side = degrees !== 180;
  canvas.width = side ? picture.height : picture.width;
  canvas.height = side ? picture.width : picture.height;
  const at = canvas.getContext("2d");
  at?.translate(canvas.width / 2, canvas.height / 2);
  at?.rotate((degrees * Math.PI) / 180);
  at?.drawImage(picture, -picture.width / 2, -picture.height / 2);
  picture.close();
  return canvasPicture(canvas, "image/jpeg");
}
