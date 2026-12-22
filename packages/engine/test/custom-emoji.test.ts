import { describe, expect, test } from "bun:test";
import {
  customEmojiNameOf,
  isCustomEmojiName,
  normalizeCustomEmojiName,
  splitShortcodes,
} from "@agenteschat/ui/custom-emoji";
import { CUSTOM_EMOJI_LIMITS, isAnimatedImage, parseEmojiAliases, readEmojiImage, sniffEmojiImage } from "../src";

const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
);
/** A JPEG's start, a frame header of 1×1 and its end: enough for its type and size. */
const JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x01, 0x00, 0x01, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03,
  0x11, 0x01, 0xff, 0xd9,
]);
/** A 1×1 GIF of `frames` frames (each with its control extension). */
function gif(frames: number) {
  const frame = [
    0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00, 0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02,
    0x02, 0x44, 0x01, 0x00,
  ];
  const head = [...Buffer.from("GIF89a"), 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00, 0, 0, 0, 255, 255, 255];
  return new Uint8Array([...head, ...Array.from({ length: frames }, () => frame).flat(), 0x3b]);
}

describe("names", () => {
  test("lower case letters, digits, _, + and -, 1 to 64", () => {
    for (const ok of ["parrot", "party_parrot", "+1", "thumbs-up", "a", "x".repeat(64)]) {
      expect({ ok, valid: isCustomEmojiName(ok) }).toEqual({ ok, valid: true });
    }
    for (const bad of ["", "Parrot", "party parrot", "x".repeat(65), "ação", ":parrot:", "a.b", "a/b"]) {
      expect({ bad, valid: isCustomEmojiName(bad) }).toEqual({ bad, valid: false });
    }
  });

  test("a file's or a typed name becomes one, or nothing", () => {
    expect(normalizeCustomEmojiName("Party Parrot.gif")).toBe("party-parrot");
    expect(normalizeCustomEmojiName(":Thumbs_Up:")).toBe("thumbs_up");
    expect(normalizeCustomEmojiName("ok.JPEG")).toBe("ok");
    expect(normalizeCustomEmojiName("café.png")).toBeNull();
    expect(normalizeCustomEmojiName(".png")).toBeNull();
  });

  test("a reaction's name: only `:name:`, never a unicode emoji or the thumbs", () => {
    expect(customEmojiNameOf(":parrot:")).toBe("parrot");
    expect(customEmojiNameOf("🎉")).toBeNull();
    expect(customEmojiNameOf("+1")).toBeNull();
    expect(customEmojiNameOf(":Parrot:")).toBeNull();
  });
});

describe("shortcodes in words", () => {
  const known = (name: string) => name === "parrot" || name === "ok";

  test("a known name becomes an emoji; an unknown one stays as typed", () => {
    expect(splitShortcodes("nice :parrot: and :nope:!", known)).toEqual([
      { text: "nice " },
      { text: ":parrot:", name: "parrot" },
      { text: " and :nope:!" },
    ]);
    expect(splitShortcodes(":ok::parrot:", known)).toEqual([{ text: ":ok::parrot:" }]);
    expect(splitShortcodes(":ok: :parrot:", known)).toEqual([
      { text: ":ok:", name: "ok" },
      { text: " " },
      { text: ":parrot:", name: "parrot" },
    ]);
  });

  test("never inside a word or a time", () => {
    expect(splitShortcodes("at 10:ok:30 and a:parrot:b", known)).toEqual([{ text: "at 10:ok:30 and a:parrot:b" }]);
  });
});

describe("pictures by their bytes", () => {
  test("the type comes from the bytes, never the name", () => {
    expect(sniffEmojiImage(PNG)).toBe("image/png");
    expect(sniffEmojiImage(JPEG)).toBe("image/jpeg");
    expect(sniffEmojiImage(gif(1))).toBe("image/gif");
    expect(sniffEmojiImage(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
    expect(sniffEmojiImage(new TextEncoder().encode("GIF90a"))).toBeNull();
  });

  test("an animated GIF keeps its frames; a still one is still", () => {
    expect(isAnimatedImage(gif(2), "image/gif")).toBe(true);
    expect(isAnimatedImage(gif(1), "image/gif")).toBe(false);
    const read = readEmojiImage(gif(3));
    expect(read).toMatchObject({ type: "image/gif", animated: true, width: 1, height: 1 });
    expect(read.body).toEqual(gif(3));
    expect(read.file).toMatch(/^[0-9a-f]{16}\.gif$/);
  });

  test("too large, too big, empty or not a picture: refused with its code", () => {
    const codeOf = (bytes: Uint8Array) => {
      try {
        readEmojiImage(bytes);
        return null;
      } catch (error) {
        return (error as { code?: string }).code;
      }
    };
    expect(codeOf(new Uint8Array())).toBe("custom_emoji.empty");
    const huge = new Uint8Array(CUSTOM_EMOJI_LIMITS.maxBytes + 1);
    huge.set(PNG);
    expect(codeOf(huge)).toBe("custom_emoji.too_large");
    const wide = PNG.slice();
    new DataView(wide.buffer).setUint32(16, 2000);
    expect(codeOf(wide)).toBe("custom_emoji.too_big");
    expect(codeOf(new TextEncoder().encode("hello"))).toBe("custom_emoji.type");
    expect(codeOf(PNG)).toBeNull();
    expect(codeOf(JPEG)).toBeNull();
  });
});

test("aliases: one `alias → target` a line, with the other usual separators and comments", () => {
  expect(
    parseEmojiAliases("# Slack\nyay → party-parrot\nok-hand -> ok\r\nthumbsup=+1\nshipit, ship\nlgtm ok\n\nbroken"),
  ).toEqual([
    { line: 2, alias: "yay", target: "party-parrot" },
    { line: 3, alias: "ok-hand", target: "ok" },
    { line: 4, alias: "thumbsup", target: "+1" },
    { line: 5, alias: "shipit", target: "ship" },
    { line: 6, alias: "lgtm", target: "ok" },
    { line: 8, alias: "broken", target: "" },
  ]);
});
