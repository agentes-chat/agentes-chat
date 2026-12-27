import {
  type Agent,
  type ArtifactDetail,
  type FileConversationRef,
  keys,
  type LiveSelection,
  type Message,
  newClientId,
  postMessageMutation,
  type TalkKind,
  useApi,
  useFileUnread,
} from "@agenteschat/client";
import { activityText } from "@agenteschat/client/lib/activity";
import { looksLikeApiKey } from "@agenteschat/client/lib/api-key-text";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { textOrMedia } from "@agenteschat/client/lib/media";
import { joinDrafts, tooLongToSend } from "@agenteschat/client/lib/message-length";
import { can } from "@agenteschat/client/lib/permissions";
import { MutationObserver, useQueryClient } from "@tanstack/react-query";
import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { drafts } from "@/lib/drafts";
import { useOrg } from "@/providers/org";
import { DOCK, type DockShape, useTheme, useToast } from "@/ui";
import { nameInk, workingEntries } from "../../chat/logic";
import { ComposerQuote } from "../../chat/QuoteLine";
import { useKeyGuard } from "../../chat/useKeyGuard";
import { ASK_MISSED, type AskEnd, AskField, AskRests, AskSaid, MISSED_MS, SAID_MS } from "../../shared/AskGlass";
import { FIELD_LEAST } from "../../shared/GlassField";
import { useDirectory, useErrorToast, useMeId, useOrgId } from "../../shared/hooks";
import { agentLook } from "../../shared/logic";
import { useLatest } from "../../shared/parts";
import { useSheet } from "../../shared/SheetHost";
import { dockLine, dockSend } from "./dock";
import { type TalkFile, useFileAgent, useOpenFileTalk, useTalkMessages, useTalkRuns } from "./hooks";
import { aboutWords, talkKindOf } from "./logic";
import { fileWords, keepFileWords, useFileWords, wordsToTalk } from "./store";

/** What the glass holds over the page's own: the place to write, then what became of the words. */
type Now =
  | { at: "write"; about: LiveSelection | null; words: string; opened: number }
  | { at: "said"; how: AskEnd; to: string | null };

export interface FileDock {
  /** The file's agent (`useFileAgent`), whose face asks for a change in every shape of the glass. */
  agent: Agent | null;
  /** That face's words ("Ask Flor for a change"), null with no agent to ask. */
  label: string | null;
  /** The glass while one writes and right after; null: the page's own shape, or `rest`. */
  shape: DockShape | null;
  /** The glass with nothing in one's hands. `end`: the page's own button at its end. */
  rest: (end?: ReactNode) => DockShape;
  /** The place to write, about this part of the file, `words` in it (unless some were left there). */
  write: (about?: LiveSelection | null, words?: string) => void;
  messages: Message[];
}

/**
 * The glass at a file's foot (`Dock`, ADR 0339) as the way to its conversation (ADR 0199): it says what one may ask of
 * the file's agent, what an agent is doing there, or what was said and not read yet; pressed, it becomes the place to
 * write, over the keyboard, and says what became of the words with the conversation a touch away. So a change is asked
 * for without leaving the file. `edits`: this person may change it (who only reads it asks, but not for a change).
 * `inSight`: the part of it on screen (a slide), which the words are about unless they say another.
 */
export function useFileDock(
  file: TalkFile | undefined,
  { edits, inSight = null }: { edits: boolean; inSight?: LiveSelection | null },
): FileDock {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const { org } = useOrg();
  const meId = useMeId();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const failed = useErrorToast();
  const askAboutKey = useKeyGuard(useSheet());
  const messages = useTalkMessages(file?.conversation);
  const agent = useFileAgent(file, messages);
  const open = useOpenFileTalk(file);
  const kind = talkKindOf(file);
  const writes = can(org, "post");
  const asked = writes ? agent : null;
  const [now, setNow] = useState<Now | null>(null);
  const [tall, setTall] = useState<number>(FIELD_LEAST);
  // What the words left in the glass are about, while the file is on screen.
  const about = useRef<LiveSelection | null>(null);
  const isWriting = useRef(false);
  isWriting.current = now?.at === "write";

  const write = useLatest((part: LiveSelection | null = null, words?: string) => {
    if (!file) return;
    const left = fileWords(file.id, file.conversation);
    const on = part ?? (left ? about.current : inSight);
    if (!writes) return open({ selection: on });
    about.current = on;
    setNow({ at: "write", about: on, words: left || (words ?? ""), opened: Date.now() });
  });
  const openTalk = useLatest(() => {
    setNow(null);
    open({ selection: about.current });
  });
  const close = useCallback(() => {
    drafts.left();
    setNow((n) => (n?.at === "write" ? null : n));
  }, []);

  /** What became of the words, unless the person is already writing others: then it is said over the page. */
  const say = (how: AskEnd, to: string | null) => {
    if (isWriting.current && how !== "sent")
      toast({ title: t(ASK_MISSED[how]), icon: how === "waits" ? "clock" : "x" });
    else setNow({ at: "said", how, to });
  };
  const send = useLatest((typed: string, on: LiveSelection | null, sure: boolean) => {
    if (!file || !kind || !meId || !typed.trim()) return;
    if (tooLongToSend(typed)) {
      // The conversation's own field says why they can't go, and offers to send them as a file.
      openTalk();
      return;
    }
    const talk = file.conversation;
    keepFileWords(file.id, talk, "");
    const key = sure ? null : looksLikeApiKey(typed);
    if (key) {
      setNow(null);
      askAboutKey(typed, key, {
        back: (words) => {
          if (!words) return;
          keepFileWords(file.id, talk, words);
          write(on);
        },
        send: () => send(typed, on, true),
      });
      return;
    }
    const { body, called } = dockSend(typed, asked);
    const to = called ? (asked?.name ?? null) : null;
    about.current = null;
    setTall(FIELD_LEAST);
    say("sent", to);
    const post = (at: FileConversationRef) =>
      new MutationObserver(
        qc,
        postMessageMutation(api, qc, orgId, at.channelId, {
          me: { id: meId },
          mentioned: () => (called && asked ? [asked.id] : []),
          // The message is in the conversation either way, with its reason and its retry.
          onFailed: (_error, { waits }) => say(waits ? "waits" : "refused", to),
        }),
      )
        .mutate({
          body,
          clientId: newClientId(),
          threadId: at.rootId,
          ...(on ? { meta: { liveRef: { artifactId: file.id, kind, title: file.title, selection: on } } } : {}),
        })
        .catch(() => {});
    if (talk) {
      void post(talk);
      return;
    }
    // Its first message makes the conversation.
    api.artifacts.conversation(orgId, file.id).then(
      (made) => {
        const head = keys.artifact(orgId, file.id);
        qc.setQueryData<ArtifactDetail>(head, (a) =>
          a && !a.conversation
            ? { ...a, conversation: { ...made, count: 0, lastAt: null, participants: [], working: false } }
            : a,
        );
        void qc.invalidateQueries({ queryKey: head, exact: true });
        wordsToTalk(file.id, made);
        void post(made);
      },
      (error) => {
        // Said nowhere: they are back in the glass, before whatever is being written there by now.
        const words = joinDrafts(typed, fileWords(file.id, null));
        keepFileWords(file.id, null, words);
        drafts.left();
        about.current = on;
        setNow((n) => (n?.at === "write" ? { ...n, about: on, words, opened: Date.now() } : null));
        failed(error);
      },
    );
  });

  useEffect(() => {
    if (now?.at !== "said") return;
    const id = setTimeout(() => setNow((n) => (n === now ? null : n)), now.how === "sent" ? SAID_MS : MISSED_MS);
    return () => clearTimeout(id);
  }, [now]);

  const askFor = (who: Agent) => t(edits ? "mobile.live.dock.ask" : "live.conversation.ask", agentGrammar(who.name));
  const label = agent ? askFor(agent) : null;
  const hint = asked
    ? askFor(asked)
    : kind
      ? t("mobile.live.talk.start", { what: t(`live.conversation.this.${kind}`) })
      : "";
  const agentId = asked?.id ?? null;
  // Their face is beside it.
  const short = asked && edits ? t("mobile.live.dock.askShort") : hint;
  const fileId = file?.id ?? "";
  const talk = file?.conversation ?? null;
  const shape = useMemo<DockShape | null>(() => {
    if (!now) return null;
    if (now.at === "said")
      return {
        key: `said-${now.how}`,
        height: DOCK.height,
        content: <AskSaid how={now.how} to={now.to} onOpen={openTalk} />,
      };
    return {
      key: "write",
      height: Math.max(FIELD_LEAST, tall),
      side: DOCK.keys.side,
      content: (
        <Writes
          key={now.opened}
          agentId={agentId}
          kind={kind}
          hint={hint}
          about={now.about}
          words={now.words}
          onWords={(words) => keepFileWords(fileId, talk, words)}
          onAbout={(on) => {
            about.current = on;
          }}
          onHeight={setTall}
          onSend={(words, on) => send(words, on, false)}
          onClose={close}
        />
      ),
    };
  }, [now, tall, agentId, kind, hint, fileId, talk, openTalk, send, close]);
  const rest = useCallback(
    (end?: ReactNode): DockShape => ({
      key: "rest",
      height: DOCK.height,
      content:
        file && kind ? (
          <Rests
            file={file}
            agentId={agentId}
            hint={hint}
            short={short}
            end={end}
            onWrite={write}
            onOpen={openTalk}
            writes={writes}
          />
        ) : null,
    }),
    [file, kind, agentId, hint, short, write, openTalk, writes],
  );
  return { agent, label, shape, rest, write, messages };
}

/**
 * The glass with nothing in one's hands: the agent's face and what to do with it (`dockLine`), then the conversation,
 * once something was said there. It hears that conversation by itself, so its news never draws the file again.
 */
const Rests = memo(function Rests({
  file,
  agentId,
  hint,
  short,
  writes,
  end,
  onWrite,
  onOpen,
}: {
  file: TalkFile;
  /** Whom it asks; null: it only talks about the file. */
  agentId: string | null;
  /** "Ask Flor for a change", "Talk about this document"; and in less room. */
  hint: string;
  short: string;
  /** I may write there. */
  writes: boolean;
  end: ReactNode;
  onWrite: () => void;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const { colors, scheme } = useTheme();
  const orgId = useOrgId();
  const meId = useMeId();
  const dir = useDirectory();
  const talk = file.conversation ?? null;
  const messages = useTalkMessages(talk);
  const runs = useTalkRuns(file.id, talk);
  const { unread, mentions } = useFileUnread(orgId, file.id);
  const draft = useFileWords(file.id, talk);
  const line = useMemo(() => {
    const entries = workingEntries(runs, [], (id) => dir.anyAgent(id)?.name ?? "");
    const worker = entries.find((e) => e.type === "agent");
    const said = unread > 0 ? messages.findLast((m) => m.author.id !== meId) : undefined;
    return dockLine({
      draft,
      working: worker ? { agentId: worker.id, text: activityText(t, entries) } : null,
      unread: said ? { name: dir.nameOf(said.author), text: textOrMedia(t, said.body, said.meta) } : null,
    });
  }, [draft, runs, unread, messages, meId, dir, t]);
  // The file says how many as it was last read, and what was said since then stands in the conversation already.
  const count = Math.max(talk?.count ?? 0, messages.length);
  const face = line.kind === "working" ? line.agentId : agentId;
  const words = line.kind === "hint" ? hint : line.text;
  const color =
    line.kind === "working"
      ? nameInk(agentLook(dir.anyAgent(line.agentId)).color, scheme === "dark")
      : line.kind === "hint"
        ? colors.muted
        : colors.ink;
  const reads = line.kind === "unread" || !writes;
  return (
    <AskRests
      agentId={face}
      works={line.kind === "working"}
      words={words}
      short={line.kind === "hint" ? short : words}
      strong={line.kind === "unread" || line.kind === "working"}
      color={color}
      said={line.kind === "draft" ? `${t("mobile.chats.draft")} ${words}` : words}
      reads={reads}
      onPress={reads ? onOpen : () => onWrite()}
      talk={{ count, mentions, onOpen }}
      end={end}
    />
  );
});

/** The place to write, with what the words are about over them. */
function Writes({
  kind,
  about,
  onAbout,
  onSend,
  ...field
}: {
  agentId: string | null;
  kind: TalkKind | null;
  hint: string;
  about: LiveSelection | null;
  words: string;
  onWords: (words: string) => void;
  onAbout: (about: LiveSelection | null) => void;
  onHeight: (height: number) => void;
  onSend: (words: string, about: LiveSelection | null) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [on, setOn] = useState(about);
  return (
    <AskField
      {...field}
      onSend={(words) => onSend(words, on)}
      over={
        on && kind ? (
          <ComposerQuote
            title={aboutWords(t, kind, on)}
            cancelLabel={t("live.conversation.drop")}
            onCancel={() => {
              setOn(null);
              onAbout(null);
            }}
          />
        ) : null
      }
    />
  );
}
