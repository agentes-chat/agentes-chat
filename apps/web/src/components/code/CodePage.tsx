import { ResizeHandle } from "@agenteschat/ui";
import { type CSSProperties, type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { usePageRoom } from "@/components/live/room";
import { usePageTitle } from "@/lib/page-title";
import { CodeList } from "./CodeList";
import { useCodeListWidth } from "./layout";
import { useCodeKeys } from "./shortcuts";
import "./code.css";

/**
 * The room a session needs beside the list: its conversation and its panel at a comfortable width each. Under it, the
 * app's sidebar folds to its rail, as beside a live file's conversation.
 */
const SESSION_ROOM_MIN = 860;

/**
 * The Code page (ADR 0215): the list of the sessions I take part in, and beside it an existing session.
 * Surfaces on the app's background; the gutter after the list drags its width. A session squeezed by the window folds
 * the app's sidebar until the room comes back (`usePageRoom`).
 */
export function CodePage({ activeId, children }: { activeId: string | null; children?: ReactNode }) {
  const { t } = useTranslation();
  usePageTitle(activeId ? null : [t("codeSessions.title")]);
  // Kept per person and workspace; the page's other windows follow it (ADR 0215).
  const list = useCodeListWidth();
  const [main, setMain] = useState<HTMLElement | null>(null);
  useCodeKeys();
  usePageRoom(main, activeId !== null, SESSION_ROOM_MIN);
  if (!activeId)
    return (
      <main className="shell__main shell__main--chat code-page">
        <CodeList activeId={null} />
      </main>
    );
  return (
    <main className="shell__main shell__main--chat code-page">
      <div className="code" style={{ "--code-list": `${list.size}px` } as CSSProperties}>
        <CodeList activeId={activeId} />
        <ResizeHandle
          axis="x"
          variant="gutter"
          className="code-gutter"
          value={list.size}
          min={list.min}
          max={list.max}
          onResize={list.set}
          onCommit={list.commit}
          onReset={list.reset}
          label={t("codeSessions.list.resize")}
        />
        <section className="code-main" ref={setMain}>
          {children}
        </section>
      </div>
    </main>
  );
}
