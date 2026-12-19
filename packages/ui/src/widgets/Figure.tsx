import { Fragment } from "react";
import { figurePieces } from "./look";

/**
 * A large number's text with its separators apart (`.wk-sep`, `figurePieces`): in the dots voice the card draws a
 * round dot of its own in their place (ADR 0320 §1), the mark kept for copying and for screen readers.
 */
export function Figure({ text }: { text: string }) {
  return (
    <>
      {figurePieces(text).map((piece, i) =>
        piece.sep ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the figure's pieces, in order
          <span key={i} className="wk-sep">
            <span>{piece.text}</span>
          </span>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: the figure's pieces, in order
          <Fragment key={i}>{piece.text}</Fragment>
        ),
      )}
    </>
  );
}
