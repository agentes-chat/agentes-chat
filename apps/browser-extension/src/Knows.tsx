import { Icon, type IconName } from "@agenteschat/ui";
import { useEffect, useRef, useState } from "react";
import { deviceApi } from "./link";
import { usePref } from "./prefs";
import type { Credential } from "./protocol";
import type { OpenPage } from "./usePage";
import { byline, t } from "./words";

/** One thing the workspace already has about the page in front, as the server says it (`teamKnows` in the engine). */
export interface Known {
  kind: "message" | "issue" | "file" | "wiki";
  id: string;
  title: string;
  by: string | null;
  mine: boolean;
  channel: string | null;
  at: string;
  due: string | null;
  path: string;
}
const ICONS: Record<Known["kind"], IconName> = { message: "message", issue: "issue", file: "document", wiki: "book" };
/** Going over tabs quickly asks for none of the ones passed by. */
const SETTLE_MS = 250;

/** "The team already knows" (ADR 0335 §3): asked once for a page while the panel is open on it. */
export function useKnows(credential: Credential | undefined, page: OpenPage | undefined) {
  const [on] = usePref("knows");
  const [seen, setSeen] = useState<Record<string, Known[]>>({});
  const asked = useRef(new Set<string>());
  const key = on && page ? page.key : undefined;
  const url = page?.url;
  // "(3) Inbox" and "(4) Inbox" are one page. A page that names itself late is asked about again, by that name.
  const title = page?.title.replace(/^\(\d+\+?\)\s*/, "");
  useEffect(() => {
    const ask = `${key} ${title}`;
    if (!key || !credential || !url || asked.current.has(ask)) return;
    const life = new AbortController();
    const timer = setTimeout(() => {
      asked.current.add(ask);
      void deviceApi(credential, life.signal)
        .page({ url, title: title ?? "" })
        .then(({ items }) => setSeen((all) => ({ ...all, [key]: items })))
        // An older server, or no connection: the panel is the same without the list.
        .catch(() => {});
    }, SETTLE_MS);
    return () => {
      clearTimeout(timer);
      life.abort();
    };
  }, [key, url, title, credential]);
  return key ? seen[key] : undefined;
}

export function Knows({ items, server }: { items: Known[]; server: string }) {
  return (
    <div className="group">
      <h2>{t("teamKnows")}</h2>
      <ul className="rows">
        {items.map((item) => (
          <li key={item.id}>
            <button type="button" onClick={() => void chrome.tabs.create({ url: new URL(item.path, server).href })}>
              <span className="plate">
                <Icon name={item.kind === "message" && item.channel ? "channel" : ICONS[item.kind]} />
              </span>
              <span>
                <b>
                  <bdi>{item.title}</bdi>
                </b>
                <small>{byline(item)}</small>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
