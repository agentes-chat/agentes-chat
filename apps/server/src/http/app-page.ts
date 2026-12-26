import { randomBytes } from "node:crypto";
import { appLink, appOrigin, SENDER_NAME } from "@agenteschat/engine";
import { serverText } from "@agenteschat/i18n";
import type { AppLocale } from "@agenteschat/i18n/locale";
import { dark, light, type ThemeColors } from "@agenteschat/tokens";
import { signInPageUrl } from "../auth";
import { unverifiedNotice } from "../routes/drive-links";
import { escapeHtml } from "./error-page";

/**
 * The page that holds an agent's app (ADR 0344): the notice public links have, in the first HTML, and one frame the app
 * is let into. It reads nothing of the app but how it stands, reads no cookie, and says no name of a person, an agent or
 * a workspace. Its words stand in the frame's own place, so nothing moves.
 */

/** An app's address, as `newAppName` makes it. */
export const APP_NAME = /^[a-z0-9]{26}$/;
/** What our own answers at an app's name have: `enter` lets a browser in, `seen` says someone has the app in front. */
export const ENTER_PATH = "/.agentes/enter";
export const SEEN_PATH = "/.agentes/seen";

/** The origin of the page that holds any app. */
export const appPageOrigin = () => new URL(appLink({ name: "" })).origin;

const colors = (t: ThemeColors) =>
  `--bg:${t.bg};--ink:${t.ink};--line:${t.line2};--warn:${t.attentionSoft};--on:${t.onAction};--focus:${t.focusColor}`;

const CSS = `:root{color-scheme:light dark;${colors(light)}}
@media (prefers-color-scheme:dark){:root{${colors(dark)}}}
*{box-sizing:border-box}
html,body{height:100%}
body{margin:0;display:flex;flex-direction:column;height:100dvh;background:var(--bg);color:var(--ink);font:15px/1.5 "Source Sans 3","Segoe UI",system-ui,sans-serif}
p{margin:0}
[hidden]{display:none!important}
.ac-notice{flex:none;padding:8px 24px;background:var(--warn);font-size:13px;line-height:18px}
.ac-link{position:relative;color:inherit;font-weight:600;white-space:nowrap;text-decoration-color:var(--line);text-underline-offset:3px}
.ac-link:hover{text-decoration-color:currentColor}
#say{outline:none}
:focus-visible{outline:2px solid var(--focus);outline-offset:2px;border-radius:4px}
main{position:relative;flex:1;min-height:0}
iframe{position:absolute;inset:0;width:100%;height:100%;border:0;background:Canvas}
.over{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:16px;background:var(--bg);text-align:center;overflow:auto}
.over p{max-width:360px;text-wrap:balance;overflow-wrap:break-word}
button{height:40px;padding:0 16px;border:0;border-radius:12px;background:var(--ink);color:var(--on);font:inherit;font-size:14px;font-weight:600;cursor:pointer}
button:hover{opacity:.88}
button:focus-visible{border-radius:12px}
@media (max-width:640px){.ac-notice{padding-inline:16px}}
@media (pointer:coarse){.ac-notice{padding-block:13px}.ac-link::after{content:"";position:absolute;inset:-13px -8px}button{height:44px}}`;

/**
 * Our page at work, with `C` before it. The road: a secret of this browser's, the door with its hash, back here with a
 * ticket, and ticket and secret posted into the frame. Then it asks how the app stands, only while the person has it in
 * front of them, which is what keeps its computer in use.
 */
const SCRIPT = String.raw`
const over = document.getElementById("over"), say = document.getElementById("say"), act = document.getElementById("act");
const frame = document.getElementById("app"), form = document.getElementById("enter");
// Those that wait for a press: asking again by itself would start a program that just failed, or change nothing. So the
// page wouldn't learn that the app ended, and the frame doesn't stay: the press goes through the door.
const RESTS = ["failed", "closed", "ended", "old"];
let state = "opening", entered = false, asking = false, missed = 0, last = 0, wait = 2000, front = false, secret = "";
const began = Date.now();
// The frame's loads: any yet, one since the last answer asked for, one that came while no server answered.
let loaded = false, fresh = false, lost = false;

function show(next) {
  state = next;
  const words = C.words[next], covered = !over.hidden;
  over.hidden = !words;
  // Taken from the frame before it goes inert: Safari would say from then on that our page has no focus either.
  if (words && document.activeElement === frame) say.focus();
  frame.inert = !!words;
  if (words) {
    if (say.textContent !== words[0]) say.textContent = words[0];
    act.hidden = !words[1];
    act.textContent = words[1] || "";
  } else if (covered && [document.body, say].includes(document.activeElement)) frame.focus();
}

// Under our words the app would go on: its page asks other sites, and may open a dialog over them.
function takeOut() {
  if (document.activeElement === frame) say.focus();
  frame.remove();
}

async function toDoor(signIn) {
  asking = true;
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret)));
  const h = btoa(String.fromCharCode(...hash)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
  const door = C.door + "?h=" + h;
  location.replace(C.base + (signIn ? C.signIn + encodeURIComponent(door) : door));
}

async function ask() {
  if (asking) return;
  asking = true;
  last = Date.now();
  const about = fresh;
  fresh = false;
  let now = null;
  try {
    // Where the network changed under it, a request may never answer, nor fail for a minute.
    const signal = AbortSignal.timeout(10000);
    const answer = await fetch(C.app + C.seen, { method: "POST", credentials: "include", body: secret, signal });
    if (answer.ok) now = await answer.json();
  } catch (error) {
    if (about && error.name !== "TimeoutError") lost = true;
  }
  asking = false;
  if (!now) {
    // Our own restart, or a dropped network: what the person sees stays unless it lasts.
    if (++missed > 1) show("opening");
    wait = 2000;
  } else if (lost) {
    // What the frame loaded meanwhile is nobody's page: an empty answer, or the browser's own error. It holds nothing.
    toDoor();
  } else if (now.state === "out") {
    missed = 0;
    if (entered) {
      takeOut();
      return show("closed");
    }
    // The frame wasn't let in: a ticket that came too late, or a browser that keeps no cookie. Once more tells which.
    if (sessionStorage.getItem("again")) return show("old");
    sessionStorage.setItem("again", "1");
    toDoor();
  } else {
    missed = 0;
    entered = true;
    sessionStorage.removeItem("again");
    if (now.title) document.title = C.titled.replace("{{title}}", () => now.title);
    if (RESTS.includes(now.state)) takeOut();
    show(now.state);
    wait = now.state === "opening" ? 2000 : 60000;
  }
}

function look() {
  // The frame is let in by its first load: asked before, the answer would be that this browser isn't.
  if (!loaded && Date.now() - began < 20000) return;
  const now = document.visibilityState === "visible" && document.hasFocus();
  if (now && !RESTS.includes(state) && (!front || Date.now() - last >= wait)) ask();
  front = now;
}

act.onclick = () => {
  const was = state;
  say.focus();
  show("opening");
  if (entered && !RESTS.includes(was)) ask();
  else toDoor(was === "ended");
};

function start() {
  const came = location.hash.slice(1);
  if (came) history.replaceState(null, "", location.pathname);
  try {
    // The browser's and not the tab's: two tabs of one app share its cookie, which fits one secret.
    secret = localStorage.getItem("secret") || "";
    if (!secret) {
      localStorage.setItem("secret", Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join(""));
      secret = localStorage.getItem("secret");
    }
  } catch {
    return show("old");
  }
  if (came === "old") return show("old");
  if (came === "no") {
    show("ended");
    // The app may have ended for whoever this browser let in before: what it kept goes with this answer.
    return fetch(C.app + C.seen + "?refused", { method: "POST", credentials: "include", body: secret }).catch(() => {});
  }
  if (came === "busy") return show("busy");
  // No ticket: whoever wrote the link put a part of the page after it.
  if (!/^[\w-]+\.[\w-]{43}$/.test(came)) return toDoor();
  form.ticket.value = came;
  form.secret.value = secret;
  form.submit();
  frame.addEventListener("load", () => {
    // The empty frame's own load, which a browser may tell late: anything else in it is another origin's.
    if (frame.contentDocument) return;
    loaded = fresh = true;
    last = 0;
    look();
  });
  addEventListener("focus", look);
  document.addEventListener("visibilitychange", look);
  // Coming back from another window gives no event when the person was working inside the frame.
  setInterval(look, 1000);
}
start();
`;

const nonce = () => randomBytes(16).toString("base64");
const head = (locale: AppLocale, title: string, n: string) => `<!doctype html>
<html lang="${locale}" translate="no">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${escapeHtml(title)}</title>
<style nonce="${n}">${CSS}</style>
</head>`;

/**
 * The page of the app at `name`, whether there is one or not: that is the door's to say. `report`: the address of the
 * report form, if this server offers one.
 */
export function appPage(input: { name: string; locale: AppLocale; publicUrl: string; report: string | null }) {
  const { name, locale } = input;
  const say = (key: string) => serverText(locale, key);
  const n = nonce();
  const app = appOrigin({ name });
  const retry = say("common.retry");
  const config = {
    app,
    seen: SEEN_PATH,
    base: input.publicUrl,
    door: `/api/app/shown-apps/${name}/open`,
    // The sign-in beside the accounts this browser has, and back to the door.
    signIn: signInPageUrl({ add: "1", redirect: "" }),
    titled: say("shownApp.tabNamed"),
    words: {
      opening: [say("shownApp.opening")],
      failed: [say("shownApp.failed"), retry],
      unavailable: [say("shownApp.unavailable"), retry],
      busy: [say("common.tooMany"), retry],
      closed: [say("shownApp.closed"), say("codeTerminal.openAgain")],
      ended: [say("shownApp.ended"), say("shell.addAccount")],
      old: [say("shownApp.tooOld")],
    },
  };
  const html = `${head(locale, say("shownApp.tab"), n)}
<body>
${unverifiedNotice(locale, SENDER_NAME, input.report && `${input.report}#${name}`, { attributes: ' target="_blank" rel="noopener"', more: say("shownApp.passwords") })}
<main>
<iframe id="app" name="app" title="${escapeHtml(say("shownApp.tab"))}" inert sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads" allow="clipboard-write ${app}; picture-in-picture 'none'"></iframe>
<div id="over" class="over"><p id="say" role="status" tabindex="-1">${escapeHtml(say("shownApp.opening"))}</p><button id="act" type="button" hidden></button></div>
</main>
<form id="enter" method="post" target="app" action="${app}${ENTER_PATH}" hidden><input type="hidden" name="ticket"><input type="hidden" name="secret"></form>
<script nonce="${n}">const C = ${JSON.stringify(config).replace(/</g, "\\u003c")};${SCRIPT}</script>
</body>
</html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      // The frame is this one app's, and a file it makes itself, or Safari saves none.
      "content-security-policy": `default-src 'none'; style-src 'nonce-${n}'; script-src 'nonce-${n}'; frame-src ${app} blob:; form-action ${app}; connect-src ${app}; frame-ancestors 'none'; base-uri 'none'`,
      // An app has no hold on a window that holds one, whoever opened it.
      "cross-origin-opener-policy": "same-origin",
      // The door tells by it that a person came from here.
      "referrer-policy": "strict-origin",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex, nofollow, noarchive",
    },
  });
}

/** A small page of ours inside the frame, its words where the page around it has its own, so nothing moves. */
function framed(locale: AppLocale, status: number, words: string, script: string, button = "") {
  const n = nonce();
  const act = button && `<button type="button">${escapeHtml(button)}</button>`;
  const html = `${head(locale, serverText(locale, "shownApp.tab"), n)}<body><main><div class="over"><p role="status">${escapeHtml(serverText(locale, words))}</p>${act}</div></main><script nonce="${n}">${script}</script></body></html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": `default-src 'none'; style-src 'nonce-${n}'; script-src 'nonce-${n}'; base-uri 'none'; form-action 'none'`,
    },
  });
}

/**
 * What `enter` answers: the frame moves on by itself, so all it asks from then on comes from the app's own name. Its
 * words stay until the app's first page is there.
 */
export const enteredPage = (locale: AppLocale) => framed(locale, 200, "shownApp.opening", 'location.replace("/")');

/**
 * In the app's place while it can't answer, at the address that was asked: it asks again until the app does. It wakes
 * and starts nothing. `reload`: replaced by itself, an address with a "#" only moves within the page.
 */
export const openingPage = (locale: AppLocale, status: number) =>
  framed(
    locale,
    status,
    "shownApp.opening",
    // Once: the app may take longer than this to answer, and asking again would begin again.
    `const again = setInterval(() => {
  if (document.visibilityState !== "visible") return;
  clearInterval(again);
  location.reload();
}, 2000)`,
  );

/**
 * In the place of a form's answer that couldn't come. The way out is back to the form, where browsers put again what was
 * typed: loaded again, this page would be asked for with a GET, or not at all.
 */
export const unsentPage = (locale: AppLocale, status: number, words: string) =>
  framed(
    locale,
    status,
    words,
    `document.querySelector("button").onclick = () => history.back()`,
    serverText(locale, "common.back"),
  );
