import type { AppLocale } from "./locale";

/**
 * The mention of everyone in a conversation (Discord's `@everyone`), one word per language: each person types and
 * reads their own, and the message stores only that it mentions everyone (`meta.mentionsEveryone`). Any language's
 * word works for anyone. Changing one leaves old messages' word as plain text.
 */
export const EVERYONE_WORD: Record<AppLocale, string> = {
  en: "everyone",
  "pt-BR": "todos",
  es: "todos",
  fr: "tous",
  de: "alle",
  it: "tutti",
  nl: "iedereen",
  ja: "全員",
  ko: "모두",
  "zh-Hans": "所有人",
  id: "semua",
  tr: "herkes",
  pl: "wszyscy",
  ru: "все",
};

export const EVERYONE_WORDS: readonly string[] = [...new Set([...Object.values(EVERYONE_WORD), "all"])];

/** The word a reader of `locale` types and sees (English for a language without one). */
export const everyoneWord = (locale: string): string => EVERYONE_WORD[locale as AppLocale] ?? EVERYONE_WORD.en;

export const isEveryoneWord = (word: string): boolean => EVERYONE_WORDS.includes(word.toLowerCase());

/** The broadcast words the author typed in chat, excluding quotes, links, code and package scopes. */
const EVERYONE_MENTION = new RegExp(
  `^[ \\t]*>[^\\n]*|\x60\x60\x60[\\s\\S]*?(?:\x60\x60\x60|$)|\x60[^\x60\\n]+\x60|\\[[^\\]]*\\]\\([^)\\s]*\\)|https?://\\S+|(^|[^\\p{L}\\p{N}_@./])@(${EVERYONE_WORDS.join("|")})(?![\\p{L}\\p{N}_@/\\p{M}-]|\\.[\\p{L}\\p{N}])`,
  "gimu",
);

export function everyoneMentionWords(text: string): string[] {
  return [
    ...new Set([...text.matchAll(EVERYONE_MENTION)].flatMap((match) => (match[2] ? [match[2].toLowerCase()] : []))),
  ];
}

export const mentionsEveryone = (text: string): boolean => everyoneMentionWords(text).length > 0;
