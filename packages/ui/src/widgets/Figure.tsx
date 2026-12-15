import { Fragment } from "react";

/** A figure's separators: thousands and decimals, as a locale writes them. */
const SEPARATOR = /([.,'’   ])/;

/**
 * A large number's text with its separators apart (`.wk-sep`): in the dots voice Doto's own marks read as crosses at
 * its weight, so the card draws a round dot of its own in their place (ADR 0310 §1), the mark kept for copying and for
 * screen readers.
 */
export function Figure({ text }: { text: string }) {
  return (
    <>
      {text
        .split(SEPARATOR)
        .filter(Boolean)
        .map((piece, i) =>
          SEPARATOR.test(piece) ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: the figure's pieces, in order
            <span key={i} className="wk-sep">
              <span>{piece}</span>
            </span>
          ) : (
            // biome-ignore lint/suspicious/noArrayIndexKey: the figure's pieces, in order
            <Fragment key={i}>{piece}</Fragment>
          ),
        )}
    </>
  );
}
