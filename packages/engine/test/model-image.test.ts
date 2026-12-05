import { describe, expect, test } from "bun:test";
import sharp from "sharp";
import { MODEL_IMAGE_BYTES } from "../src/avatars";
import { MODEL_IMAGE_SIDE, reducePictureForModel, sizeOf } from "../src/model-image";
import { bigPng, PNG } from "./file-fixtures";

describe("reducePictureForModel", () => {
  test("a picture past the limit becomes a JPEG under it, its longest side at most MODEL_IMAGE_SIDE", async () => {
    const big = await bigPng();
    expect(big.byteLength).toBeGreaterThan(MODEL_IMAGE_BYTES);
    const copy = await reducePictureForModel(big);
    expect(copy).not.toBeNull();
    if (!copy) return;
    expect(copy.original).toEqual({ width: 2400, height: 1600 });
    expect({ width: copy.width, height: copy.height }).toEqual({ width: MODEL_IMAGE_SIDE, height: 1045 });
    expect(copy.bytes.byteLength).toBeLessThanOrEqual(MODEL_IMAGE_BYTES);
    const meta = await sharp(copy.bytes).metadata();
    expect(meta.format).toBe("jpeg");
    expect({ width: meta.width, height: meta.height }).toEqual({ width: copy.width, height: copy.height });
  });

  test("a photo is turned upright by its EXIF orientation, which the copy doesn't keep", async () => {
    const sideways = await sharp({ create: { width: 400, height: 200, channels: 3, background: "#336699" } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const copy = await reducePictureForModel(new Uint8Array(sideways));
    expect(copy?.original).toEqual({ width: 200, height: 400 });
    expect(copy && sizeOf(copy)).toBe("200×400");
    const meta = await sharp(copy?.bytes).metadata();
    expect(meta.orientation).toBeUndefined();
    expect(meta.exif).toBeUndefined();
  });

  test("transparency goes on white, and a small picture is never enlarged", async () => {
    const clear = await sharp({
      create: { width: 10, height: 10, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    const copy = await reducePictureForModel(new Uint8Array(clear));
    expect(copy && sizeOf(copy)).toBe("10×10");
    const { data } = await sharp(copy?.bytes).raw().toBuffer({ resolveWithObject: true });
    expect(data[0]).toBeGreaterThan(250);
  });

  test("bytes that only look like a picture give null, so the caller says why it isn't shown", async () => {
    const fake = new Uint8Array(4_000_000);
    fake.set(PNG);
    expect(await reducePictureForModel(fake)).toBeNull();
  });
});
