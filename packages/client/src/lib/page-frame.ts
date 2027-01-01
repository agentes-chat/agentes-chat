/**
 * Text, not code this package runs: the empty document the server answers at `PAGE_FRAME_PATH`, in which a browser draws an
 * app's page (ADR 0410 §1), a live block (ADR 0113) and an agent's page (ADR 0019). In a file of its own: only the server
 * hands it out, so no app carries it.
 */
import { isolatedPage } from "./isolated-page";
import { DRAW_APP_PAGE, STORAGE_STANDINS } from "./page-text";

/**
 * It says it is there, takes the first page its host hands it and hears no one else: what its host tells the page before
 * (a theme, everyone's state) is none. `html`: a whole document (one of `isolatedPage`), written in its place, which keeps
 * the seal of the answer. `start`: an app's page in its parts.
 *
 * A written page has this server's address, where a relative link would find something else than the page: such a link does
 * nothing, as in a page with no address. The page's own `preventDefault` comes first. A page that goes, even to itself
 * again, can't come back by itself, for its seal lets no request of its own through: it says it goes, and its host draws it
 * anew. (Chrome gives nobody what a sealed frame says as late as `pagehide`. Listening begins before the page is written, for
 * it may go as it is drawn.)
 *
 * Empty, it is in the scheme of what is around it: else it shows white for a moment in a dark window. By a style, which goes
 * as a page is written: in Chrome a `<meta>` of it would stay, and give a page with no colours white words on its paper.
 */
export const PAGE_FRAME = isolatedPage(
  `<style>:root{color-scheme:light dark}</style>${STORAGE_STANDINS}</head><body><script>(function (draw) {
addEventListener("message", function hear(event) {
var page = event.data;
if (event.source !== parent || !page || !(typeof page.html === "string" || page.start)) return;
removeEventListener("message", hear); event.stopImmediatePropagation();
if (page.start) return draw(page);
document.open();
addEventListener("beforeunload", function () { parent.postMessage({ agentesFrame: "leaving" }, "*"); });
document.write(page.html); document.close();
addEventListener("click", function (click) {
var link = click.composedPath().find(function (el) { return el.localName === "a" || el.localName === "area"; });
var to = link && link.getAttribute("href");
if (typeof to === "string" && !/^\\s*(#|[a-z][a-z0-9+.-]*:)/i.test(to)) click.preventDefault();
});
});
parent.postMessage({ agentesFrame: "waiting" }, "*");
})(${DRAW_APP_PAGE});</script></body></html>`,
);
