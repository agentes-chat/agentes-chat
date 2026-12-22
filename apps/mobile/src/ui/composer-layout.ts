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
