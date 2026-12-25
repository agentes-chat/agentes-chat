/**
 * Music as an agent writes it for an instrument that a page draws (ADR 0335 §7): bars parted by `|`, with their notes in
 * a row. Read the same on both sides of the link. The page plays it by itself, for no model answers as fast as a beat.
 */

/** Keys pressed together, C4 as 60: at which beat of their bar, and for how many. */
export interface Press {
  keys: number[];
  at: number;
  long: number;
}
/** What a line plays. `from`: the bar it begins at. Without it, it goes on where its agent's last one ended. */
export interface Bars {
  from?: number;
  bars: Press[][];
}
/** Beats a minute, and how many a bar has. */
export interface Tempo {
  tempo: number;
  beats?: number;
}

const HOW = "Write it as play 1: C4 E4 G4:2 | C4+E4+G4:3 -";
const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
/** The octave of a note that names none: the one in the middle of a piano. */
const MIDDLE = 4;
const BEATS = 4;

export const isTempo = (value: unknown): value is number => typeof value === "number" && value >= 20 && value <= 400;
export const isBeats = (value: unknown): value is number =>
  Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 16;

/** `C4` as 60, `F#4` or `Gb4` as 66. */
export function noteOf(name: string): number | undefined {
  const [, letter, accidental, octave] = /^([a-g])([#♯b♭]?)(\d?)$/i.exec(name) ?? [];
  if (!letter) return;
  const step = NAMES.indexOf(letter.toUpperCase()) + (accidental ? (/[#♯]/.test(accidental) ? 1 : -1) : 0);
  const key = step + 12 * (Number(octave || MIDDLE) + 1);
  return key >= 0 && key < 128 ? key : undefined;
}
export const noteName = (key: number) => `${NAMES[key % 12]}${Math.floor(key / 12) - 1}`;

/** A page's instrument, in what an agent reads of that page. */
export const keyboardLine = (keys: number[]) =>
  `Instrument: a keyboard of ${keys.length} keys, ${noteName(Math.min(...keys))} to ${noteName(Math.max(...keys))}.`;
/** Its lowest and highest keys, read there. None: the page is no instrument. */
export function keyboardIn(page: string): { low: number; high: number } | undefined {
  const [, from = "", to = ""] = /^Instrument: a keyboard of \d+ keys, (\S+) to (\S+)\./m.exec(page) ?? [];
  const [low, high] = [noteOf(from), noteOf(to)];
  return low === undefined || high === undefined ? undefined : { low, high };
}

/** The bar a line begins at, as in `5:`, `bar 5:` or `5-8:`. */
const FROM = /^\s*(?:bars?\s*)?(\d{1,4})(?:\s*[-–]\s*\d{1,4})?\s*:\s*/i;
const REST = /^(?:[-–—_~.]+|r|z|rest)$/i;
const WORD = /^(.+?)(?::(\d+(?:\.\d+)?|\.\d+)(?:\/([1-9]\d?))?)?$/;
/** Notes in brackets are pressed together, as many a notation writes them. */
const CHORD = /[[(<{]([^\])>}|]*)[\])>}]/g;
const together = (text: string) => text.replace(CHORD, (_, notes: string) => notes.trim().replace(/[\s,+]+/g, "+"));
const wordsOf = (bar: string) => bar.split(/[\s,]+/).filter(Boolean);
/** What a word of a bar plays, for how many beats. None: it is no music. */
function played(word: string): { keys: number[]; long: number } | undefined {
  const [, notes = "", long = "1", of = "1"] = WORD.exec(word) ?? [];
  const keys = REST.test(notes) ? [] : notes.split("+").map(noteOf);
  if (keys.some((key) => key === undefined) || !Number(long)) return;
  return { keys: [...new Set(keys as number[])], long: Number(long) / Number(of) };
}

/** Whether words after `play` are music. A button can be called “Play video” or “Play 1”. */
export function isMusic(text: string): boolean {
  const words = wordsOf(together(text.replace(FROM, "")).replaceAll("|", " "));
  // A part has bars of silence too.
  if (FROM.test(text) && words.length && words.every((word) => played(word)?.keys.length === 0)) return true;
  if (!words.some((word) => /\d/.test(word.split(":")[0] ?? "") && played(word)?.keys.length)) return false;
  return FROM.test(text) || text.includes("|") || words.every(played);
}

/**
 * The bars of a line, or what is wrong with it. A bar with fewer beats than it has room for ends in silence, and one
 * with more is squeezed into its own: a slip in one never moves those after it.
 */
export function readBars(text: string, beats = BEATS): Bars | string {
  const from = FROM.exec(text)?.[1];
  // `||` is one line drawn twice.
  const parts = together(text.replace(FROM, ""))
    .replace(/\|{2,}/g, "|")
    .split("|");
  if (!parts[0]?.trim()) parts.shift();
  if (parts.length && !parts.at(-1)?.trim()) parts.pop();
  const bars: Press[][] = [];
  for (const part of parts) {
    const row: Press[] = [];
    let at = 0;
    for (const word of wordsOf(part)) {
      const said = played(word);
      if (!said) return `“${word}” isn't a note. ${HOW}`;
      if (said.keys.length) row.push({ ...said, at });
      at += said.long;
    }
    const fits = Math.min(1, beats / at);
    bars.push(row.map(({ keys, at, long }) => ({ keys, at: at * fits, long: long * fits })));
  }
  if (!bars.length) return HOW;
  return { ...(from === undefined ? {} : { from: Number(from) }), bars };
}

/** `120`, or `90 3/4` for bars of three beats. None: it is no tempo. */
export function readTempo(text: string): Tempo | undefined {
  const [, said, over] = /^=?\s*(\d{2,3}(?:\.\d+)?)\s*(?:bpm)?(?:[\s,]+(\d{1,2})\/\d{1,2})?$/i.exec(text.trim()) ?? [];
  const [tempo, beats] = [Number(said), over === undefined ? undefined : Number(over)];
  if (!isTempo(tempo) || (beats !== undefined && !isBeats(beats))) return;
  return { tempo, ...(beats === undefined ? {} : { beats }) };
}
