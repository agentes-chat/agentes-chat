import { LOCAL } from "@agenteschat/live";
import { type RefObject, useEffect, useRef, useState } from "react";
import type { TextInputInstance, TextInputProps } from "react-native";
import type * as Y from "yjs";
import { os } from "@/ui/Text";
import { useLatest } from "../../shared/parts";
import { followField } from "./field";
import { type Caret, mapCaret, textDiffs, through, typedInto } from "./words";

/** After this long without a keystroke, what others wrote meanwhile shows in the field. */
const QUIET_MS = 1200;

const caretAt = (at: number): Caret => ({ start: at, end: at });

/**
 * A plain field on words that more than one person may write at once (a slide's box, its notes): what is typed goes into
 * the file as it is typed, among whatever the others wrote there since the field last showed it, so nobody's letters
 * are lost. What they write shows once the person pauses, around their own caret. Give what it answers to the field.
 */
export function useSharedWords({
  doc,
  input,
  read,
  write,
  onGone,
}: {
  doc: Y.Doc;
  /** The field. */
  input: RefObject<TextInputInstance | null>;
  /** The words as the file has them now, null once what held them is gone. */
  read: () => string | null;
  /** Puts them in the file. False: it takes none of it. */
  write: (words: string) => boolean;
  /** What held them is gone, someone took it out. */
  onGone?: (() => void) | undefined;
}): Pick<TextInputProps, "selection" | "onSelectionChange" | "onTouchEnd"> & {
  value: string;
  onChangeText: (words: string) => void;
} {
  const [shown, show] = useState<{ value: string; selection?: Caret | undefined }>(() => ({ value: read() ?? "" }));
  const [field] = useState(() => {
    const follows = followField(os === "android");
    follows.comes(shown.value);
    return follows;
  });
  /** What the person has chosen in the words shown, once the field told. */
  const caret = useRef<Caret | null>(null);
  const typedAt = useRef(Number.NEGATIVE_INFINITY);
  const pause = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const over = useRef(false);

  const now = () => field.newest()?.text ?? "";
  const gone = () => {
    if (over.current) return;
    over.current = true;
    onGone?.();
  };
  /** Where the person's caret is in words that aren't the ones shown. */
  const inWords = (words: string) => caret.current && through(caret.current, textDiffs(now(), words));
  /** The field shows the file's own words, the person's caret where it was among them. */
  const give = (words: string, to = inWords(words)) => {
    caret.current = to;
    field.takes(words, to ?? caretAt(words.length));
    if (!to || !input.current?.isFocused()) return show({ value: words });
    // In one go with the words: the system would leave it elsewhere.
    field.asks();
    show({ value: words, selection: to });
  };
  /** The field's caret goes where the person's belongs, wherever the system has it. */
  const putBack = () => {
    const back = field.asks();
    if (back) input.current?.setSelection(back.start, back.end);
  };
  // React Native puts back what it was last given to choose at every place the field tells: it is let go of at once.
  const { selection } = shown;
  useEffect(() => {
    if (selection) show(({ value }) => ({ value }));
  }, [selection]);

  const catchUp = useLatest(() => {
    const words = read();
    if (words === null) gone();
    else if (words !== now()) give(words);
  });
  const heard = useLatest((_update: Uint8Array, origin: unknown) => {
    if (origin === LOCAL) return;
    if (Date.now() - typedAt.current >= QUIET_MS || read() === null) catchUp();
  });
  useEffect(() => {
    doc.on("update", heard);
    return () => {
      doc.off("update", heard);
      clearTimeout(pause.current);
    };
  }, [doc, heard]);

  return {
    ...shown,
    onChangeText: useLatest((next: string) => {
      typedAt.current = Date.now();
      clearTimeout(pause.current);
      pause.current = setTimeout(catchUp, QUIET_MS);
      const words = read();
      if (words === null) return gone();
      const here = inWords(words);
      const into = typedInto(words, here, field.typed(next));
      if (!write(into.words)) return give(words, here);
      const at = caretAt(mapCaret(into.at, textDiffs(into.words, next)));
      caret.current = at;
      field.belongs(() => at);
      show({ value: next });
    }),
    onTouchEnd: useLatest(() => field.taps()),
    onSelectionChange: useLatest(({ nativeEvent }) => {
      const { selection: at, text }: { selection: Caret; text?: string } = nativeEvent;
      const { whose, said } = field.tells(at, text);
      if (whose === "system") return putBack();
      const inAny = (words: string) => (words === said ? at : through(at, textDiffs(said, words)));
      caret.current = inAny(now());
      if (whose === "app") return;
      field.belongs(inAny);
      // Told in words that others are on their way over: there it is somewhere else.
      if (said !== now()) putBack();
    }),
  };
}
