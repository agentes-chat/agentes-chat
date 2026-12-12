import type { BrowserAgent } from "@agenteschat/adapters/browser-device";
import { Avatar, Button, Icon, LogoMark, Menu, MenuItem, normalizeAppearance, useNow } from "@agenteschat/ui";
import { useEffect, useRef, useState } from "react";
import type { Controls } from "./panel";
import { allowedSite, currentTab, type Profile, type Prompt, type View } from "./protocol";
import { question, t } from "./words";

type Candidate = { tabId: number; origin: string };

/** activeTab is granted on the toolbar gesture. Re-read it when the person invokes the action on another page. */
function useCandidate(server: string) {
  const [tab, setTab] = useState<Candidate>();
  useEffect(() => {
    let request = 0;
    const read = () => {
      const seq = ++request;
      void currentTab()
        .catch(() => undefined)
        .then((value) => {
          if (request !== seq) return;
          const url = allowedSite(value?.url, server);
          const tabId = value?.id;
          setTab((prev) => {
            if (!value || value.pendingUrl || value.incognito || !url || tabId === undefined) return;
            if (prev?.tabId === tabId && prev.origin === url.origin) return prev;
            return { tabId, origin: url.origin };
          });
        });
    };
    chrome.tabs.onActivated.addListener(read);
    chrome.tabs.onUpdated.addListener(read);
    chrome.windows.onFocusChanged.addListener(read);
    chrome.runtime.onMessage.addListener(read);
    read();
    return () => {
      request++;
      chrome.tabs.onActivated.removeListener(read);
      chrome.tabs.onUpdated.removeListener(read);
      chrome.windows.onFocusChanged.removeListener(read);
      chrome.runtime.onMessage.removeListener(read);
    };
  }, [server]);
  return tab;
}

function AgentName({
  agents,
  agent,
  select,
}: {
  agents: BrowserAgent[];
  agent: BrowserAgent;
  select: (id: string) => void;
}) {
  const name = <bdi>{agent.name}</bdi>;
  if (agents.length === 1) return name;
  return (
    <Menu
      label={t("agent")}
      trigger={
        <Button variant="bare" className="agent-choice" aria-label={`${t("agent")} · ${agent.name}`}>
          {name}
          <Icon name="chevronDown" size={18} />
        </Button>
      }
    >
      {agents.map((a) => (
        <MenuItem
          key={a.id}
          leading={<Avatar kind="agent" size="sm" name={a.name} appearance={normalizeAppearance(a.appearance)} />}
          onSelect={() => select(a.id)}
        >
          {a.name}
        </MenuItem>
      ))}
    </Menu>
  );
}

export function Sharing({
  view,
  profile,
  agent,
  select,
  busy,
  run,
  openApp,
  settings,
}: {
  view: View;
  profile: Profile;
  agent: BrowserAgent;
  select: (id: string) => void;
  openApp: () => void;
  settings: () => void;
} & Controls) {
  const tab = useCandidate(view.server ?? "");
  const candidate = tab && !view.tabs.some((g) => g.tabId === tab.tabId) ? tab : undefined;
  const mine = view.tabs.filter((g) => g.agentId === agent.id);
  const only = mine.length === 1 ? mine[0] : undefined;
  return (
    <>
      <h1>
        <AgentName agents={profile.agents} agent={agent} select={select} />
      </h1>
      {candidate ? (
        <>
          <p className="site">
            <bdi>{new URL(candidate.origin).host}</bdi>
          </p>
          <p>
            {t("canRead")} {t("canChange")}
          </p>
          <div className="actions">
            <Button
              variant="primary"
              loading={busy}
              disabled={!view.online}
              onClick={() => void run({ type: "share", agentId: agent.id, ...candidate })}
            >
              {t("share")}
            </Button>
          </div>
        </>
      ) : mine.length ? (
        <>
          <p aria-live="polite">
            {t("shared")}{" "}
            {only ? (
              <>
                <strong>
                  <bdi>{new URL(only.origin).host}</bdi>
                </strong>{" "}
                {t("together")}
              </>
            ) : (
              <>
                {mine.length} {t("tabsShared")}
              </>
            )}
            <br />
            {t("askInApp")}
          </p>
          <div className="actions">
            <Button variant="primary" onClick={openApp}>
              {t("openApp")} <Icon name="external" size={16} />
            </Button>
            {only && view.tabs.length === 1 ? (
              <Button
                variant="ghost"
                size="sm"
                loading={busy}
                onClick={() => void run({ type: "unshare", handle: only.handle })}
              >
                {t("stop")}
              </Button>
            ) : (
              <Button variant="ghost" size="sm" onClick={settings}>
                {t("sharing")} ({view.tabs.length})
              </Button>
            )}
          </div>
        </>
      ) : (
        <>
          <p>
            {t("noTab")} <LogoMark size={18} label="agentes.chat" /> {t("toolbar")}
          </p>
          <div className="actions">
            <Button size="sm" icon="external" variant="ghost" onClick={openApp}>
              {t("openApp")}
            </Button>
          </div>
        </>
      )}
    </>
  );
}

/** The browser displays the exact value that will be sent. Escape direction overrides and control characters. */
function quote(value: string) {
  return JSON.stringify(value).replace(/[\u202a-\u202e\u2066-\u2069]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);
}

export function Approval({ prompt, agent, busy, run }: { prompt: Prompt; agent: BrowserAgent } & Controls) {
  const now = useNow(1000);
  const remaining = Math.max(0, Math.ceil((prompt.expiresAt - now) / 1000));
  const request = useRef<HTMLElement>(null);
  const [zoom, setZoom] = useState(false);
  useEffect(() => {
    request.current?.focus({ preventScroll: true });
    request.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const decision = (allow: boolean) =>
    void run({ type: "decide", id: prompt.id, allow }, allow ? prompt.destination : undefined);
  const { action, target, destination, origin } = prompt;
  if (action === "tabs" || action === "read" || action === "scroll") return null;
  const host = new URL(origin).host;
  return (
    <section ref={request} tabIndex={-1} className="request" aria-labelledby="question" aria-describedby="details">
      <p className="who">
        <bdi>{agent.name}</bdi>
      </p>
      <h1 id="question">{prompt.preview ? t("shareImage") : question(action, target)}</h1>
      <div id="details" className="details">
        {prompt.preview ? (
          <Button variant="bare" className="capture" aria-pressed={zoom} onClick={() => setZoom(!zoom)}>
            <img className="preview" src={prompt.preview} alt={t("preview")} />
          </Button>
        ) : prompt.value !== undefined ? (
          <div className="value" dir="auto">
            {quote(prompt.value)}
          </div>
        ) : null}
        {action !== "open" && <bdi className="site">{host}</bdi>}
        {destination && (
          <bdi className="destination" dir="ltr">
            {destination}
          </bdi>
        )}
        {destination && (
          <p>
            {t("canRead")} {t("canChange")}
          </p>
        )}
        {action === "screenshot" && !prompt.preview && <p>{t("captureHelp")}</p>}
      </div>
      <div className="decisions">
        <Button disabled={busy} onClick={() => decision(false)}>
          {t("deny")}
        </Button>
        <Button variant="primary" loading={busy} disabled={!remaining} onClick={() => decision(true)}>
          {t(prompt.preview ? "sendImage" : "approve")}
        </Button>
      </div>
      {remaining <= 30 && (
        <time aria-live="off" title={t("remaining")}>
          {t("remaining")} · {remaining} s
        </time>
      )}
    </section>
  );
}
