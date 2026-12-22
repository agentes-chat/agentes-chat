/** Measure at the inline width even after the buttons move down, or a soft wrap can undo itself. */
export function composerLayout(
  text: string,
  wraps: boolean,
  plus: boolean,
  inset: number,
  button: number,
  gap: number,
) {
  const end = inset + button + gap;
  return {
    stacked: text.trim().length > 0 && (wraps || text.includes("\n")),
    left: plus ? end : 16,
    right: end,
  };
}

/** Hints that didn't fit their field on this phone, so a conversation opened again starts with the short one. */
const cutHints = new Set<string>();
export const hintIsCut = (hint: string) => cutHints.has(hint);
/** What the whole hint took of the field, laid out in its room: more than its one line is a hint cut. */
export function noteHint(hint: string, lines: number): boolean {
  if (lines > 1) cutHints.add(hint);
  return lines > 1;
}

/** The empty field's words: whole, or the short ones where the type is very large or the whole ones would be cut. */
export const hintWords = (hint: string, short: string | null, o: { large: boolean; cut: boolean }) =>
  short !== null && (o.large || o.cut) ? short : hint;

/**
 * A held take can use the faded rows over the field's words (`tray`: a quote, its files) for its hints. Leave the last
 * line to the mic and waveform.
 */
export function recordingHintInset(
  fieldHeight: number,
  { glass, holding, tray }: { glass: boolean; holding: boolean; tray: boolean },
) {
  return glass && holding && tray ? { bottom: fieldHeight } : null;
}
