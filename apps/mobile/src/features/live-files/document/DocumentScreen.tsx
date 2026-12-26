import { isLiveFileKind, nextFrame, useArtifact, useLiveDocVersion, useLivePeers } from "@agenteschat/client";
import { blockText, type DocBlock, documentSource } from "@agenteschat/live/document";
import {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { type HostInstance, StyleSheet, type TextInputInstance, View } from "react-native";
import { KeyboardAwareScrollView, type KeyboardAwareScrollViewRef } from "react-native-keyboard-controller";
import Animated, { useAnimatedReaction, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import * as Y from "yjs";
import { useStillWhileScrolling } from "@/agent/live";
import { useScreenReaderOn } from "@/lib/screen-reader";
import {
  DOCK,
  Dock,
  dockRoom,
  type IconName,
  PAGE_X,
  Pressable,
  SkeletonOver,
  useFirstLoad,
  usePulse,
  useTheme,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { nearsEnd } from "@/ui/near-end";
import { useContentWidth, useReadableSide } from "@/ui/pane";
import { SPACE } from "@/ui/rhythm";
import { SCROLL_BARS } from "@/ui/scroll-bars";
import { os } from "@/ui/Text";
import { useDirectory, usePushEnded } from "../../shared/hooks";
import { PaperBar, PaperHead, usePaper } from "../../shared/PaperPage";
import { pickOne } from "../../shared/PickerSheet";
import { copyText, errorHaptic, FocusLive, useLatest } from "../../shared/parts";
import { SheetHostProvider } from "../../shared/SheetHost";
import { liveClosed, liveRoute } from "../logic";
import { FileChips } from "../shared/FileChips";
import { TOOLS_H } from "../shared/GlassTools";
import { KeepsKeys } from "../shared/KeepsKeys";
import { LiveUnavailable, useLiveActions } from "../shared/LiveBar";
import { usePeerLook } from "../shared/peers";
import { useLiveDoc } from "../shared/useLiveDoc";
import { useFilePictures } from "../slides/pictures";
import { useFileDock } from "../talk/FileDock";
import { useRevealHere, useTalkFocus } from "../talk/hooks";
import { blockReader, placeOf } from "./blocks";
import { BlockRow, type DocPage } from "./DocBlocks";
import { useDocTextSize, wordsStyle } from "./DocWords";
import { formatShape } from "./FormatGlass";
import { askSelection, type BlockAct, editable, listNumbers } from "./logic";
import type { PeerCaret } from "./PeerCarets";
import { roomOver } from "./page";
import { createWriting, type WritingTrouble } from "./writing";

/** What the page reads and writes in until the file is here. */
const NOWHERE = { doc: new Y.Doc(), setLocal: () => {}, destroyed: true };

/** The blocks drawn while the page slides in: more than a screen of them. Then more each time their end comes near. */
const FIRST = 14;
const MORE = 40;
/** From the glass over the keyboard to the line one writes in. */
const CARET_ROOM = TOOLS_H + DOCK.keys.gap + SPACE[4];
/** How long the part a message is about stays lit. */
const LIT_MS = 1600;
/** The least room under the words that a finger may go on writing in. */
const UNDER = 96;

/**
 * A document on the phone (ADR 0200, ADR 0339): its title and what one must know of it over its words, with whoever
 * else is in it at their carets. A tap on the words writes in them where they stand (`BlockRow`), under them it goes on
 * after them; each change goes into the file as the smallest edit of that block's words, so two people in one block both keep
 * theirs. One glass at the foot: the file's agent and the conversation (ADR 0199), or what the words in one's hands
 * take. Pictures and tables are edited on a computer. `focusId`: a message of the conversation to open at.
 */
export function DocumentScreen({ id, focusId = null }: { id: string; focusId?: string | null }) {
  return (
    <SheetHostProvider>
      <FocusLive>
        <KeepsKeys>
          <DocumentPage id={id} focusId={focusId} />
        </KeepsKeys>
      </FocusLive>
    </SheetHostProvider>
  );
}

function DocumentPage({ id, focusId }: { id: string; focusId: string | null }) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const toast = useToast();
  const dir = useDirectory();
  const insets = useSafeAreaInsets();
  const live = useLiveDoc(id, { kind: "document" });
  const detail = useArtifact(live.orgId, id).data;
  const title = detail?.title ?? "";
  const closed = liveClosed(live);
  useTalkFocus(detail, focusId);

  // A link that named the wrong screen (or a file that isn't a document) gives way to the right one.
  const opened = live.room && live.loaded ? live.room : null;
  const kind = detail?.kind ?? opened?.kind;
  useEffect(() => {
    if (!kind || kind === "document") return;
    if (isLiveFileKind(kind)) router.replace(liveRoute(kind, id));
    else router.replace({ pathname: "/file/[id]", params: { id } });
  }, [kind, id]);
  const room = opened?.kind === "document" ? opened : null;

  // ── What it holds ──────────────────────────────────────────────────────────────────────────────────────────────
  const { doc } = room ?? NOWHERE;
  const version = useLiveDocVersion(room, nextFrame);
  const reader = useMemo(() => blockReader(doc), [doc]);
  useEffect(() => reader.stop, [reader]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again after every change (`version`).
  const blocks = useMemo(() => reader.read(), [reader, version]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again after every change (`version`).
  const source = useMemo(() => documentSource(doc), [doc, version]);
  const numbers = useMemo(() => listNumbers(blocks), [blocks]);

  // ── Writing in it ──────────────────────────────────────────────────────────────────────────────────────────────
  const edits = room !== null && live.mode === "edit";
  const input = useRef<TextInputInstance | null>(null);
  const trouble = useLatest((what: WritingTrouble) => {
    if (what === "refused") errorHaptic();
    toast({ title: t(TROUBLE[what].says), icon: TROUBLE[what].icon });
  });
  const writing = useMemo(
    () => createWriting({ room: room ?? NOWHERE, trouble, focus: () => input.current?.focus() }),
    [room, trouble],
  );
  const state = useSyncExternalStore(writing.subscribe, writing.state, writing.state);
  useEffect(() => writing.end, [writing]);
  const { taken } = state;
  const block = taken && edits ? blocks.find((b) => b.id === taken.id) : undefined;
  const written = block && editable(block) ? block : null;
  // Someone took the block out, or made it something the phone doesn't write in, or the file turned read-only.
  const lost = taken !== null && !written;
  useEffect(() => {
    if (lost) writing.end();
  }, [lost, writing]);

  // ── The page ───────────────────────────────────────────────────────────────────────────────────────────────────
  const { paper, onScroll } = usePaper();
  const { hold, settle } = useStillWhileScrolling();
  const scroll = useRef<KeyboardAwareScrollViewRef>(null);
  const read = useScreenReaderOn();
  const side = PAGE_X + useReadableSide();
  const width = useContentWidth() - side * 2;
  const text = useDocTextSize();
  const picture = useFilePictures(live.orgId, id);
  // Its words say what the Drive knows of the file until the file itself is here.
  const talk = useFileDock(detail, { edits: room ? edits : detail?.myAccess !== "view" });
  const asks = talk.label !== null;
  const rows = useRef(new Map<string, HostInstance>());
  const stands = useCallback((at: string, row: HostInstance | null) => {
    if (row) rows.current.set(at, row);
    else rows.current.delete(at);
  }, []);
  const act = (what: BlockAct, on: DocBlock) => {
    switch (what) {
      case "ask":
        writing.end();
        talk.write(askSelection(on));
        return;
      case "edit":
        if (on.id) writing.edit(on.id);
        return;
      case "copy": {
        const copied = t(on.type === "table" ? "mobile.table.copied" : "mobile.chat.copied");
        void copyText(blockText(on), { confirm: () => toast({ title: copied, icon: "check" }) });
        return;
      }
      case "delete":
        if (on.id) writing.takeOut(on.id);
    }
  };
  const menu = useLatest((on: DocBlock, acts: readonly BlockAct[]) => {
    const agentId = talk.agent?.id;
    const words = {
      ask: talk.label ?? "",
      edit: t("live.canvas.actions.editText"),
      copy: t(on.type === "table" ? "mobile.table.copy" : "mobile.chat.copy"),
      delete: t("live.canvas.actions.delete"),
    };
    void pickOne({
      title: t("live.kinds.document"),
      options: acts.map((key) => ({
        key,
        label: words[key],
        leading:
          key === "ask" ? (agentId ? { kind: "agent", agentId } : undefined) : { kind: "icon", name: ICONS[key] },
        destructive: key === "delete",
      })),
    }).then((picked) => {
      const what = acts.find((a) => a === picked);
      if (what) act(what, on);
    });
  });
  const page = useMemo<DocPage>(
    () => ({ doc, writing, edits, asks, width, text, picture, input, menu, stands }),
    [doc, writing, edits, asks, width, text, picture, menu, stands],
  );

  // A long document comes as it is read: its first screens at once, the rest ahead of the finger.
  const arrived = usePushEnded();
  const [asked, setAsked] = useState(FIRST);
  const count = arrived ? asked : Math.min(asked, FIRST);
  const shown = count < blocks.length ? blocks.slice(0, count) : blocks;
  const grow = useLatest(() => {
    // Once its end was near all of it is drawn, and what comes after it too.
    if (room) startTransition(() => setAsked((n) => (n + MORE < blocks.length ? n + MORE : Infinity)));
  });
  const screen = useSharedValue(0);
  const tall = useSharedValue(0);
  const { y, bar } = paper;
  useAnimatedReaction(
    () => (nearsEnd(y.get(), screen.get(), tall.get()) ? tall.get() : 0),
    (at, was) => {
      if (at > 0 && at !== was) scheduleOnRN(grow);
    },
    [y, screen, tall, grow],
  );

  // ── Everyone else, and the part a message is about ─────────────────────────────────────────────────────────────
  const peers = useLivePeers(room);
  const look = usePeerLook();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a caret stands elsewhere after a change (`version`).
  const carets = useMemo(() => {
    const out = new Map<string, PeerCaret[]>();
    for (const { self, state: theirs, user, clientId } of peers) {
      const at = self ? null : placeOf(doc, theirs);
      if (!at) continue;
      const caret = { key: clientId, ...look(user), at: at.at };
      out.set(at.block, [...(out.get(at.block) ?? []), caret]);
    }
    return out;
  }, [peers, look, doc, version]);
  const [lit, setLit] = useState<string | null>(null);
  useRevealHere(id, arrived && blocks.length > 0, ({ block: to }) => {
    const at = blocks.findIndex((b) => b.id === to);
    if (!to || at < 0) return;
    setAsked((n) => Math.max(n, at + 1));
    setLit(to);
  });
  useLayoutEffect(() => {
    if (!lit) return;
    // Once it is drawn: Android runs a command before what the same commit brings.
    const frame = requestAnimationFrame(() =>
      rows.current.get(lit)?.measureInWindow((_x, top) => {
        scroll.current?.scrollTo({ y: Math.max(0, y.get() + top - bar - SPACE[6]), animated: true });
      }),
    );
    const out = setTimeout(() => setLit(null), LIT_MS);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(out);
    };
  }, [lit, y, bar]);

  const { skeleton, landing } = useFirstLoad(room === null);
  const actions = useLiveActions({ live, title, detail: closed ? undefined : detail });
  if (closed)
    return (
      <>
        <LiveUnavailable reason={closed} />
        <PaperBar paper={paper} title={title} actions={actions} always />
      </>
    );
  const agent = talk.agent;
  const shape = written
    ? formatShape({
        writing,
        state,
        block: written,
        ask:
          agent && talk.label
            ? {
                agentId: agent.id,
                label: talk.label,
                onPress: () => {
                  const about = writing.about();
                  writing.end();
                  talk.write(about);
                },
              }
            : null,
      })
    : (talk.shape ?? talk.rest());
  const held = state.over === "address" ? writing.linking() : null;
  const maker = detail ? dir.nameOf(detail.createdBy) : "";
  return (
    <View style={[styles.page, { backgroundColor: c.bg }]}>
      <KeyboardAwareScrollView
        ref={scroll}
        onScroll={onScroll}
        onLayout={(e) => screen.set(e.nativeEvent.layout.height)}
        onContentSizeChange={(_width, height) => tall.set(height)}
        onScrollBeginDrag={hold}
        onScrollEndDrag={settle}
        onMomentumScrollBegin={hold}
        onMomentumScrollEnd={settle}
        bottomOffset={CARET_ROOM}
        // Where the writing was is where one goes on reading.
        disableScrollOnKeyboardHide
        // Android would show whatever takes the keyboard, and a field that comes with it has no place yet: the page went
        // to its top at every Return. It is the keyboard's own scrolling that follows the writing.
        scrollsChildToFocus={read}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        showsVerticalScrollIndicator={SCROLL_BARS}
        contentContainerStyle={[styles.content, { paddingBottom: dockRoom(os, insets.bottom) }]}
      >
        <PaperHead
          paper={paper}
          title={title || " "}
          chips={
            <FileChips
              live={live}
              kind="document"
              detail={detail}
              from={
                source
                  ? {
                      name: source.name,
                      said: t("mobile.live.talk.imported", { name: maker, file: source.name }).replace(/<\/?\d>/g, ""),
                    }
                  : undefined
              }
            />
          }
        />
        <View style={[styles.words, { marginHorizontal: side }]}>
          {skeleton ? (
            <SkeletonOver leaving={landing}>
              <DocumentBones text={page.text} />
            </SkeletonOver>
          ) : null}
          {shown.map((b, i) => (
            <BlockRow
              key={b.id ?? `at-${i}`}
              page={page}
              block={b}
              room={roomOver(blocks[i - 1], b)}
              number={b.id ? numbers.get(b.id) : undefined}
              taken={b === written ? taken : null}
              held={b === written ? held : null}
              carets={b.id ? carets.get(b.id) : undefined}
              lit={lit !== null && b.id === lit}
              only={blocks.length === 1}
            />
          ))}
          {edits && shown.length === blocks.length ? (
            <Pressable
              onPress={writing.under}
              accessibilityRole="button"
              accessibilityLabel={t("mobile.live.doc.add")}
              style={styles.under}
            />
          ) : null}
        </View>
      </KeyboardAwareScrollView>
      <PaperBar paper={paper} title={title} actions={actions} />
      <Dock shape={shape} />
    </View>
  );
}

const TROUBLE = {
  refused: { says: "live.canvas.errors.other", icon: "x" },
  noWord: { says: "mobile.live.doc.linkChoose", icon: "info" },
  noAddress: { says: "mobile.live.doc.linkBad", icon: "x" },
} as const satisfies Record<WritingTrouble, { says: string; icon: IconName }>;

const ICONS = { edit: "pen", copy: "copy", delete: "trash" } as const satisfies Partial<Record<BlockAct, IconName>>;

/** The page while the document is on its way: a paragraph's lines where its own will stand. */
function DocumentBones({ text }: { text: DocPage["text"] }) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const pulse = usePulse();
  const { line, drawn } = wordsStyle(PARAGRAPH, c, text);
  return (
    <Animated.View
      accessible
      accessibilityLabel={t("mobile.common.loading")}
      accessibilityState={{ busy: true }}
      style={pulse}
    >
      {BONES.map((share) => (
        <View key={share} style={{ height: line, justifyContent: "center" }}>
          <View
            style={{ width: `${share * 100}%`, height: drawn * 0.7, borderRadius: drawn, backgroundColor: c.plate }}
          />
        </View>
      ))}
    </Animated.View>
  );
}
const PARAGRAPH: DocBlock = { type: "paragraph", runs: [] };
const BONES = [0.94, 0.86, 0.9, 0.58] as const;

const styles = StyleSheet.create({
  page: { flex: 1 },
  content: { flexGrow: 1 },
  words: { flexGrow: 1, marginTop: SPACE[6] },
  under: { flexGrow: 1, minHeight: UNDER },
});
