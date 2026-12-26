import type { DocBlock } from "@agenteschat/live/document";
import { type RefObject, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, TextInput, type TextInputInstance } from "react-native";
import type * as Y from "yjs";
import { useTheme } from "@/ui";
import { os } from "@/ui/Text";
import { CONTENT_MAX_SCALE } from "@/ui/type-scale";
import { HandsKeysOn } from "../shared/KeepsKeys";
import { useKeysGone } from "../shared/useKeysGone";
import { type DrawnRun, Runs, type WordsStyle } from "./DocWords";
import { type Caret, wordsOf } from "./edits";
import { type Drawn, fieldBase, plainOf, runsOf, runsSlice, textDiff } from "./text";
import type { Writing } from "./writing";

/** How many of the words drawn in the field are kept, to know what a letter was typed over (`fieldBase`). */
const KEPT = 8;

/**
 * The block one is writing in (ADR 0200, ADR 0339): a field that stands where its words did and draws them with their
 * marks. It tells the writing (`createWriting`) what was typed and where the caret went, and shows what the document
 * holds, whoever wrote it: someone else's words come in around the person's own caret.
 */
export function BlockField({
  id,
  doc,
  block,
  writing,
  place,
  held,
  words,
  input,
}: {
  id: string;
  doc: Y.Doc;
  block: DocBlock;
  writing: Writing;
  /** Something is to be chosen in it, until the person moves it (`Taken`): what the writing holds. */
  place: Caret | undefined;
  /** The words a link's address is being typed for. */
  held: Caret | null;
  words: WordsStyle;
  input: RefObject<TextInputInstance | null>;
}) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const code = block.type === "code_block";
  // biome-ignore lint/correctness/useExhaustiveDependencies: the block is another object whenever something in it changed.
  const runs = useMemo(() => {
    const element = wordsOf(doc, id);
    return element ? runsOf(element) : [];
  }, [doc, id, block]);
  const plain = runs.map((run) => run.text).join("");

  /** What the field holds, the newest first: what was typed at once, what is drawn as it is drawn. */
  const drawn = useRef<Drawn[]>([{ text: plain, at: 0 }]);
  /** What was typed, until the caret after it is told: that comes right behind, as a place in those words. */
  const typed = useRef<{ words: string } | null>(null);
  const [round, setRound] = useState(0);
  const newest = useRef(round);
  newest.current = round;

  // An action of the person's says where the caret goes. Under a change that isn't theirs, it goes along with the words
  // it is in. Either way in the same commit as those words: iOS lets go of what is chosen when its marks change without
  // it.
  const change = textDiff(drawn.current[0]?.text ?? "", plain);
  const to = place || change ? writing.here() : null;
  useLayoutEffect(() => {
    if (!to || !change) return;
    const now = { text: plain, at: Date.now() };
    drawn.current = [now, ...drawn.current].slice(0, KEPT);
    // The system keeps a caret by its distance from the end of the words it is given (iOS) or by its share of them
    // (Android), and React Native doesn't correct it: to its mind nothing asked for another.
    const put = () => input.current?.setSelection(to.start, to.end);
    if (os === "ios") put();
    // Android runs a command before the words of the same commit are in.
    else
      requestAnimationFrame(() => {
        if (drawn.current[0] === now) put();
      });
  });

  useKeysGone(() => input.current?.blur());
  const shown: DrawnRun[] = held
    ? [
        ...runsSlice(runs, 0, held.start),
        ...runsSlice(runs, held.start, held.end).map((run) => ({ ...run, held: true })),
        ...runsSlice(runs, held.end, plain.length),
      ]
    : runs;
  return (
    <HandsKeysOn key={round} input={input}>
      <TextInput
        ref={input}
        autoFocus
        multiline
        scrollEnabled={false}
        {...(to ? { selection: to } : {})}
        onChangeText={(next) => {
          const was = fieldBase(drawn.current, next, Date.now());
          drawn.current = [{ text: next, at: Date.now() }];
          const last = { words: next };
          typed.current = last;
          requestAnimationFrame(() => {
            if (typed.current === last) typed.current = null;
          });
          writing.typed(id, was, next);
          const element = wordsOf(doc, id);
          const now = element && plainOf(element);
          // The document took other words than the field holds, and they are the ones it already draws: nothing would
          // change there, so only a field made anew shows them.
          if (now === null || now === next || now !== plain) return;
          drawn.current = [{ text: now, at: Date.now() }];
          setRound((n) => n + 1);
        }}
        onSelectionChange={(e) => {
          // The place is in the words the field held then, which may read otherwise by now: a sign typed for a heading
          // is gone, someone else's words are in. iOS says them. Android's are the ones just typed, or the ones drawn:
          // it tells the place again as it takes those.
          const { selection: at, text }: { selection: Caret; text?: string } = e.nativeEvent;
          const said = text ?? typed.current?.words ?? drawn.current[0]?.text ?? "";
          typed.current = null;
          writing.moved(id, at, said);
        }}
        // Return makes the next block; code keeps its lines.
        submitBehavior={code ? "newline" : "submit"}
        // Android draws the key as what ends the writing (a check), unless it is told that there is nothing to end.
        {...(os === "android" ? { returnKeyType: "none" as const } : {})}
        {...(code
          ? { autoCapitalize: "none" as const, autoCorrect: false, spellCheck: false }
          : { onSubmitEditing: writing.split })}
        onKeyPress={(e) => {
          if (e.nativeEvent.key === "Backspace") writing.join();
        }}
        onBlur={() => {
          // The one it was drawn anew over is letting go of the keyboard it takes.
          if (newest.current === round) writing.left(id);
        }}
        placeholder={t("mobile.live.doc.placeholder")}
        placeholderTextColor={c.faint}
        accessibilityLabel={t("mobile.live.doc.placeholder")}
        maxFontSizeMultiplier={CONTENT_MAX_SCALE}
        style={[words.style, styles.field, words.rise ? { top: -words.rise } : null]}
      >
        <Runs runs={shown} size={words.size} strong={words.strong} ground={words.ground} written />
      </TextInput>
    </HandsKeysOn>
  );
}

const styles = StyleSheet.create({
  field: { padding: 0, margin: 0, textAlignVertical: "top" },
});
