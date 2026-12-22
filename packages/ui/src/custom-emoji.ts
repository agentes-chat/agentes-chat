/**
 * A workspace's own emoji (ADR 0329): the rules every package shares, the server's checks and the apps' drawing. Pure:
 * no React, so the engine reads it too (`@agenteschat/ui/custom-emoji`).
 */

export const CUSTOM_EMOJI_NAME_MAX = 64;

/** A name: lower case letters, digits, `_`, `+` and `-`, 1 to 64 (as Slack's). */
export const CUSTOM_EMOJI_NAME = /^[a-z0-9_+-]{1,64}$/;

export const isCustomEmojiName = (name: string) => CUSTOM_EMOJI_NAME.test(name);

/** How one is written in words and stored as a reaction: `:name:`. */
export const customEmojiCode = (name: string) => `:${name}:`;

/** The name in a stored reaction or a picked code (`:parrot:` → `parrot`); null for a unicode emoji, `+1` or `-1`. */
export function customEmojiNameOf(code: string): string | null {
  const m = /^:([a-z0-9_+-]{1,64}):$/.exec(code);
  return m?.[1] ?? null;
}

/**
 * A name as people type it or a file carries it (`Party Parrot.gif`, `:Thumbs_Up:`): lower case, spaces as `-`, the
 * colons and an image extension dropped. Null when what is left can't be a name.
 */
export function normalizeCustomEmojiName(raw: string): string | null {
  const name = raw
    .trim()
    .replace(/\.(png|gif|jpe?g|webp)$/i, "")
    .replace(/^:+|:+$/g, "")
    .toLowerCase()
    .replace(/\s+/g, "-");
  return isCustomEmojiName(name) ? name : null;
}

/**
 * `:name:` in a message's words, never inside another word or a clock's time (`10:30:45`): before and after it no
 * letter, digit, `_` or `:`.
 */
const SHORTCODE = /(?<![\p{L}\p{N}_:]):([a-z0-9_+-]{1,64}):(?![\p{L}\p{N}_:])/gu;

/**
 * Words cut around their `:name:` codes, in order; a code whose name `known` doesn't take stays in the words as typed.
 * Code spans and code blocks never reach this: the renderers keep them apart before.
 */
export function splitShortcodes(text: string, known: (name: string) => boolean): { text: string; name?: string }[] {
  if (!text.includes(":")) return [{ text }];
  const out: { text: string; name?: string }[] = [];
  let last = 0;
  for (const m of text.matchAll(SHORTCODE)) {
    const name = m[1] ?? "";
    if (!known(name)) continue;
    const at = m.index ?? 0;
    if (at > last) out.push({ text: text.slice(last, at) });
    out.push({ text: m[0], name });
    last = at + m[0].length;
  }
  if (last === 0) return [{ text }];
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

/** One emoji as the apps read the workspace's list: an alias carries its target's picture. */
export interface CustomEmojiView {
  id: string;
  name: string;
  /** The picture's address (`/api/app/organizations/{orgId}/custom-emoji/{file}`), the target's for an alias. */
  url: string;
  animated: boolean;
  /** The name it is an alias of; null for a picture of its own. */
  aliasOf: string | null;
}

/** A workspace's emoji by name, aliases included, for the reactions and the words. */
export function customEmojiIndex(list: readonly CustomEmojiView[] | undefined): Map<string, CustomEmojiView> {
  return new Map((list ?? []).map((e) => [e.name, e]));
}
