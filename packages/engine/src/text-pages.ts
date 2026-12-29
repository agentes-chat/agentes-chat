import { cutText } from "./format";
import type { ToolContext } from "./tools/types";

/** The most characters of a long text one call shows: with its header it stays under the gateway's `MAX_RESULT_CHARS`. */
const PAGE_CHARS = 40_000;
/**
 * A page for a computer brain, in bytes of UTF-8: Codex keeps 10,000 tokens of a tool's result, counted as 4 bytes
 * each, and drops the middle of a longer one. A page aims at the first (`pageChars`) and, where its text is denser than
 * the rest, may go up to the second: both leave room for what goes around it.
 */
const BRIDGE_PAGE_BYTES = 30_000;
const BRIDGE_PAGE_MAX_BYTES = 35_000;

/** The `offset` of a tool that shows a long text in parts. */
export const OFFSET_INPUT = { type: "integer", minimum: 0, maximum: 2_147_483_647 };

/** The start of a text that fits in `max` bytes of UTF-8, never with half a character at its end. */
const cutBytes = (text: string, max: number) =>
  new TextDecoder("utf-8", { ignoreBOM: true }).decode(new TextEncoder().encode(text).subarray(0, max), {
    stream: true,
  });

/**
 * How many characters of `text` one call shows. For a computer brain, what weighs `BRIDGE_PAGE_BYTES` in this text, in
 * whole thousands: with every part as long, a model that asks for several at once, counting the offsets ahead by
 * itself, skips nothing.
 */
function pageChars(text: string, ctx: Pick<ToolContext, "bridge">): number {
  const bytes = ctx.bridge ? Buffer.byteLength(text) : 0;
  if (bytes <= BRIDGE_PAGE_BYTES) return PAGE_CHARS;
  const fits = Math.floor((text.length * BRIDGE_PAGE_BYTES) / bytes / 1000) * 1000;
  return Math.min(fits, PAGE_CHARS);
}

/** One part of a long text, and our own words around it: outside the block that marks an untrusted text. */
export interface TextPage {
  part: string;
  /** Said before the part, with its line break; empty where the part ends the text. */
  before: string;
  after: string;
}

/**
 * A text from `input.offset` on, as much as one call shows. More left says the offset that goes on, before the part
 * too: said only after a long one, a model takes the part it has for the whole.
 */
export function textPage(text: string, input: Record<string, unknown>, ctx: Pick<ToolContext, "bridge">): TextPage {
  const offset = typeof input.offset === "number" ? input.offset : 0;
  if (offset > 0 && offset >= text.length) {
    return {
      part: "",
      before: `[The text has ${text.length} characters: offset ${offset} is past its end.]\n`,
      after: "",
    };
  }
  const size = pageChars(text, ctx);
  const page = cutText(text.slice(offset, offset + size + 1), size);
  const part = ctx.bridge ? cutBytes(page, BRIDGE_PAGE_MAX_BYTES) : page;
  const next = offset + part.length;
  const left = text.length - next;
  if (left <= 0) return { part, before: "", after: "" };
  return {
    part,
    before: `[Not the whole text: characters ${offset} to ${next} of ${text.length}. Read the rest (offset ${next}) before you act on it, sum it up or answer for all of it.]\n`,
    after: `\n[${left} more characters: call this again with offset ${next}]`,
  };
}
