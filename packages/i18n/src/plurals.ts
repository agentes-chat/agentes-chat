import type { AppLocale } from "./locale";

export type LocaleStrings = { [key: string]: string | LocaleStrings };

/** Where CLDR's `many` only covers round millions ("1 000 000 de personnes"), the same words as `other`. */
const MANY_IS_OTHER = new Set<AppLocale>(["es", "fr", "it", "pt-BR"]);

/**
 * A language's plural forms its translators may leave out, filled in from `_other`: `_many` where it reads the same,
 * and pt-BR's `_zero` ("0 pessoas", where CLDR says `one`). ru and pl get nothing: their `_few` and `_many` differ.
 * Returns a copy; `strings` is left as it is.
 */
export function fillPluralGaps(code: AppLocale, strings: LocaleStrings): LocaleStrings {
  const many = MANY_IS_OTHER.has(code);
  const zero = code === "pt-BR";
  if (!many && !zero) return strings;
  // Copy-on-write: only clone objects along branches that actually have a plural gap so boot avoids allocating
  // thousands of duplicate dictionary objects while still leaving `strings` untouched.
  const walk = (node: LocaleStrings): LocaleStrings => {
    let out: LocaleStrings | null = null;
    for (const key in node) {
      if (!Object.hasOwn(node, key)) continue;
      const value = node[key];
      if (value === undefined) continue;
      if (typeof value !== "string") {
        const next = walk(value);
        if (next !== value) {
          out ??= { ...node };
          out[key] = next;
        }
        continue;
      }
      if (!key.endsWith("_other")) continue;
      const base = key.slice(0, -"_other".length);
      if (many && !(`${base}_many` in node)) {
        out ??= { ...node };
        out[`${base}_many`] = value;
      }
      if (zero && !(`${base}_zero` in node)) {
        out ??= { ...node };
        out[`${base}_zero`] = value;
      }
    }
    return out ?? node;
  };
  return walk(strings);
}
