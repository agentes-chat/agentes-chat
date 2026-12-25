import { apiKeysIn, type FoundKey } from "@agenteschat/providers/key-shapes";

export { type FoundKey, looksLikeApiKey, withoutApiKeys } from "@agenteschat/providers/key-shapes";

/** A password's or a key's name in the app's languages. Chinese, Japanese and Korean put no space before it. */
const NAME =
  "(?:(?<![\\p{L}\\p{N}])(?:passwords?|passwd|pwd|senhas?|secret(?:[_ -]?(?:access[_ -]?)?key)?|api[_ -]?key|token|" +
  "passw(?:ort|örter)|kennwort|contraseñas?|mots? de passe|wachtwoord|hasło|пароль|şifre|kata sandi)|" +
  "密码|密碼|パスワード|비밀번호)";
/** Chinese, Japanese and Korean letters, as ranges: the phone's engine may not know `\p{Script=Han}`. */
const CJK = "\\u3040-\\u30ff\\u3400-\\u9fff\\uac00-\\ud7af";
/** A Markdown table's cell or a line of its own is a value only with a digit in it: a heading or a word isn't one. */
const ALONE = "[\"'`*]*((?=[^\\s|]*\\d)[^\\s|]{6,})(?=[^\\S\\n]*(?:\\||\\n|$))";
/**
 * `password: blue-kite-42` as a person writes it in a document, with Markdown's or code's marks around the name or the
 * value. Looser than `setsCredential`, which keeps a whole imported file out: a wrong guess here costs one question.
 * Without quotes the value runs to the next space, or to a Chinese, Japanese or Korean letter, which no space comes
 * before: too much taken out does less harm than a password's end left in the text. At most one space before the
 * value: `withoutSecret` leaves two, so the word after isn't taken for the next one.
 */
const WRITTEN_CREDENTIAL = new RegExp(
  `${NAME}["'\`*_]*(?:[^\\S\\n]*[:=：]\\*{0,2}[^\\S\\n]?(?:bearer )?` +
    "(?:([\"'`]|\\*{1,2})((?:(?!\\1)[^\\n]|\\1(?=[\\p{L}\\p{N}])){6,200})\\1(?![\\p{L}\\p{N}])|" +
    `(?!["'\`])([^\\s，。；、）${CJK}]{6,}))|(?:[^\\S\\n]*\\||[:：]\\*{0,2}\\n)[^\\S\\n]*${ALONE})`,
  "giu",
);
/** A sentence's end, or a mark opened before the name, right after the value. */
const VALUE_END = /(?:\*\*|[.:,;"'`])+$/;
const VALUE_END_CLOSING = /(?:\*\*|[.:,;"'`)\]}])+$/;
/** What stands where the value would be: a placeholder, a variable, a call or a member of one, a link. */
const NOT_WRITTEN = new RegExp(
  [
    "^(?:PASSWORD|PASSWD|SENHA|SECRET|APIKEY|REQUIRED|REDACTED|[Bb]earer)$",
    "^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$",
    "^[^\\p{L}\\p{N}]+$",
    "^[<{[(]",
    "\\$[{(]",
    "^\\$(?:[A-Z_][A-Z0-9_]*|[A-Za-z_]+|env:.*)$",
    "^%\\w+%$",
    "^[A-Za-z_][\\w.]*(?:[([][^()[\\]]*[)\\]]*(?:\\.\\w+)*)+$",
    "^(?:os|process|env|self|this|config)\\.",
    "^https?://",
    "[Yy]our|YOUR|xxx|XXX|changeme|example|placeholder",
  ].join("|"),
  "u",
);

/** Every key of a known shape in `text`, then every password written by its name. */
function secretsIn(text: string): FoundKey[] {
  const written = [...text.matchAll(WRITTEN_CREDENTIAL)].flatMap(([, mark = "", marked, bare, alone]) => {
    const raw = bare ?? alone ?? "";
    const key = marked ?? raw.replace(/[([{]/.test(raw) ? VALUE_END : VALUE_END_CLOSING, "");
    // Words in bold or in backticks are a sentence or a command; in quotes, a passphrase.
    const words = /[`*]/.test(mark) && /\s/.test(key);
    return key.length < 6 || words || NOT_WRITTEN.test(key) ? [] : [{ key, ai: false, name: "" }];
  });
  return [...apiKeysIn(text), ...written];
}

/**
 * The first key or written password in `text`, or null. Passed over: those of `saved` (what everyone reads already) and
 * the `kept` ones. `told`: what a model wrote `text` from, whose passwords it may repeat with no name before them.
 */
export function findSecret(
  text: string,
  { saved = "", kept = [], told = "" }: { saved?: string; kept?: readonly string[]; told?: string } = {},
): FoundKey | null {
  const known = new Set([...secretsIn(saved).map((s) => s.key), ...kept]);
  return (
    [...secretsIn(text), ...secretsIn(told)].find((s) => !known.has(s.key) && withoutSecret(text, s) !== text) ?? null
  );
}

const JOINED = `(?![${CJK}])[\\p{L}\\p{N}_-]`;
/**
 * `text` with `found` taken out wherever it stands whole (never out of a longer word), and nothing else touched: a
 * document keeps its indentation. Right after its name a space stays, so the next word isn't read as the value.
 */
export const withoutSecret = (text: string, { key }: FoundKey) =>
  text.replace(
    new RegExp(`(?<!${JOINED})${key.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}(?!${JOINED})`, "gu"),
    (_, at: number) =>
      /[:=：]\**$/.test(text.slice(Math.max(0, at - 3), at)) && /[\s*]/.test(text.charAt(at + key.length)) ? " " : "",
  );
