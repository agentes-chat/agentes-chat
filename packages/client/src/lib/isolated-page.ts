/**
 * What an agent writes runs apart from the app (ADR 0019): a frame sandboxed with no `allow-same-origin`, so an
 * opaque origin with none of our cookies, storage or DOM, and a page policy that cuts it off from the network. An
 * agent led astray by something it read must not be able to send what it knows out through a page that runs as soon
 * as it shows.
 *
 * The app's own policy adds what a page's can't: `frame-src` on our pages stops a frame navigating itself away, which
 * no policy inside it can (`apps/server/src/app.ts`).
 */

/** `allow-forms` too: without it a browser never fires `submit`, and a page's own form does nothing. */
export const PAGE_SANDBOX = "allow-scripts allow-forms";

export const PAGE_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data:",
  "form-action 'none'",
  "base-uri 'none'",
  "webrtc 'block'",
].join("; ");

/**
 * The empty document a browser draws a page in (`page-frame.ts`): its answer seals it, which no policy of the page's own
 * does whole (ADR 0410 §1). It is on every server, for anyone.
 */
export const PAGE_FRAME_PATH = "/api/page-frame";

/**
 * Before anything of the page runs: a call between browsers reaches whatever server it is given, and most of them don't
 * know the policy's `webrtc 'block'`.
 */
const NO_CALLS = `<script>["RTCPeerConnection","webkitRTCPeerConnection"].forEach(function(name){try{delete self[name]}catch(_){}})</script>`;

/**
 * The page behind a fixed start, policy first. Nothing in the page can come before it: finding `<head>` to insert
 * after would land inside a comment like `<!-- <head> -->` and leave the page without a policy. The head stays open,
 * so the page's own `<html>` and `<head>` merge into these, and a doctype keeps it out of quirks mode.
 */
export function isolatedPage(html: string, head = ""): string {
  const page = html.replace(/^\s*<!doctype[^>]*>/i, "");
  // No DNS prefetch either: a lookup of a name the page made up is a way out the policy doesn't cover everywhere.
  return `<!doctype html><html translate="no"><head><meta charset="utf-8"><meta http-equiv="x-dns-prefetch-control" content="off"><meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}"><meta name="google" content="notranslate">${NO_CALLS}${head}${page}`;
}
