import type { BrowserAgent, PageRef } from "@agenteschat/adapters/browser-device";
import {
  Avatar,
  AvatarStack,
  agentGradient,
  Button,
  CloseButton,
  Composer,
  Icon,
  type IconName,
  Menu,
  MenuItem,
  MenuSeparator,
  Message,
  MessageLookContext,
  MessageText,
  MoreMenu,
  normalizeAppearance,
  PixelSpinner,
} from "@agenteschat/ui";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BrowserSky } from "./BrowserSky";
import { type Chat, type ChatApproval, type ChatMessage, requestOf, useChats, waitsFor, workingRun } from "./chat";
import { Knows, useKnows } from "./Knows";
import type { Controls } from "./panel";
import type { Activity, Credential, Profile, SharedTab, View } from "./protocol";
import { Approval } from "./Sharing";
import { Text } from "./Text";
import { usePage } from "./usePage";
import { doing, t, together } from "./words";

const look = (agent: BrowserAgent) => normalizeAppearance(agent.appearance);
const colorOf = (agent: BrowserAgent) => look(agent).color ?? "sky";
/** What was said this long ago is behind the person: the panel opens on the page in front, and the rest is one press away. */
const RECENT_MS = 30 * 60_000;

function Face({ agent, size = "md", state }: { agent: BrowserAgent; size?: "sm" | "md" | "xl"; state?: "thinking" }) {
  return <Avatar kind="agent" size={size} name={agent.name} appearance={look(agent)} state={state} />;
}

/** A page as a chip: on the composer, and on the message it went with. */
function PageChip({ page, icon, onRemove }: { page: PageRef; icon?: string; onRemove?: () => void }) {
  const [broken, setBroken] = useState(false);
  const words = page.element?.label ?? page.selection?.replace(/\s+/g, " ");
  const mark: IconName = page.element ? "pointer" : page.selection ? "quote" : "globe";
  return (
    <span className="page-chip" data-solo={onRemove ? undefined : ""}>
      {icon && !broken && !words ? (
        <img src={icon} alt="" width={16} height={16} referrerPolicy="no-referrer" onError={() => setBroken(true)} />
      ) : (
        <Icon name={mark} size={16} />
      )}
      <bdi title={page.url}>{words ?? page.title}</bdi>
      {onRemove && <CloseButton label={t("withoutPage")} onClick={onRemove} />}
    </span>
  );
}

type Line = { key: string; at: number; text: string; state: Activity["state"] };
/** What the agent did since the turn began: control by control in the browser, and its other tools by name. */
function linesOf(agentId: string, chat: Chat | undefined, recent: Activity[]): Line[] {
  const from = chat?.since ?? Number.POSITIVE_INFINITY;
  const browser = recent
    .filter((s) => s.agentId === agentId && s.at >= from)
    .map((s) => ({ key: `b${s.id}`, at: s.at, text: doing(s.action, s.state, s.target), state: s.state }));
  const tools = (chat?.tools ?? [])
    .filter((s) => s.tool !== "personal_browser")
    .map((s) => ({
      key: `t${s.at}`,
      at: s.at,
      text: doing(s.tool, s.done ? "done" : "working", s.detail),
      state: s.done ? ("done" as const) : ("working" as const),
    }));
  return [...browser, ...tools].sort((a, b) => a.at - b.at);
}

function StepMark({ state }: { state: Line["state"] }) {
  if (state === "working") return <PixelSpinner size={14} />;
  if (state === "asked") return <Icon name="waiting" size={18} />;
  return <Icon name={state === "done" ? "check" : "alert"} size={18} tone={state === "done" ? "ok" : "danger"} />;
}

/** One agent's work as it happens: the last things it did, then what it does now. */
function Steps({ lines, working }: { lines: Line[]; working: boolean }) {
  const shown = lines.slice(-6);
  const now = shown.at(-1)?.state === "working";
  return (
    <ol className="steps" aria-live="polite">
      {shown.map((line) => (
        <li key={line.key} data-now={line.state === "working" || undefined}>
          <StepMark state={line.state} />
          <span>{line.text}</span>
        </li>
      ))}
      {working && !now && (
        <li key="now" data-now>
          <StepMark state="working" />
          <span>{t(shown.length ? "goingOn" : "thinking")}</span>
        </li>
      )}
    </ol>
  );
}

/** What the agent stopped for, decided here as in the app. Decided, it is one line. */
function Card({ ask, decide }: { ask: ChatApproval; decide: (decision: "approve" | "refuse") => void }) {
  const { email, status, why } = ask;
  const { site, link, value } = ask.params.snapshot ?? {};
  if (status !== "pending")
    return (
      <p className="decided">
        <Icon
          name={status === "approved" ? "check" : "close"}
          size={16}
          tone={status === "approved" ? "ok" : undefined}
        />
        <span>
          {ask.words.replace(/\?.*$/, "")} · {t(status)}
        </span>
      </p>
    );
  return (
    <section className="card" aria-label={ask.words}>
      <h2>{ask.words}</h2>
      {email && (
        <div className="inset">
          <p className="to">
            {t("to")} <b>{email.to.join(", ")}</b>
          </p>
          <p className="to">
            {t("subject")} <b>{email.subject}</b>
          </p>
          <div className="mail">
            <Text>{email.body}</Text>
          </div>
        </div>
      )}
      {(link || value || site) && (
        <p className="where">
          {value && <b dir="auto">{value}</b>}
          <bdi>{(link ?? site ?? "").replace(/^https?:\/\//, "")}</bdi>
        </p>
      )}
      {why && <p>{why}</p>}
      {ask.canDecide && (
        <div className="choices">
          <Button onClick={() => decide("refuse")}>{t("refuse")}</Button>
          <Button variant="primary" onClick={() => decide("approve")}>
            {t(email ? "sendMail" : "approve")}
          </Button>
        </div>
      )}
    </section>
  );
}

const pagesOf = (message: ChatMessage) => message.meta.pages ?? [];
const isMine = (message: ChatMessage) => message.author.type === "person";

/** `before`: what the person said last. The page it was about isn't named again while they stay on it. */
function Mine({ message, before }: { message: ChatMessage; before?: ChatMessage }) {
  const same = before && pagesOf(before).at(-1)?.url;
  return (
    <Message own run="solo" author={t("you")} time="" className="mine">
      <MessageText>
        {pagesOf(message)
          .filter((page) => page.selection || page.url !== same)
          .map((page) => (
            <PageChip key={page.url + (page.selection ?? "")} page={page} />
          ))}
        {message.body}
      </MessageText>
      {message.sending === "failed" && <p className="unsent">{t("unsent")}</p>}
    </Message>
  );
}

type Talk = {
  agents: BrowserAgent[];
  chats: Record<string, Chat>;
  view: View;
  decide: (id: string, approvalId: string, decision: "approve" | "refuse") => void;
};

/** One agent: its conversation as the app shows it. */
function One({ agent, talk, messages }: { agent: BrowserAgent; talk: Talk; messages: ChatMessage[] }) {
  const chat = talk.chats[agent.id];
  const working = !!workingRun(chat) || messages.some((m) => m.sending === "now");
  return (
    <>
      {messages.map((message, i) => {
        if (isMine(message))
          return (
            <Mine
              key={message.clientId ?? message.id}
              message={message}
              before={messages.slice(0, i).findLast(isMine)}
            />
          );
        const asks = chat?.approvals.filter((a) => a.messageId === message.id) ?? [];
        if (asks.length)
          return asks.map((ask) => (
            <Card key={ask.id} ask={ask} decide={(decision) => talk.decide(agent.id, ask.id, decision)} />
          ));
        if (!message.body.trim()) return null;
        return (
          <Message key={message.id} agent run="solo" author={agent.name} time="">
            <MessageText>
              <Text>{message.body}</Text>
            </MessageText>
          </Message>
        );
      })}
      {working && <Steps lines={linesOf(agent.id, chat, talk.view.recent)} working />}
    </>
  );
}

/** Several agents on the same request: the request once, then each one's part, side by side as it happens. */
function Team({ talk, since }: { talk: Talk; since: number }) {
  const { agents, chats, view } = talk;
  const asks = new Map<string, ChatMessage>();
  for (const agent of agents)
    for (const message of chats[agent.id]?.messages ?? [])
      if (isMine(message) && Date.parse(message.createdAt) >= since && !asks.has(requestOf(message)))
        asks.set(requestOf(message), message);
  const turns = [...asks].sort(([, a], [, b]) => a.createdAt.localeCompare(b.createdAt));
  return turns.map(([key, ask], i) => {
    const last = i === turns.length - 1;
    return (
      <div key={key} className="turn">
        <Mine message={ask} before={turns[i - 1]?.[1]} />
        <ul className="team">
          {agents.map((agent) => {
            const chat = chats[agent.id];
            const mine = chat?.messages ?? [];
            const at = mine.findIndex((m) => requestOf(m) === key);
            if (at < 0) return null;
            const next = mine.findIndex((m, n) => n > at && isMine(m));
            const said = mine.slice(at + 1, next < 0 ? undefined : next);
            const working = last && (!!workingRun(chat) || mine.at(-1)?.sending === "now");
            const line = linesOf(agent.id, chat, view.recent).at(-1);
            // What it did last gives way to what it says of it.
            const doingNow = working && (!said.length || line?.state === "working");
            return (
              <li key={agent.id}>
                <Face agent={agent} state={working ? "thinking" : undefined} />
                <div>
                  <b>{agent.name}</b>
                  {doingNow && (
                    <p className="now" aria-live="polite">
                      {line?.text ?? t("thinking")}
                    </p>
                  )}
                  {said.map((message) => {
                    const cards = chat?.approvals.filter((a) => a.messageId === message.id) ?? [];
                    if (cards.length)
                      return cards.map((card) => (
                        <Card key={card.id} ask={card} decide={(d) => talk.decide(agent.id, card.id, d)} />
                      ));
                    return (
                      message.body.trim() && (
                        <div key={message.id} className="said">
                          <Text>{message.body}</Text>
                        </div>
                      )
                    );
                  })}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    );
  });
}

/** With no page in front and nothing said: who is in this browser now. */
function Now({ agents, view, watch }: { agents: BrowserAgent[]; view: View; watch: (tab: SharedTab) => void }) {
  const here = agents.flatMap((agent) => {
    const tab = view.tabs.findLast((g) => g.agentId === agent.id);
    const last = view.recent.findLast((s) => s.agentId === agent.id);
    return tab ? [{ agent, tab, last }] : [];
  });
  if (!here.length) return null;
  return (
    <div className="group">
      <h2>{t("inBrowser")}</h2>
      <ul className="rows">
        {here.map(({ agent, tab, last }) => (
          <li key={agent.id}>
            <button type="button" onClick={() => watch(tab)}>
              <Face agent={agent} size="md" state={last?.state === "working" ? "thinking" : undefined} />
              <span>
                <b>{agent.name}</b>
                <small>{last ? doing(last.action, last.state, last.target) : <bdi>{tab.title}</bdi>}</small>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ChatPanel({
  credential,
  view,
  profile,
  busy,
  run,
  settings,
  openApp,
  fallback,
}: Controls & {
  credential?: Credential;
  view: View;
  profile: Profile;
  settings: () => void;
  openApp: (agentId: string) => void;
  /** The server has no conversation for the panel yet. */
  fallback: ReactNode;
}) {
  const { agents } = profile;
  const [picked, setPicked] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [away, setAway] = useState<string>();
  /** Shows what was said from here on. Null: from the last half hour. */
  const [since, setSince] = useState<number | null>(null);
  const opened = useRef(Date.now());
  const page = usePage(view.server ?? "");
  const field = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const chosen = picked.flatMap((id) => agents.find((a) => a.id === id) ?? []);
  const onTab = view.tabs.filter((g) => g.tabId === page?.tabId);
  const first = chosen[0] ?? agents.find((a) => a.id === onTab[0]?.agentId) ?? agents[0];
  const to = chosen.length ? chosen : first ? [first] : [];
  const { chats, older, send, stop, decide, read } = useChats(
    credential,
    to.map((a) => a.id),
  );
  const known = useKnows(credential, page);
  useEffect(() => {
    void chrome.storage.local
      .get<{ picked?: string[] }>("picked")
      .then(({ picked: last }) => Array.isArray(last) && setPicked((now) => (now.length ? now : last)));
  }, []);
  const pick = (ids: string[]) => {
    setPicked(ids);
    void chrome.storage.local.set({ picked: ids });
    requestAnimationFrame(() => field.current?.focus());
  };
  const from = since ?? opened.current - RECENT_MS;
  const only = to.length === 1 ? to[0] : undefined;
  const chat = only && chats[only.id];
  const messages = useMemo(() => {
    const all = (chat?.messages ?? []).filter((m) => !m.threadId);
    const live = all.some((m) => m.sending) || !!workingRun(chat) || !!waitsFor(chat);
    const start = all.findIndex((m) => Date.parse(m.createdAt) >= from);
    // Work still going shows with the request that began it, however long ago that was.
    const ask = live && since === null ? all.findLastIndex(isMine) : -1;
    const at = start < 0 ? ask : ask < 0 ? start : Math.min(start, ask);
    return at < 0 ? [] : all.slice(at);
  }, [chat, from, since]);
  const teamAt = Math.max(from, 0);
  const said = only
    ? messages.length > 0
    : to.some((a) => chats[a.id]?.messages.some((m) => isMine(m) && Date.parse(m.createdAt) >= teamAt));
  const before = (chat?.messages.length ?? 0) > messages.length;
  const working = to.filter((a) => workingRun(chats[a.id]));
  const waiting = to.find((a) => waitsFor(chats[a.id]));

  // The last thing said or done stays in view, unless the person scrolled up to read.
  const pinned = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: every change of these can grow the list.
  useLayoutEffect(() => {
    const el = log.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [chats, view.recent, view.prompt, picked]);
  const latest = chat?.messages.at(-1)?.id;
  useEffect(() => {
    if (only && latest && document.hasFocus()) read(only.id);
  }, [only, latest, read]);

  if (older || !first) return fallback;
  const about = page && away !== page.key ? page : undefined;
  const talk: Talk = { agents: to, chats, view, decide: (...args) => void decide(...args) };

  const say = async (body: string, interrupt = false) => {
    if (!body.trim()) return;
    setText("");
    pinned.current = true;
    setSince((now) => (said ? now : Date.now() - 5_000));
    const ids = to.map((a) => a.id);
    const onIt = async () => {
      let { tabs } = view;
      const missing = about && ids.filter((id) => !tabs.some((g) => g.tabId === about.tabId && g.agentId === id));
      if (about && missing?.length)
        tabs =
          (await run({ type: "share", agentIds: missing, tabId: about.tabId, origin: about.origin }))?.tabs ?? tabs;
      return (id: string) => tabs.find((g) => g.tabId === about?.tabId && g.agentId === id)?.handle;
    };
    const pages: PageRef[] = about
      ? [{ url: about.url, title: about.title, ...(about.selection ? { selection: about.selection } : {}) }]
      : [];
    await send(ids, body.trim(), pages, onIt(), interrupt ? { steer: "now" } : {});
  };

  const status = view.profile?.paused
    ? t("paused")
    : waiting || view.prompt
      ? t("asked")
      : working.length > 1
        ? together(working.length)
        : working.length
          ? t(working.some((a) => onTab.some((g) => g.agentId === a.id)) ? "workingHere" : "atWork")
          : only
            ? only.role
            : together(0);
  const [main, ...rest] = to;
  const name = !main
    ? ""
    : rest.length > 1
      ? `${main.name} +${rest.length}`
      : [main, ...rest].map((a) => a.name).join(", ");
  const ideas: { icon: IconName; text: string }[] = page
    ? [
        { icon: "document", text: t("summarize") },
        ...(page.fields > 2
          ? [{ icon: "edit" as const, text: t("fillForm") }]
          : [{ icon: "issue" as const, text: t("findTasks") }]),
      ]
    : [];
  const hue = main ? colorOf(main) : "sky";
  return (
    <div className="chat">
      <header>
        <Menu
          label={t("agent")}
          trigger={
            <Button variant="bare" className="who" aria-label={`${t("agent")} · ${name}`}>
              {rest.length ? (
                <AvatarStack>
                  {to.slice(0, 3).map((a) => (
                    <Face key={a.id} agent={a} size="sm" />
                  ))}
                </AvatarStack>
              ) : (
                main && <Face agent={main} state={working.length ? "thinking" : undefined} />
              )}
              <span>
                <b>
                  <bdi>{name}</bdi>
                  {agents.length > 1 && <Icon name="chevronDown" size={16} />}
                </b>
                {status && <small aria-live="polite">{status}</small>}
              </span>
            </Button>
          }
        >
          {agents.length > 1 && (
            <>
              <MenuItem icon="members" onSelect={() => pick(agents.map((a) => a.id))}>
                {t("everyone")}
              </MenuItem>
              <MenuSeparator />
            </>
          )}
          {agents.map((a) => (
            <MenuItem key={a.id} leading={<Face agent={a} size="sm" />} onSelect={() => pick([a.id])}>
              {a.name}
            </MenuItem>
          ))}
        </Menu>
        <Button
          variant="ghost"
          icon="edit"
          iconOnly
          aria-label={t("fresh")}
          title={t("fresh")}
          disabled={!said}
          onClick={() => {
            setSince(Date.now());
            field.current?.focus();
          }}
        />
        <MoreMenu label={t("more")}>
          <MenuItem icon="external" onSelect={() => openApp(first.id)}>
            {t("chat")}
          </MenuItem>
          {onTab.length > 0 && (
            <MenuItem
              icon="close"
              onSelect={() => void Promise.all(onTab.map((g) => run({ type: "unshare", handle: g.handle })))}
            >
              {t("leaveTab")}
            </MenuItem>
          )}
          {!profile.paused && (
            <MenuItem icon="pause" onSelect={() => void run({ type: "pause", paused: true })}>
              {t("pauseAll")}
            </MenuItem>
          )}
          <MenuItem icon="settings" onSelect={settings}>
            {t("settings")}
          </MenuItem>
        </MoreMenu>
      </header>
      <div
        ref={log}
        className="log"
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
      >
        <MessageLookContext.Provider
          value={{ style: "bubbles", tone: "light", mine: agentGradient(hue)[1], names: false, faces: false }}
        >
          {before && only && since !== 0 && (
            <Button variant="ghost" size="sm" className="before" onClick={() => setSince(0)}>
              {t("before")}
            </Button>
          )}
          {said ? (
            only ? (
              <One agent={only} talk={talk} messages={messages} />
            ) : (
              <Team talk={talk} since={teamAt} />
            )
          ) : page ? (
            <>
              {!!known?.length && <Knows items={known} server={view.server ?? ""} />}
              <div className="ideas">
                {ideas.map((idea) => (
                  <Button key={idea.text} icon={idea.icon} disabled={busy} onClick={() => void say(idea.text)}>
                    {idea.text}
                  </Button>
                ))}
              </div>
            </>
          ) : (
            <Hello agent={first}>
              <Now agents={agents} view={view} watch={(tab) => void run({ type: "watch", handle: tab.handle })} />
            </Hello>
          )}
          {view.prompt && (
            <Approval
              prompt={view.prompt}
              agent={agents.find((a) => a.id === view.prompt?.agentId) ?? first}
              activeId={page?.tabId}
              run={run}
              busy={busy}
            />
          )}
        </MessageLookContext.Provider>
      </div>
      {profile.paused ? (
        <div className="paused">
          <span>
            <b>{t("inControl")}</b>
            <small>{t("manual")}</small>
          </span>
          <Button variant="primary" loading={busy} onClick={() => void run({ type: "pause", paused: false })}>
            {t("resume")}
          </Button>
        </div>
      ) : (
        <Composer
          textareaRef={field}
          value={text}
          onChange={setText}
          onSend={(body, opts) => void say(body, opts?.interrupt)}
          label={`${t("ask")} ${name}`}
          placeholder={working.length ? t("steer") : waiting ? t("askChange") : `${t("ask")} ${name}`}
          sendLabel={t("send")}
          pills={
            about || rest.length ? (
              <>
                {about && <PageChip page={about} icon={about.icon} onRemove={() => setAway(about.key)} />}
                {to.length > 3 && (
                  <span className="page-chip">
                    <Icon name="members" size={16} />
                    <bdi>{`${to.length} ${t("agents").toLowerCase()}`}</bdi>
                    <CloseButton label={t("onlyOne")} onClick={() => pick(to.slice(0, 1).map((a) => a.id))} />
                  </span>
                )}
                {rest.length > 0 &&
                  to.length <= 3 &&
                  to.map((a) => (
                    <span key={a.id} className="page-chip">
                      <Face agent={a} size="sm" />
                      <bdi>{a.name}</bdi>
                      <CloseButton
                        label={`${t("without")} ${a.name}`}
                        onClick={() => pick(to.filter((x) => x !== a).map((x) => x.id))}
                      />
                    </span>
                  ))}
              </>
            ) : undefined
          }
          add={{ button: t("add"), mention: agents.length > 1 ? t("callAgent") : undefined }}
          mentions={
            agents.length > 1
              ? {
                  listLabel: t("agents"),
                  search: (query) =>
                    agents
                      .filter((a) => !to.includes(a) && a.name.toLowerCase().includes(query.toLowerCase()))
                      .map((a) => ({
                        key: a.id,
                        insert: a.name.replace(/\s+/g, ""),
                        label: a.name,
                        description: a.role || undefined,
                        leading: <Face agent={a} size="sm" />,
                      })),
                  onPick: (item) => {
                    // The agent goes on the request as a chip: the words stay the request alone.
                    setText((now) => now.replace(new RegExp(`@${item.insert}\\s?`), ""));
                    pick([...to.map((a) => a.id), item.key]);
                  },
                }
              : undefined
          }
          agentBusy={working.length > 0}
          keepsEsc={working.length > 0}
          working={
            working.length
              ? {
                  stopLabel: working.length > 1 ? t("stopAll") : `${t("stopOne")} ${working[0]?.name}`,
                  onStop: () => void Promise.all(working.map((a) => stop(a.id))),
                }
              : null
          }
        />
      )}
    </div>
  );
}

function Hello({ agent, children }: { agent: BrowserAgent; children: ReactNode }) {
  const copy = useRef<HTMLDivElement>(null);
  return (
    <div className="hello">
      <BrowserSky copy={copy} color={colorOf(agent)} paused={false} stage={agent.id} />
      <div className="portrait" data-gaze="">
        <Face agent={agent} size="xl" />
      </div>
      <h1 ref={copy}>{t("hello")}</h1>
      {children}
    </div>
  );
}
