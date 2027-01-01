import { type ReconnectCause, reconnectCause, useReconnectCause } from "@agenteschat/client";
import { Button, Icon } from "@agenteschat/ui";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { browserOffline } from "@/chat/offline";
import { useConnectionStatus, useRealtimeConnection } from "@/realtime/context";

const ICON = { device: "globe", server: "cloud", signedOut: "lock" } as const satisfies Record<ReconnectCause, string>;

/**
 * The room the page gives the band at its top (layout.css), as tall as its words need, and `data-reconnecting`, by
 * which the desktop app's title bar is the band (desktop.css). The status bar over an installed app is the system's,
 * which takes the page's first `theme-color`: the band's while it shows.
 */
function keepRoom(band: HTMLDivElement | null) {
  if (!band) return;
  const { documentElement, head } = band.ownerDocument;
  const statusBar = Object.assign(band.ownerDocument.createElement("meta"), {
    name: "theme-color",
    content: getComputedStyle(band).backgroundColor,
  });
  head.prepend(statusBar);
  documentElement.dataset.reconnecting = "";
  const measure = () => documentElement.style.setProperty("--reconnect-room", `${band.clientHeight}px`);
  measure();
  const watch = new ResizeObserver(measure);
  watch.observe(band);
  return () => {
    watch.disconnect();
    statusBar.remove();
    delete documentElement.dataset.reconnecting;
    documentElement.style.removeProperty("--reconnect-room");
  };
}

/**
 * A dropped live connection, said late and calmly: nothing for its first two minutes (it retries by itself), then a
 * band across the window's top with why (no internet here, the server not answering, signed out) and one way out. It
 * leaves once it reconnects. In <body>: a side pane, the drawer and a view over the whole window make the page inert,
 * never the band.
 */
export function ReconnectBand() {
  const { t } = useTranslation();
  const api = useApi();
  const connection = useRealtimeConnection();
  const status = useConnectionStatus();
  const navigate = useNavigate();
  const here = useRouterState({ select: (s) => s.location.href });
  const { cause, recheck } = useReconnectCause(status, () => reconnectCause(browserOffline(), () => api.account.me()));
  if (!cause) return null;
  const action =
    cause === "signedOut"
      ? { label: t("reconnect.signIn"), run: () => void navigate({ to: "/login", search: { redirect: here } }) }
      : {
          label: t("reconnect.retry"),
          run: () => {
            connection?.checkAlive();
            recheck();
          },
        };
  return createPortal(
    <div ref={keepRoom} className="reconnect-band" role="status">
      <span className="reconnect-band__text ac-iconline">
        <Icon name={ICON[cause]} size={16} />
        <span>{t(`reconnect.${cause}`)}</span>
      </span>
      <Button
        variant="link"
        className="reconnect-band__out"
        // No press outside an open dialog, which would close it.
        onPointerDown={(e) => e.stopPropagation()}
        onClick={action.run}
      >
        {action.label}
      </Button>
    </div>,
    document.body,
  );
}
