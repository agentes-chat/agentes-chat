/**
 * The empty document a browser draws a page in that isn't ours: an app's, a live block, an agent's HTML (ADR 0410 §1,
 * ADR 0113, ADR 0019). Sealed by its own answer: a policy inside a page leaves ways out in Chrome that only the answer can
 * close. `Connection-Allowlist` with nobody on it lets no connection of the document's through, nor of one it goes to.
 * `Permissions-Policy`: it takes the focus only after a press in it, where a browser knows the word (§3).
 *
 * On every server, with apps or without, and public like the web app's own files: it holds nobody's data.
 */
import { PAGE_CSP, PAGE_FRAME_PATH, PAGE_SANDBOX } from "@agenteschat/client/lib/isolated-page";
import { PAGE_FRAME } from "@agenteschat/client/lib/page-frame";
import type { OpenAPIHono } from "@hono/zod-openapi";

const HEADERS = {
  "connection-allowlist": "()",
  "permissions-policy": "focus-without-user-activation=()",
  "content-security-policy": `${PAGE_CSP}; sandbox ${PAGE_SANDBOX}; frame-ancestors 'self'`,
  "x-frame-options": "SAMEORIGIN",
  "referrer-policy": "no-referrer",
  // One answer for a conversation of many blocks. It keeps its headers, so a kept one is as sealed. A browser may have
  // one of an hour ago: a change to the document still draws for that long what an app of before the change hands it.
  "cache-control": "public, max-age=3600",
};

export function registerPageFrame(api: OpenAPIHono): void {
  api.get(PAGE_FRAME_PATH.replace("/api", ""), (c) => c.html(PAGE_FRAME, 200, HEADERS));
}
