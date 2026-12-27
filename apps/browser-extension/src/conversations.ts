import { BROWSER_DEVICE_PATH, type PageRef } from "@agenteschat/adapters/browser-device";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cutName } from "./cut";
import { deviceApi } from "./link";
import { ask, type Credential, type Issue, Problem } from "./protocol";

export type Piece = { part?: string; at?: string };
/** What the panel reads of a message, an approval and a run: the server's own shapes, only the fields drawn here. */
export interface ChatMessage {
  id: string;
  threadId?: string | null;
  author: { type: "person" | "agent" | "app"; id: string | null };
  body: string;
  clientId?: string | null;
  createdAt: string;
  meta: {
    approvalId?: string;
    pages?: PageRef[];
    team?: { id: string }[];
    /** This agent's piece of what went to several, and where on the page it begins. */
    own?: Piece;
    /** They asked for words to put in the field they are writing in. */
    draft?: boolean;
    artifacts?: { id: string; title: string }[];
    /** What they passed on to it from another conversation, beside their own words (ADR 0337). */
    forwarded?: { authorName: string; body: string; deleted?: true };
    notice?: { kind: string; refs?: Record<string, string> };
    /** The server wrote it in the agent's name: a read of the conversation has it in this person's language. */
    bodyCode?: string;
  };
  /** Drawn before the server has it. */
  sending?: "now" | "failed";
  /** Why it didn't go. */
  issue?: Issue;
}
export interface ChatApproval {
  id: string;
  runId: string | null;
  messageId: string | null;
  tool: string;
  words: string;
  status: "pending" | "approved" | "refused" | "expired" | "canceled";
  /** What the agent stopped at on a page. `beside`: the words of the row its control stands in. */
  params: { snapshot?: { id?: string; site?: string; link?: string; value?: string; beside?: string } };
  why: string | null;
  canDecide: boolean;
  /** Only the app shows all that a yes rests on. */
  inApp: boolean;
  /** The command it would run, whole. */
  code: string | null;
  /** Every other value it would run with, whole. */
  rows: { label: string; value: string }[];
  email: {
    to: string[];
    cc?: string[];
    bcc?: string[];
    subject: string;
    body: string;
    files?: { name: string; size: number }[];
  } | null;
}
export interface ChatRun {
  runId: string;
  status: string;
}
export interface ChatPage {
  channelId: string | null;
  messages: ChatMessage[];
  approvals: ChatApproval[];
  runs: ChatRun[];
  /** Why nothing answers what they said last, in their language. An older server doesn't say it. */
  unanswered?: { words: string; failed: boolean } | null;
}
export type ToolStep = { at: number; tool: string; detail?: string; done?: boolean };
export type Chat = ChatPage & {
  /** The work of the turn under way, but the browser's: that comes from the worker, control by control. */
  tools: ToolStep[];
  /** When the turn under way began, by this computer's clock. */
  since?: number;
};

/**
 * One request sent to several agents: the same in every conversation. A `clientId` names one message of a person in
 * the whole workspace (a second one reads as a resend), so each agent's copy adds its place to it.
 */
export const requestOf = (message: ChatMessage) => (message.clientId ?? message.id).split(":")[0] as string;

const empty: Chat = { channelId: null, messages: [], approvals: [], runs: [], tools: [] };
/** The server hears that they are writing to an agent this often at most. */
const TYPING_EVERY_MS = 60_000;
const WORKING = new Set(["queued", "running"]);
export const workingRun = (chat: Chat | undefined) => chat?.runs.find((r) => WORKING.has(r.status));
export const waitsFor = (chat: Chat | undefined) => chat?.approvals.find((a) => a.status === "pending" && a.canDecide);

type Wire = { type: string; message?: ChatMessage; tool?: string | null; detail?: string; threadId?: string | null };
type Told = { agentId: string; event: Wire };

/** The conversations' events over one connection. Resolves when the server ends it, to be asked for again. */
async function follow({ server, token }: Credential, signal: AbortSignal, told: (name: string, data: Told) => void) {
  const response = await fetch(`${server}${BROWSER_DEVICE_PATH}/events`, {
    credentials: "omit",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    headers: { authorization: `Bearer ${token}` },
    signal,
  });
  if (!response.ok || !response.body) throw new Problem(response.status === 404 ? "unavailable" : "offline");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) return;
    text += value;
    const parts = text.split("\n\n");
    text = parts.pop() ?? "";
    for (const part of parts) {
      const name = /^event: (.*)$/m.exec(part)?.[1];
      const data = /^data: (.*)$/m.exec(part)?.[1];
      if (name && data) told(name, JSON.parse(data));
    }
  }
}

const merge = (chat: Chat, message: ChatMessage): Chat => {
  // An answer that got lost on its way back: the server has it all the same.
  if (message.sending && chat.messages.some((m) => !m.sending && m.clientId === message.clientId)) return chat;
  const rest = chat.messages.filter((m) => m.id !== message.id && !(m.sending && m.clientId === message.clientId));
  const messages = [...rest, message].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return { ...chat, messages };
};

/** The longest name the server gives a file. */
const nameOf = (file: File) => cutName(file.name, 200);
/** One file, as the server takes it. */
async function encoded(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { name: nameOf(file), contentType: file.type || "application/octet-stream", data: btoa(text) };
}

/**
 * The conversations with these agents, live. The page asks the server itself, with the browser's own credential: a
 * message goes out and comes back without crossing the extension's worker.
 */
export function useChats(credential: Credential | undefined, ids: string[]) {
  const [chats, setChats] = useState<Record<string, Chat>>({});
  /** The server is older than the conversation in the panel (ADR 0341): its app has it. */
  const [older, setOlder] = useState(false);
  const life = useRef(new AbortController());
  const api = useMemo(() => {
    life.current.abort();
    life.current = new AbortController();
    return credential && deviceApi(credential, life.current.signal);
  }, [credential]);
  const change = useCallback(
    (id: string, next: (chat: Chat) => Chat) => setChats((all) => ({ ...all, [id]: next(all[id] ?? empty) })),
    [],
  );
  const pending = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const load = useCallback(
    async (id: string) => {
      if (!api) return;
      try {
        const page = await api.chat(id);
        change(id, (chat) => {
          const busy = page.runs.some((r) => WORKING.has(r.status));
          const known = new Set(page.messages.map((m) => m.clientId));
          const unsent = chat.messages.filter((m) => m.sending && !known.has(m.clientId));
          return {
            ...page,
            messages: [...page.messages, ...unsent],
            tools: busy ? chat.tools : [],
            since: busy || unsent.length ? (chat.since ?? Date.now()) : undefined,
          };
        });
      } catch (error) {
        if (error instanceof Problem && error.issue === "older") setOlder(true);
      }
    },
    [api, change],
  );
  /** Several things happen at once at a turn's start and end: one read for all of them. */
  const soon = useCallback(
    (id: string) => {
      clearTimeout(pending.current.get(id));
      pending.current.set(
        id,
        setTimeout(() => void load(id), 40),
      );
    },
    [load],
  );
  const key = ids.join();
  useEffect(() => {
    for (const id of key.split(",").filter(Boolean)) void load(id);
  }, [key, load]);
  const watched = useRef(ids);
  watched.current = ids;
  const redial = useRef<() => void>(() => {});
  useEffect(() => {
    if (!credential || older) return;
    const over = new AbortController();
    let line = new AbortController();
    redial.current = () => line.abort();
    void (async () => {
      let wait = 500;
      while (!over.signal.aborted) {
        line = new AbortController();
        const signal = AbortSignal.any([line.signal, over.signal]);
        await follow(credential, signal, (name, { agentId, event }) => {
          wait = 500;
          if (name === "ready") {
            for (const id of watched.current) void load(id);
            return;
          }
          if (event.threadId) return;
          if (name === "message.created" && event.message && !event.message.meta.bodyCode)
            change(agentId, (chat) => merge(chat, event.message as never));
          if (name === "agent.tool")
            change(agentId, (chat) => {
              const tools = chat.tools.map((s) => ({ ...s, done: true }));
              if (event.tool) tools.push({ at: Date.now(), tool: event.tool, detail: event.detail, done: false });
              return { ...chat, tools: tools.slice(-30) };
            });
          else soon(agentId);
        }).catch(() => {});
        if (over.signal.aborted) return;
        if (!line.signal.aborted) {
          await new Promise((resolve) => setTimeout(resolve, wait));
          wait = Math.min(wait * 2, 15_000);
        }
      }
    })();
    return () => over.abort();
  }, [credential, older, load, soon, change]);

  const line = useRef(api);
  line.current = api;
  /** The messages that didn't go, by their names: each keeps all it takes to go again. */
  const failed = useRef(new Map<string, () => Promise<void>>());
  const again = useCallback((clientId: string) => {
    const go = failed.current.get(clientId);
    failed.current.delete(clientId);
    void go?.();
  }, []);
  /**
   * One request, to one agent or to several at once, each in their own conversation. It shows at once, with the page
   * it is about; `there` says what each agent calls each page's tab, once they are on it, and the page as it reads it.
   * `begins`: the server settled what of it is this agent's.
   */
  const send = useCallback(
    (
      to: string[],
      body: string,
      about: PageRef[],
      there: (ids: string[]) => Promise<(id: string) => { tabs: (string | undefined)[]; seen?: string }>,
      begins: (id: string, piece: Piece) => void,
      { files = [], ...extra }: { steer?: "now"; draft?: boolean; files?: File[] } = {},
    ) => {
      const request = crypto.randomUUID();
      const team = to.length > 1 ? to : undefined;
      const names = files.map((file, n) => ({ id: `${request}-${n}`, title: nameOf(file) }));
      const all = there(to);
      const done = Promise.all(
        to.map(async (id, i) => {
          const clientId = team ? `${request}:${i}` : request;
          const attachments: string[] = [];
          const post = async (on: typeof all) => {
            const draft: ChatMessage = {
              id: clientId,
              author: { type: "person", id: null },
              body,
              clientId,
              createdAt: new Date().toISOString(),
              meta: {
                pages: about,
                ...(team ? { team: team.map((other) => ({ id: other })) } : {}),
                ...(names.length ? { artifacts: names } : {}),
                ...(extra.draft ? { draft: true } : {}),
              },
              sending: "now",
            };
            let first = false;
            change(id, (chat) => {
              first = !chat.channelId;
              return { ...merge(chat, draft), since: Date.now(), tools: [], unanswered: null };
            });
            try {
              const api = line.current;
              if (!api) throw new Problem("offline");
              const { tabs, seen } = (await on)(id);
              const pages = about.map((page, n) => ({ ...page, tab: tabs[n] }));
              // Each conversation has its own copy, as a file attached in the app does. What is up stays up.
              for (const file of files.slice(attachments.length))
                attachments.push((await api.file(id, await encoded(file))).id);
              const more = attachments.length ? { attachments } : {};
              const sent = await api.say(id, { body, clientId, pages, team, seen, ...more, ...extra });
              if (sent.meta.own) begins(id, sent.meta.own);
              change(id, (chat) => merge(chat, sent));
              // A first message makes the conversation, which the open connection doesn't know.
              if (first) redial.current();
            } catch (error) {
              const issue = error instanceof Problem ? error.issue : "offline";
              failed.current.set(clientId, () => post(there([id])));
              change(id, (chat) => merge(chat, { ...draft, sending: "failed", issue }));
            }
            soon(id);
          };
          await post(all);
        }),
      );
      return { id: request, done: done.then(() => {}) };
    },
    [change, soon],
  );
  const stop = useCallback(
    async (id: string) => {
      const run = workingRun(chats[id]);
      if (!run || !api) return;
      change(id, (chat) => ({ ...chat, runs: chat.runs.filter((r) => r !== run) }));
      void ask({ type: "quiet", agentId: id }).catch(() => {});
      await api.stop(id, run.runId).catch(() => {});
      soon(id);
    },
    [api, change, chats, soon],
  );
  const decide = useCallback(
    async (id: string, approvalId: string, decision: "approve" | "refuse", files: boolean) => {
      if (!api) return;
      try {
        await api.decide(id, approvalId, decision, files);
      } catch (error) {
        // Decided somewhere else or over by now, its card says that. Else it still waits, and says why it does.
        await load(id);
        throw error;
      }
      const status = decision === "approve" ? "approved" : "refused";
      change(id, (chat) => ({
        ...chat,
        approvals: chat.approvals.map((a) => (a.id === approvalId ? { ...a, status } : a)),
        since: Date.now(),
      }));
      soon(id);
    },
    [api, change, load, soon],
  );
  const read = useCallback((id: string) => void api?.read(id).catch(() => {}), [api]);
  const said = useRef(new Map<string, number>());
  /** They are writing to these: their computers get ready to answer. Not a word of it leaves the panel before Send. */
  const typing = useCallback(
    (to: string[]) => {
      for (const id of to) {
        if (Date.now() - (said.current.get(id) ?? 0) < TYPING_EVERY_MS) continue;
        said.current.set(id, Date.now());
        void api?.typing(id).catch(() => {});
      }
    },
    [api],
  );
  return { chats, older, send, again, stop, decide, read, typing };
}
