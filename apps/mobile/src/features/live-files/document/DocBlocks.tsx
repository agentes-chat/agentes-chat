import { blockText, type DocBlock, type DocImage, type DocTable, runsText } from "@agenteschat/live/document";
import { Image, type ImageSource } from "expo-image";
import { memo, type ReactNode, type RefObject, useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type GestureResponderEvent,
  type HostInstance,
  ScrollView,
  StyleSheet,
  type TextInputInstance,
  View,
} from "react-native";
import Animated from "react-native-reanimated";
import type * as Y from "yjs";
import { corners, FADE_IN, FADE_OUT, haptics, Pressable, RADIUS, Text, useTheme } from "@/ui";
import { heldTouch } from "@/ui/held-touch";
import { SPACE } from "@/ui/rhythm";
import { CONTENT_MAX_SCALE } from "@/ui/type-scale";
import { CardMore } from "../../chat/CodeCard";
import type { Inline } from "../../chat/logic";
import { Table } from "../../chat/MessageSpans";
import { openTable } from "../../chat/TableCard";
import { pictureDrawn, pictureFade } from "../../files/source";
import type { Caret } from "../shared/words";
import { BlockField } from "./BlockField";
import { Runs, type TextSize, WordsBox, type WordsStyle, wordsStyle } from "./DocWords";
import { type BlockAct, blockActs, blockRuns, editable, listNumbers } from "./logic";
import { type PeerCaret, PeerCarets, PeerTags, sameCarets } from "./PeerCarets";
import { breaksCode, caretAt, type DrawnLine, roomOver, tallParts } from "./page";
import { cellRuns, rowsOnPage, tableRows, tableView } from "./table";
import { runsSlice } from "./text";
import type { Taken, Writing } from "./writing";

/** What every block of a document's page needs of it, the same object until one of these changes. */
export interface DocPage {
  doc: Y.Doc;
  writing: Writing;
  /** Whether this person may change the document. */
  edits: boolean;
  /** Whether there is an agent to ask about it. */
  asks: boolean;
  /** How wide its words are. */
  width: number;
  text: TextSize;
  picture: (asset: string) => ImageSource;
  /** The field of the block written in. */
  input: RefObject<TextInputInstance | null>;
  /** Opens what can be done with a block, at the finger that holds it. */
  menu: (block: DocBlock, acts: readonly BlockAct[]) => void;
  /** Keeps where a block stands, for the page to go to it (null: it is there no more). */
  stands: (id: string, row: HostInstance | null) => void;
}

export interface BlockRowProps {
  page: DocPage;
  block: DocBlock;
  /** The room over it, which is its own: a finger there takes it. */
  room: number;
  /** Its number in a numbered list. */
  number?: number | undefined;
  /** It is the one being written in. */
  taken?: Taken | null | undefined;
  /** The words in it a link's address is being typed for. */
  held?: Caret | null | undefined;
  /** The others' carets in it. */
  carets?: readonly PeerCaret[] | undefined;
  /** Someone came to the page to see it. */
  lit?: boolean;
  /** The page has no other. */
  only?: boolean;
}

/**
 * A block of a document's page (ADR 0200, ADR 0339). A tap on its words writes in them, the caret at the word under
 * the finger; a hold brings what can be done with it. It is drawn again only when something of its own changed.
 */
export const BlockRow = memo(
  function BlockRow({ page, block, room, number, taken, held, carets, lit = false, only = false }: BlockRowProps) {
    const { colors: c, reducedMotion } = useTheme();
    const { t } = useTranslation();
    const { doc, writing, edits, asks, width, text, stands } = page;
    const id = block.id ?? "";
    const words = useMemo(() => wordsStyle(block, c, text), [block, c, text]);
    /** Its words' lines as they were drawn, and the view they are in: which word a finger is on. */
    const lines = useRef<readonly DrawnLine[]>([]);
    const spot = useRef<HostInstance>(null);
    const row = useCallback((view: HostInstance | null) => stands(id, view), [stands, id]);
    const light = lit ? (
      <Animated.View
        {...(reducedMotion ? null : { entering: FADE_IN, exiting: FADE_OUT })}
        pointerEvents="none"
        style={[styles.light, { top: Math.max(0, room - LIGHT), backgroundColor: c.plate }]}
      />
    ) : null;
    const writes = edits && editable(block);
    const theirs =
      carets && editable(block) ? <PeerCarets carets={carets} block={block} words={words} width={width} /> : null;

    if (taken && writes)
      return (
        <View ref={row} collapsable={false} style={{ paddingTop: room }}>
          {light}
          <WordsBox block={block} number={number} line={words.line}>
            <BlockField
              id={id}
              doc={doc}
              block={block}
              writing={writing}
              place={taken.place}
              held={held ?? null}
              words={words}
              input={page.input}
            />
            {theirs}
          </WordsBox>
        </View>
      );

    const acts = blockActs(block, { asks, edits, only });
    const menu = () => page.menu(block, acts);
    const hold = () => {
      haptics.medium();
      heldTouch.set(true);
      menu();
    };
    const write = (at: number | null) => {
      if (!writing.edit(id, at)) menu();
    };
    const tap = ({ nativeEvent: { pageX, pageY, identifier } }: GestureResponderEvent) => {
      const view = spot.current;
      // A screen reader's press has no finger, and a text not drawn yet no lines.
      if (!view || identifier == null || lines.current.length === 0) return write(null);
      view.measureInWindow((x, y) => write(caretAt(blockText(block), lines.current, pageX - x, pageY - y)));
    };
    const onLines = writes
      ? (drawn: readonly DrawnLine[]) => {
          lines.current = drawn;
        }
      : undefined;
    /** Words read, with the others' carets over them. */
    const read = (part: ReactNode) => (
      <View ref={spot} collapsable={false}>
        {part}
        {theirs}
      </View>
    );
    const body = () => {
      switch (block.type) {
        case "horizontal_rule":
          return <View style={[styles.rule, { backgroundColor: c.line2 }]} />;
        case "image":
          return <Picture page={page} block={block} />;
        case "table":
          return <PageTable block={block} />;
        case "code_block":
          return (
            <WordsBox block={block} line={words.line}>
              <ReadCode text={block.text} words={words} width={width} onLines={onLines} around={read} />
            </WordsBox>
          );
        case "blockquote":
          if (!editable(block)) return <QuoteParts page={page} blocks={block.blocks} />;
      }
      return (
        <WordsBox block={block} number={number} line={words.line}>
          {read(
            <Words
              block={block}
              words={words}
              width={width}
              hint={only && edits ? t("mobile.live.doc.placeholder") : undefined}
              onHold={acts.length > 0 ? hold : undefined}
              onLines={onLines}
            />,
          )}
        </WordsBox>
      );
    };
    const inside = (
      <>
        {light}
        {body()}
        {carets && !editable(block) ? <PeerTags carets={carets} /> : null}
      </>
    );
    if (acts.length === 0)
      return (
        <View ref={row} collapsable={false} style={{ paddingTop: room }}>
          {inside}
        </View>
      );
    const table = block.type === "table" ? block : null;
    const line = block.type === "horizontal_rule";
    const label = table
      ? `${t("mobile.table.title")}, ${t("mobile.table.rows", { count: tableRows(table) })}`
      : line
        ? t("mobile.live.canvas.shapes.line")
        : null;
    return (
      <Pressable
        ref={row}
        // Held by who only reads it, it takes the tap too: a hold a busy phone hears late is still one.
        onPress={table ? () => openWhole(table) : writes ? tap : edits ? menu : nothing}
        onLongPress={hold}
        delayLongPress={HOLD_MS}
        accessibilityRole={block.type === "heading" ? "header" : writes || table ? "button" : "text"}
        accessibilityHint={writes ? t("mobile.live.doc.editHint") : undefined}
        accessibilityActions={[{ name: "menu", label: t("mobile.files.more") }]}
        onAccessibilityAction={menu}
        {...(label ? { accessibilityLabel: label } : {})}
        {...(line ? { hitSlop: SPACE[3] } : {})}
        style={{ paddingTop: room }}
      >
        {inside}
      </Pressable>
    );
  },
  (a, b) =>
    a.page === b.page &&
    a.block === b.block &&
    a.room === b.room &&
    a.number === b.number &&
    a.taken === b.taken &&
    a.held?.start === b.held?.start &&
    a.held?.end === b.held?.end &&
    a.lit === b.lit &&
    a.only === b.only &&
    sameCarets(a.carets, b.carets),
);

const HOLD_MS = 400;
/** How far past a block's words the light on it goes. */
const LIGHT = SPACE[1];
const nothing = () => {};

/** Under this many letters no text is too tall to be drawn, one on every line. */
const SHORT = 150;

/**
 * A block's words, whatever their height: what falls between two letters of theirs is `children`'s to draw. Their own
 * lines, told to `onLines`, say where a very tall text is cut (`tallParts`).
 */
function BlockText({
  plain,
  words,
  width,
  faint = false,
  onLines,
  children,
}: {
  plain: string;
  words: WordsStyle;
  width: number;
  faint?: boolean;
  onLines?: ((lines: readonly DrawnLine[]) => void) | undefined;
  children: (start: number, end: number) => ReactNode;
}) {
  const { colors: c } = useTheme();
  const [cut, setCut] = useState<{ words: WordsStyle; width: number; parts: Caret[] } | null>(null);
  const style = [words.style, faint ? { color: c.faint } : null];
  if (cut?.words === words && cut.width === width)
    return (
      <View>
        {cut.parts.map(({ start, end }) => (
          <Text key={start} maxFontSizeMultiplier={CONTENT_MAX_SCALE} style={style}>
            {children(start, end)}
          </Text>
        ))}
      </View>
    );
  return (
    <Text
      maxFontSizeMultiplier={CONTENT_MAX_SCALE}
      {...(onLines || plain.length > SHORT
        ? {
            onTextLayout: (e) => {
              const { lines } = e.nativeEvent;
              onLines?.(lines);
              const parts = tallParts(plain, lines);
              if (parts) setCut({ words, width, parts });
            },
          }
        : {})}
      style={style}
    >
      {children(0, plain.length)}
    </Text>
  );
}

/** A paragraph's, a heading's or a short quote's words. */
function Words({
  block,
  words,
  width,
  hint = " ",
  onHold,
  onLines,
}: {
  block: DocBlock;
  words: WordsStyle;
  width: number;
  /** What it says with nothing written in it. */
  hint?: string | undefined;
  onHold?: (() => void) | undefined;
  onLines?: ((lines: readonly DrawnLine[]) => void) | undefined;
}) {
  const runs = blockRuns(block);
  const plain = useMemo(() => runsText(runs), [runs]);
  return (
    <BlockText plain={plain} words={words} width={width} faint={!plain} onLines={onLines}>
      {(start, end) =>
        plain ? (
          <Runs
            runs={end - start < plain.length ? runsSlice(runs, start, end) : runs}
            size={words.size}
            strong={words.strong}
            ground={words.ground}
            onHold={onHold}
          />
        ) : (
          hint
        )
      }
    </BlockText>
  );
}

/** Code as it is read: its own lines, unbroken, moved sideways to the card's edges when they are longer than it. */
function ReadCode({
  text,
  words,
  width,
  onLines,
  around,
}: {
  text: string;
  words: WordsStyle;
  width: number;
  onLines?: ((lines: readonly DrawnLine[]) => void) | undefined;
  around: (part: ReactNode) => ReactNode;
}) {
  const breaks = useMemo(() => breaksCode(text, words.drawn), [text, words.drawn]);
  const code = around(
    <BlockText plain={text} words={words} width={width} onLines={onLines}>
      {(start, end) => text.slice(start, end) || " "}
    </BlockText>,
  );
  if (breaks) return code;
  return (
    <ScrollView
      horizontal
      // React Native's scroll view takes a tap to put the keyboard away before the block it is in hears of it.
      keyboardShouldPersistTaps="always"
      showsHorizontalScrollIndicator={false}
      style={styles.code}
      contentContainerStyle={[styles.codeIn, { minWidth: width }]}
    >
      {code}
    </ScrollView>
  );
}

/** A quote of several blocks: each as itself, on the quote's card. It is written in on a computer. */
function QuoteParts({ page, blocks }: { page: DocPage; blocks: readonly DocBlock[] }) {
  const { colors: c } = useTheme();
  // They have no ids of their own: their place says which is which, and counts the items of a list.
  const parts = useMemo(() => blocks.map((block, i) => ({ ...block, id: String(i) })), [blocks]);
  const numbers = useMemo(() => listNumbers(parts), [parts]);
  const inside = useMemo(() => ({ ...page, width: page.width - SPACE[4] * 2 }), [page]);
  return (
    <View style={[styles.quote, { backgroundColor: c.raised }]}>
      {parts.map((part, i) => (
        <View key={part.id} style={{ paddingTop: roomOver(parts[i - 1], part) }}>
          <QuotePart page={inside} block={part} number={numbers.get(part.id)} />
        </View>
      ))}
    </View>
  );
}

function QuotePart({ page, block, number }: { page: DocPage; block: DocBlock; number: number | undefined }) {
  const { colors: c } = useTheme();
  const { text, width } = page;
  const words = useMemo(() => ({ ...wordsStyle(block, c, text), ground: c.raised }), [block, c, text]);
  if (block.type === "image") return <Picture page={page} block={block} />;
  if (block.type === "table") return <PageTable block={block} surface={c.raised} />;
  if (block.type === "horizontal_rule") return <View style={[styles.rule, { backgroundColor: c.line2 }]} />;
  if (block.type === "blockquote" && !editable(block)) return <QuoteParts page={page} blocks={block.blocks} />;
  if (block.type === "code_block")
    return (
      <BlockText plain={block.text} words={words} width={width}>
        {(start, end) => block.text.slice(start, end) || " "}
      </BlockText>
    );
  return (
    <WordsBox block={block} number={number} line={words.line}>
      <Words block={block} words={words} width={width} />
    </WordsBox>
  );
}

/** Pictures' own sizes, once known: one coming back stands at its height from its first frame. */
const sizes = new Map<string, { width: number; height: number }>();

/** A picture of the file: its share of the page's width, or its own size when nobody said one, never past the page. */
function Picture({ page, block }: { page: DocPage; block: DocImage }) {
  const { t } = useTranslation();
  const { colors: c, reducedMotion } = useTheme();
  const { asset } = block;
  const [size, setSize] = useState(() => sizes.get(asset));
  const [fade] = useState(() => (reducedMotion ? 0 : pictureFade(asset)));
  const width = block.width
    ? page.width * Math.max(0.1, Math.min(1, block.width))
    : Math.min(page.width, size?.width ?? page.width);
  const corner = Math.min(RADIUS.section, width / 6);
  return (
    <Image
      source={page.picture(asset)}
      recyclingKey={asset}
      contentFit="contain"
      transition={fade}
      accessibilityLabel={block.alt || t("mobile.files.type.image")}
      onLoad={({ source }) => {
        pictureDrawn(asset);
        if (size || source.width <= 0 || source.height <= 0) return;
        const own = { width: source.width, height: source.height };
        sizes.set(asset, own);
        setSize(own);
      }}
      style={[
        corners(corner, corner, corner, Math.min(RADIUS.sm, corner)),
        { width, aspectRatio: size ? size.width / size.height : 4 / 3 },
        size ? null : { backgroundColor: c.raised },
      ]}
    />
  );
}

const drawCell = (cell: Inline[]) => <Runs runs={cellRuns(cell)} size={15} />;

/** The table on a screen of its own, with all of its rows, which scroll both ways and can be copied. */
const openWhole = (block: DocTable) => openTable({ ...tableView(block), draw: drawCell });

/** A table on the page, drawn as the conversation's own: its first rows, the rest a touch away. */
function PageTable({ block, surface }: { block: DocTable; surface?: string }) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const shown = rowsOnPage(block);
  const view = useMemo(() => tableView(block, shown), [block, shown]);
  const count = tableRows(block);
  return (
    <View>
      <Table {...view} surface={surface ?? c.bg} bare draw={drawCell} pressedWhole />
      {shown < count ? (
        <CardMore label={t("mobile.table.more", { count })} onPress={() => openWhole(block)} flat />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  light: { position: "absolute", left: -SPACE[2], right: -SPACE[2], bottom: -LIGHT, borderRadius: RADIUS.md },
  // Past the card's own room, to its edges.
  code: { marginHorizontal: -SPACE[4] },
  codeIn: { paddingHorizontal: SPACE[4] },
  quote: {
    borderRadius: RADIUS.section,
    borderCurve: "continuous",
    overflow: "hidden",
    paddingHorizontal: SPACE[4],
    paddingVertical: SPACE[3],
  },
  rule: { height: StyleSheet.hairlineWidth },
});
