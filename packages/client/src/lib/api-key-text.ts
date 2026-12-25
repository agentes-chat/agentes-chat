import { type FoundKey, looksLikeApiKey } from "@agenteschat/providers/key-shapes";

export { type FoundKey, looksLikeApiKey, withoutApiKeys } from "@agenteschat/providers/key-shapes";

/** A password's or a key's name in the app's languages. Chinese, Japanese and Korean put no space before it. */
const NAME =
  "(?:(?<![\\p{L}\\p{N}])(?:password|passwd|pwd|senha|secret(?:[_ -]?(?:access[_ -]?)?key)?|api[_ -]?key|token|" +
  "passwort|kennwort|contraseña|mot de passe|wachtwoord|hasło|пароль|şifre|kata sandi)|密码|密碼|パスワード|비밀번호)";
/**
 * `password: blue-kite-42` as a person writes it in a document, with Markdown's or code's marks around the name or the
 * value. Looser than `setsCredential`, which keeps a whole imported file out: a wrong guess here costs one question. At
 * most one space before the value: a value taken out leaves two, so the word after it isn't taken for the next one. A
 * Chinese, Japanese or Korean letter ends a value, since no space does (ranges, as the phone's engine may not know
 * `\p{Script=Han}`).
 */
const WRITTEN_CREDENTIAL = new RegExp(
  `${NAME}["'\`*_]*[^\\S\\n]*[:=：]\\**[^\\S\\n]?` +
    "(?:([\"'`]|\\*\\*)(\\S{6,200}?)\\1|([^\\s\"'`,;，。；、）\\u3040-\\u30ff\\u3400-\\u9fff\\uac00-\\ud7af]{6,}))",
  "giu",
);
/** A sentence's or bold's end written right after the value. */
const VALUE_END = /(?:\*\*|[.:]|(?<!\()\))+$/;
/** A placeholder, a variable's name, code or a link where the value would be. */
const NOT_WRITTEN =
  /^[A-Z]+$|^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$|^[^\p{L}\p{N}]+$|^[<{[($%]|\$[{(]|\($|\(.*\)|\[.*\]|^(?:os|process|env|self|this|config)\.|^https?:\/\/|[Yy]our|YOUR|xxx|XXX|changeme|example|placeholder/u;

function writtenCredential(text: string): FoundKey | null {
  for (const [, , quoted, bare = ""] of text.matchAll(WRITTEN_CREDENTIAL)) {
    const key = quoted ?? bare.replace(VALUE_END, "");
    if (key && !NOT_WRITTEN.test(key)) return { key, ai: false, name: "" };
  }
  return null;
}

/** The first key or written password in `text` that `saved` (what everyone reads already) doesn't hold, or null. */
export function findSecret(text: string, saved = ""): FoundKey | null {
  let rest = text;
  for (;;) {
    const found = looksLikeApiKey(rest) ?? writtenCredential(rest);
    if (!found || !saved.includes(found.key)) return found;
    rest = rest.replaceAll(found.key, "");
  }
}

/** `text` with `found` taken out wherever it is, and nothing else touched: a document keeps its indentation. */
export const withoutSecret = (text: string, found: FoundKey) => text.replaceAll(found.key, "");
