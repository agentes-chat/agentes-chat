import { isolatedPage } from "@agenteschat/client/lib/isolated-page";
import { STORAGE_STANDINS } from "@agenteschat/client/lib/page-text";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { PageFrame } from "@/components/PageFrame";

/**
 * Runs first inside the page, after the in-memory stand-ins for its storage.
 * It tells us the page started and passes on its errors, as plain text. Its style gives the page
 * our scrollbars (the kit's, in `packages/ui` components.css) in a grey that
 * reads on any page's colours. The track takes its element's background: Chrome
 * styles the page's own scrollbar from its `<body>`, and a clear one would show
 * the frame's white beside a dark page. The page's own rules come after it and win.
 */
const SHIM = `${STORAGE_STANDINS}<script>(function(){
function post(m){try{parent.postMessage(m,"*")}catch(_){}}
window.addEventListener("error",function(e){post({agentesHtml:"error",message:String(e&&e.message||"").slice(0,300)})});
post({agentesHtml:"ready"});
})();</script><style>@media (hover:hover) and (pointer:fine){
::-webkit-scrollbar{width:8px;height:8px}
::-webkit-scrollbar-track,::-webkit-scrollbar-corner{background-color:inherit}
::-webkit-scrollbar-button{display:none}
::-webkit-scrollbar-thumb{border:2px solid transparent;border-radius:999px;background:rgba(128,128,128,.4) padding-box}
::-webkit-scrollbar-thumb:hover,::-webkit-scrollbar-thumb:active{border-width:1px;background-color:rgba(128,128,128,.65)}
@supports not selector(::-webkit-scrollbar){*{scrollbar-width:thin;scrollbar-color:rgba(128,128,128,.4) transparent}}
}</style>`;

/** The page behind its policy, with the shim first (and `extra`, a script of the viewer's own, after it). */
export function withShim(html: string, extra = ""): string {
  return isolatedPage(html, SHIM + extra);
}

/**
 * Agent-made HTML, isolated (ADR 0019): drawn in the sealed frame, behind a policy that cuts it off from the network
 * (`isolatedPage`), with an opaque origin: no cookies, storage or DOM of ours. Never inlined into our DOM.
 */
export function HtmlFrame({
  html,
  title,
  className,
  thumbnail = false,
}: {
  html: string;
  title: string;
  className?: string;
  /** A small non-interactive picture of the page (message cards): no notes, no scrollbar, out of the tab order. */
  thumbnail?: boolean;
}) {
  const { t } = useTranslation();
  const frame = useRef<HTMLIFrameElement>(null);
  const [error, setError] = useState<string | null>(null);
  const page = useMemo(() => withShim(html), [html]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const m = e.data as { agentesHtml?: unknown; message?: unknown } | null;
      if (m?.agentesHtml === "error" && typeof m.message === "string") setError(m.message.slice(0, 300));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  return (
    <>
      <PageFrame
        ref={frame}
        page={page}
        className={className ?? "artifact-html"}
        title={title}
        still={thumbnail}
        onBlank={() => setError(null)}
      />
      {error && !thumbnail && <p className="small muted">{t("artifacts.htmlError", { message: error })}</p>}
    </>
  );
}

/** A page in the viewer, on its own with no note above it: an agent's page or an HTML file (ADR 0019). */
export function PageView({ html, title }: { html: string; title: string }) {
  const { t } = useTranslation();
  return (
    <div className="stack-4" style={{ gap: 8, height: "100%" }}>
      <HtmlFrame html={html} title={t("artifacts.htmlFrame", { title })} />
    </div>
  );
}
