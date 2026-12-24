import type { AppLocale } from "@agenteschat/i18n/locale";

/** Zero to nine as people read a code out in each of our languages; `|` where one has two words. */
const WORDS: Record<AppLocale, string> = {
  en: "zero|oh one two three four five six seven eight nine",
  "pt-BR": "zero um dois três quatro cinco seis|meia sete oito nove",
  es: "cero uno dos tres cuatro cinco seis siete ocho nueve",
  fr: "zéro un deux trois quatre cinq six sept huit neuf",
  de: "null eins zwei|zwo drei vier fünf sechs sieben acht neun",
  it: "zero uno due tre quattro cinque sei sette otto nove",
  nl: "nul een twee drie vier vijf zes zeven acht negen",
  pl: "zero jeden dwa trzy cztery pięć sześć siedem osiem dziewięć",
  ru: "ноль|нуль один два три четыре пять шесть семь восемь девять",
  tr: "sıfır bir iki üç dört beş altı yedi sekiz dokuz",
  id: "nol|kosong satu dua tiga empat lima enam tujuh delapan sembilan",
  ja: "ゼロ|れい いち に さん よん|し ご ろく なな|しち はち きゅう|く",
  ko: "영|공 일 이 삼 사 오 육 칠 팔 구",
  "zh-Hans": "零|〇 一|幺 二 三 四 五 六 七 八 九",
};

/** One form of a word: its case, its width and the Latin and Cyrillic accents aside. */
const plain = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC");

const DIGIT = new Map(
  Object.values(WORDS).flatMap((words) =>
    words.split(" ").flatMap((same, n) => same.split("|").map((word) => [plain(word), String(n)] as const)),
  ),
);

/**
 * The digits said in a line, in order, whether the hearing wrote them as figures or as words, and how many `others` the
 * line has. A digit's word counts only beside another digit or alone in its line: "um" and "one" are in every other
 * sentence. Chinese and Korean write a code's words with no space between them.
 */
export function spokenDigits(line: string): { digits: string; others: number } {
  const words =
    plain(line)
      .replace(/[〇零一二三四五六七八九幺]/g, " $& ")
      .replace(/(?<!\p{L})[영공일이삼사오육칠팔구]{2,}(?!\p{L})/gu, (code) => [...code].join(" "))
      .match(/\d|\p{L}+/gu) ?? [];
  const values = words.map((w) => (/\d/.test(w) ? w : DIGIT.get(w)));
  const said = values.filter(
    (v, i) =>
      v !== undefined && (words[i] === v || words.length === 1 || (values[i - 1] ?? values[i + 1]) !== undefined),
  );
  return { digits: said.join(""), others: words.length - said.length };
}
