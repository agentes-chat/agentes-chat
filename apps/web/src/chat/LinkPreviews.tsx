import { useLinkPreview, useRefreshLinkPreview } from "@agenteschat/client";
import { previewLinks, previewThumbnailPath } from "@agenteschat/client/lib/preview-links";
import { siteName } from "@agenteschat/client/lib/sites";
import { githubRef } from "@agenteschat/live/github";
import { Button } from "@agenteschat/ui";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { SiteIcon } from "@/components/browser/SiteIcon";
import { useOrgIfAny } from "@/components/org-context";
import { copyText } from "@/lib/context-menu";
import { ownOrigins } from "@/lib/public-origin";
import "../components/browser/browser.css";

/** The host of an address (`https://www.tiktok.com/@a` → `www.tiktok.com`), or null. */
const hostOf = (href: string) => /^https:\/\/([^/?#:@]+)/i.exec(href)?.[1]?.toLowerCase() ?? null;

/**
 * The cards of the links in a message's words (`previewLinks`: its first three https addresses, never one of this
 * server), each the page's own words as the server read them (`useLinkPreview`, ADR 0278): its site with its icon, its
 * title, a line or two of what it is and its picture. A link the server can't read, or one an agent made up, shows no
 * card (its words still link it).
 */
export function LinkPreviews({ body, messageId }: { body: string; messageId: string }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState<string | null>(null);
  const all = useMemo(() => previewLinks(body, ownOrigins(), true), [body]);
  const links = expanded === messageId ? all : all.slice(0, all.filter((href) => !githubRef(href)).length + 3);
  if (links.length === 0) return null;
  return (
    <div className="link-previews">
      {links.map((href) => (
        <LinkPreviewCard key={href} href={href} messageId={messageId} />
      ))}
      {links.length < all.length && <Button onClick={() => setExpanded(messageId)}>{t("common.showAllLinks")}</Button>}
    </div>
  );
}

/** One link's card: nothing until the server has read the page, and nothing when it couldn't. */
function LinkPreviewCard({ href, messageId }: { href: string; messageId: string }) {
  const orgId = useOrgIfAny()?.org.id ?? null;
  const { t } = useTranslation();
  const [hidden, setHidden] = useState(false);
  const [copied, setCopied] = useState(false);
  const preview = useLinkPreview(hidden ? null : orgId, href, messageId);
  const refresh = useRefreshLinkPreview(orgId, href, messageId);
  // Keyed by the picture it failed for: a card whose page changed its picture tries again.
  const [broken, setBroken] = useState<string | null>(null);
  const host = hostOf(href);
  if (hidden || !preview?.title || !host) return null;
  const site = preview.siteName || siteName(host);
  const local = previewThumbnailPath(preview.image);
  const image = local !== broken ? local : null;
  return (
    <>
      <a className="link-preview" href={href} target="_blank" rel="noopener noreferrer" title={href}>
        <span className="link-preview__words">
          <span className="link-preview__site ac-iconline">
            <SiteIcon host={host} />
            <span className="link-preview__site-name">{site}</span>
          </span>
          <span className="link-preview__title">{preview.title}</span>
          {preview.description ? <span className="link-preview__text">{preview.description}</span> : null}
        </span>
        {image ? (
          <img
            className="link-preview__thumb"
            src={image}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            draggable={false}
            onError={() => setBroken(image)}
          />
        ) : null}
      </a>
      {githubRef(href) && (
        <div>
          <Button variant="ghost" onClick={() => void copyText(href, () => setCopied(true))}>
            {t(copied ? "common.copied" : "contextMenu.copyLink")}
          </Button>
          <Button variant="ghost" onClick={refresh}>
            {t("common.reload")}
          </Button>
          <Button variant="ghost" onClick={() => setHidden(true)}>
            {t("common.hideLinkPreview")}
          </Button>
        </div>
      )}
    </>
  );
}
