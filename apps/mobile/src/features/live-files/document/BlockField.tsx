import type { DocBlock } from "@agenteschat/live/document";
import { type RefObject, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, TextInput, type TextInputInstance, View } from "react-native";
import type * as Y from "yjs";
import { Text, useTheme } from "@/ui";
import { os } from "@/ui/Text";
import { CONTENT_MAX_SCALE } from "@/ui/type-scale";
import { followField } from "../shared/field";
import { HandsKeysOn, onceDrawn, TAKES_KEYS } from "../shared/KeepsKeys";
import { useKeysGone } from "../shared/useKeysGone";
import { type Caret, textDiff } from "../shared/words";
import { type DrawnRun, Runs, type WordsStyle } from "./DocWords";
import { wordsOf } from "./edits";
import { plainOf, runsOf, runsSlice } from "./text";
import type { Writing } from "./writing";

const android = os === "android";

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

  /** What the field holds: what was typed at once, what is drawn as it is drawn. */
  const [field] = useState(() => {
    const comes = followField(android);
    comes.comes(plain, place);
    return comes;
  });
  const [round, setRound] = useState(0);
  const newest = useRef(round);
  newest.current = round;

  // An action of the person's says where the caret goes. Under a change that isn't theirs, it goes along with the words
  // it is in. Either way in the same commit as those words: iOS lets go of what is chosen when its marks change without
  // it. Android's is put there once they are in.
  const change = textDiff(field.newest()?.text ?? "", plain);
  const to = place || change ? writing.here() : null;
  const asked = to && (place || !android) ? to : null;
  const holds = useRef(asked);
  holds.current = asked;
  const [, letGo] = useReducer((n: number) => n + 1, 0);
  const putBack = () => {
    const at = field.asks();
    if (at) input.current?.setSelection(at.start, at.end);
  };
  useLayoutEffect(() => {
    if (!to || !change) return;
    field.takes(plain, to);
    // The system keeps a caret as far from the end of the words it is given as it was, and React Native doesn't correct
    // it: to its mind nothing asked for another. Android runs a command before the words of the same commit are in.
    if (android) requestAnimationFrame(putBack);
    else putBack();
  });

  useKeysGone(() => input.current?.blur());
  const shown: DrawnRun[] = held
    ? [
        ...runsSlice(runs, 0, held.start),
        ...runsSlice(runs, held.start, held.end).map((run) => ({ ...run, held: true })),
        ...runsSlice(runs, held.end, plain.length),
      ]
    : runs;
  const typed = (
    <HandsKeysOn key={round} input={input}>
      <TextInput
        ref={input}
        autoFocus={TAKES_KEYS}
        multiline
        scrollEnabled={false}
        {...(asked ? { selection: asked } : {})}
        onChangeText={(next) => {
          writing.typed(id, field.typed(next));
          field.belongs(writing.within);
          const element = wordsOf(doc, id);
          const kept = element && plainOf(element);
          // The document took other words than the field holds, and they are the ones it already draws: nothing would
          // change there, so only a field made anew shows them.
          if (kept === null || kept === next || kept !== plain) return;
          field.comes(kept, writing.within(kept));
          setRound((n) => n + 1);
        }}
        onTouchEnd={() => field.taps()}
        onSelectionChange={(e) => {
          const { selection: at, text }: { selection: Caret; text?: string } = e.nativeEvent;
          const { whose, said } = field.tells(at, text);
          if (whose === "system") return putBack();
          // React Native puts back what it was last given to choose for as long as it is given it.
          if (holds.current) letGo();
          if (whose === "app") return;
          writing.moved(id, at, said);
          field.belongs((words) => (words === said ? at : writing.within(words)));
          // The words it was told in may read otherwise by now: a sign typed for a heading is gone, someone else's words
          // are in, and the caret was asked to be where it was before.
          if (said !== field.newest()?.text) putBack();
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
          (globalThis as unknown as { __walkSay: (line: string) => void }).__walkSay(`blur of ${id}`);
          // The one it was drawn anew over is letting go of the keyboard it takes.
          if (newest.current === round) onceDrawn(() => writing.left(id));
        }}
        placeholder={t("mobile.live.doc.placeholder")}
        placeholderTextColor={c.faint}
        accessibilityLabel={t("mobile.live.doc.placeholder")}
        maxFontSizeMultiplier={CONTENT_MAX_SCALE}
        style={[
          words.style,
          styles.field,
          android
            ? [styles.over, { top: plain ? 0 : words.drop, bottom: -words.line }]
            : words.rise
              ? { top: -words.rise }
              : null,
        ]}
      >
        <Runs runs={shown} size={words.size} strong={words.strong} ground={words.ground} written />
      </TextInput>
    </HandsKeysOn>
  );
  if (!android) return typed;
  // As its words take one line more, Android's field scrolls within itself until the page has made room for it, and for
  // a moment they are out of sight. With a line to spare it has no need to: an unseen copy says how tall they are.
  return (
    <View>
      <Text
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        maxFontSizeMultiplier={CONTENT_MAX_SCALE}
        style={[words.style, styles.unseen]}
      >
        <Runs runs={shown} size={words.size} strong={words.strong} ground={words.ground} written />{" "}
      </Text>
      {typed}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { padding: 0, margin: 0, textAlignVertical: "top" },
  over: { position: "absolute", left: 0, right: 0 },
  unseen: { opacity: 0 },
});
