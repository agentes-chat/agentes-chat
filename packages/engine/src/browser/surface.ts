import { BROWSER_LIMITS, type BrowserBatchCommand, type MachineReplies } from "@agenteschat/adapters";
import {
  type ActTarget,
  observeSnapshot,
  type ScreenAction,
  type ScreenActOutcome,
  type ScreenImage,
  type ScreenObservation,
  type ScreenSurface,
} from "../screen";
import { consentScript } from "./consent";

/**
 * The agent's browser as a screen (ADR 0054): how a plan's actions become
 * `agent-browser` commands, how the page settles after each one, and how it
 * is looked at. With a runner on protocol 17 an action, its settling and the
 * look after it go in one round trip (`browser.batch`); older runners get the
 * same commands one at a time.
 */

export type BrowserReply = { ok: true; data: unknown } | { ok: false; text: string };

/** How one tool call reaches the agent's browser (its machine, agent and sites already bound). */
export interface BrowserLink {
  detectCaptcha?(): Promise<MachineReplies["browser.captcha.detect"]>;
  applyCaptcha?(request: {
    attemptId: string;
    expectedFingerprint: string;
    widgetId: string;
    token: string;
    userAgent?: string;
    expiresAt: number;
  }): Promise<MachineReplies["browser.captcha.apply"]>;
  act(command: BrowserBatchCommand): Promise<BrowserReply>;
  /** In order, stopping at the first failure that isn't tolerated (fewer replies than commands then). */
  batch(commands: BrowserBatchCommand[]): Promise<BrowserReply[]>;
  /** The page as an annotated JPEG, or null (an older runner, or an image a judge can't take). */
  capture(): Promise<ScreenImage | null>;
}

/** Default time for one command; page loads may take longer. */
export const COMMAND_SECONDS = 30;
export const OPEN_SECONDS = 60;

/**
 * Settling, so a look after a click sees what the click did, not the page
 * halfway through: resolves once the DOM has been quiet for 120 ms (at most
 * 2 s). One observer per document remembers when the DOM last changed. Right
 * after an action the quiet is counted from the start of the wait (a
 * response that renders 100 ms later is still seen); the second wait, after
 * the load wait, counts from the last change, so on a page that didn't
 * navigate it returns at once. A navigation cuts the first wait short (its
 * document goes away), and the second one starts fresh on the new document.
 * `lateMs`: after a click nothing may change at first (a submit the server
 * answers later): the wait gives the page that long for its first change.
 */
const settleScript = (fromStart: boolean, lateMs = 0) =>
  `(() => { const key = Symbol.for("agentes.settle"); let s = window[key]; const fresh = !s; if (!s) { s = { last: performance.now() }; new MutationObserver(() => { s.last = performance.now(); }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true }); window[key] = s; } const start = performance.now(); const from = ${fromStart} || fresh; return new Promise((resolve) => { const tick = () => { const now = performance.now(); const quiet = now - (from ? Math.max(s.last, start) : s.last); const changed = s.last > start; const ready = quiet >= 120 && (changed || now - start >= ${lateMs}); if (ready || now - start >= 2000) resolve(true); else setTimeout(tick, Math.max(16, 120 - quiet)); }; tick(); }); })()`;
const b64 = (js: string) => Buffer.from(js, "utf8").toString("base64");

const settle: BrowserBatchCommand = {
  command: "eval",
  args: ["-b", b64(settleScript(true))],
  timeoutSeconds: 5,
  tolerate: true,
};
/** After a click, a key or a choice: up to 400 ms for the page's first change. */
const settleLate: BrowserBatchCommand = {
  command: "eval",
  args: ["-b", b64(settleScript(true, 400))],
  timeoutSeconds: 5,
  tolerate: true,
};
/**
 * A click or a key (Enter sends a form) may get its answer later. A choice or a tick changes a
 * property, not the DOM: waiting for a first change there would always run to the end.
 */
const LATE = new Set<ScreenAction["kind"]>(["click", "press"]);
const loaded: BrowserBatchCommand = {
  command: "wait",
  args: ["--load", "domcontentloaded", "--timeout", "8000"],
  timeoutSeconds: 10,
  tolerate: true,
};
const settledAgain: BrowserBatchCommand = {
  command: "eval",
  args: ["-b", b64(settleScript(false))],
  timeoutSeconds: 5,
  tolerate: true,
};
/**
 * Settled again, then cookie walls accepted and, on a page just opened, pop-ups closed (`clearConsent`); its reply
 * (`CLEARED`) says what it did. A click there may send the page elsewhere (Google's consent form): the load wait and
 * the settle after it wait for that page (on a page that stayed, both return at once).
 */
const settledAndCleared = (interruptions: boolean): BrowserBatchCommand[] => [
  {
    command: "eval",
    args: ["-b", b64(`(async () => { await ${settleScript(false)}; return ${consentScript({ interruptions })}; })()`)],
    // The settle's 2 s, then at most three clicks, none started after 4 s, each waited on up to 3 s.
    timeoutSeconds: 10,
    tolerate: true,
  },
  loaded,
  settledAgain,
];
/** Where `clearConsent`'s reply sits in `settledAndCleared`. */
const CLEARED = 0;
/** What `clearConsent` answered (`accepted a cookie banner`), as the runner relays an eval: under `data.result`. */
const clearedOf = (r: BrowserReply | undefined): string | undefined => {
  const v = r?.ok ? (typeof r.data === "string" ? r.data : (r.data as { result?: unknown } | null)?.result) : undefined;
  return typeof v === "string" && v ? v : undefined;
};
/** What runs on a page `web_search` opens before it is read: what an `open` action waits for. */
export const OPENED_PAGE: BrowserBatchCommand[] = [settle, loaded, ...settledAndCleared(true)];
/**
 * The look after an action: the whole page, its text and the elements' refs. Not `-c`: on a page of
 * plain paragraphs the compact tree drops the text (measured: 3 lines of 290 on a long cart page).
 */
export const LOOK: BrowserBatchCommand = { command: "snapshot", args: [], timeoutSeconds: COMMAND_SECONDS };

const ref = (at: { ref: string }) => `@${at.ref.replace(/^@/, "")}`;
const isPoint = (at: ActTarget): at is { x: number; y: number } => "x" in at;
const isSelector = (at: ActTarget): at is { selector: string } => "selector" in at;
const px = (n: number) => String(Math.max(0, Math.round(n)));
type Point = { x: number; y: number };

/** A point on the page, clicked like a person: move there, press, release. */
const clickAt = (at: { x: number; y: number }): [BrowserBatchCommand, BrowserBatchCommand, BrowserBatchCommand] => [
  { command: "mouse", args: ["move", px(at.x), px(at.y)], timeoutSeconds: COMMAND_SECONDS },
  { command: "mouse", args: ["down", "left"], timeoutSeconds: COMMAND_SECONDS },
  { command: "mouse", args: ["up", "left"], timeoutSeconds: COMMAND_SECONDS },
];

/** Which way the wheel turns for each direction: `mouse wheel <dy> <dx>`. */
const WHEEL: Record<"up" | "down" | "left" | "right", [number, number]> = {
  up: [-1, 0],
  down: [1, 0],
  left: [0, -1],
  right: [0, 1],
};

export const BROWSER_PASTE_CHARS = 100_000;
/** A `fill` of more than this goes in as one insert, as a paste does. */
const LONG_FILL_CHARS = 10_000;

/** Most editors `browser_read` lists. */
const EDITORS_MAX = 10;
/** Separates an iframe's selector from the editor's inside it (`css:iframe#body_ifr >>> body`): same-origin only. */
const IFRAME_SEP = " >>> ";

/**
 * Finds the page's editors in one `eval` (ADR 0054): CodeMirror 5 and 6, Monaco, Ace, contenteditable regions, big or
 * code-like textareas, canvas editors, and what sits in same-origin iframes. Each answer is a selector that matches
 * exactly one element (checked here) and takes focus the way `browser_type`'s `css:` target does. The page's own
 * words (labels) are cut short; the caller keeps the whole list inside the page's untrusted block.
 */
export const EDITORS_SCRIPT = String.raw`(() => {
  const out = [];
  const MAX = ${EDITORS_MAX};
  const clean = (s) => String(s || "").replace(/\s+/g, " ").trim().slice(0, 40);
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const cs = el.ownerDocument.defaultView.getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none";
  };
  const labelOf = (el) =>
    clean(el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("title") || el.getAttribute("name") || el.id);
  const unique = (doc, el) => {
    const q = (s) => { try { return doc.querySelectorAll(s); } catch (e) { return []; } };
    const path = [];
    for (let n = el; n && n.nodeType === 1 && n !== doc.documentElement; n = n.parentElement) {
      let part = n.tagName.toLowerCase();
      if (n.id) part = "#" + CSS.escape(n.id);
      else {
        part += [...n.classList].filter((c) => /^[\w-]+$/.test(c)).slice(0, 2).map((c) => "." + c).join("");
        const same = n.parentElement ? [...n.parentElement.children].filter((x) => x.tagName === n.tagName) : [];
        if (same.length > 1) part += ":nth-of-type(" + (same.indexOf(n) + 1) + ")";
      }
      path.unshift(part);
      const sel = path.join(" > ");
      const hit = q(sel);
      if (hit.length === 1 && hit[0] === el) return sel.length <= 200 ? sel : null;
    }
    return null;
  };
  const scan = (doc, where) => {
    const covered = [];
    const add = (kind, el, root, extra) => {
      if (out.length >= MAX || covered.some((c) => c.contains(el))) return;
      const selector = unique(doc, el);
      if (!selector) return;
      covered.push(root || el);
      out.push(Object.assign({ kind, selector: where ? where + " >>> " + selector : selector, label: labelOf(el) || (root ? labelOf(root) : ""), iframe: where || "" }, extra || {}));
    };
    for (const root of doc.querySelectorAll(".cm-editor")) {
      const t = root.querySelector(".cm-content");
      if (t && visible(root)) add("CodeMirror 6", t, root);
    }
    for (const root of doc.querySelectorAll(".CodeMirror")) {
      const t = root.querySelector("[contenteditable=true]") || root.querySelector("textarea");
      if (t && visible(root)) add("CodeMirror 5", t, root);
    }
    for (const root of doc.querySelectorAll(".monaco-editor")) {
      const t = root.querySelector("textarea.inputarea");
      if (t && visible(root)) add("Monaco", t, root);
    }
    for (const root of doc.querySelectorAll(".ace_editor")) {
      const t = root.querySelector("textarea.ace_text-input");
      if (t && visible(root)) add("Ace", t, root);
    }
    for (const el of doc.querySelectorAll("[contenteditable]:not([contenteditable=false]), body")) {
      if (el.tagName === "BODY" && doc.designMode !== "on" && !el.isContentEditable) continue;
      if (!el.isContentEditable || (el.parentElement && el.parentElement.isContentEditable)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 40 || r.height < 16 || !visible(el)) continue;
      add("Rich text (contenteditable)", el);
    }
    for (const el of doc.querySelectorAll("textarea")) {
      if (el.disabled || el.readOnly || !visible(el)) continue;
      const r = el.getBoundingClientRect();
      const code = /mono|courier|consolas/i.test(el.ownerDocument.defaultView.getComputedStyle(el).fontFamily) || el.getAttribute("spellcheck") === "false";
      if (r.height >= 120 || el.rows >= 5 || code) add(code ? "Code box (textarea)" : "Big textarea", el);
    }
    for (const el of doc.querySelectorAll("canvas")) {
      if (out.length >= MAX) break;
      const r = el.getBoundingClientRect();
      if (r.width < 300 || r.height < 150 || !visible(el)) continue;
      if (!el.closest("[class*=editor i], [id*=editor i], [class*=docs i], [class*=sheet i], [role=textbox], [class*=kix], [class*=ace]")) continue;
      const x = Math.round(r.left + Math.min(r.width / 2, 400));
      const y = Math.round(r.top + Math.min(r.height / 2, 200));
      out.push({ kind: "Canvas editor", point: [x, y], size: [Math.round(r.width), Math.round(r.height)], label: labelOf(el), iframe: where || "" });
    }
  };
  scan(document, "");
  for (const frame of document.querySelectorAll("iframe")) {
    if (out.length >= MAX) break;
    let inner = null;
    try { inner = frame.contentDocument; } catch (e) { inner = null; }
    if (!inner || !inner.body || !visible(frame)) continue;
    const at = unique(document, frame);
    if (at) scan(inner, at);
  }
  return JSON.stringify(out.slice(0, MAX));
})()`;

export const EDITORS_LOOK: BrowserBatchCommand = {
  command: "eval",
  args: ["-b", b64(EDITORS_SCRIPT)],
  timeoutSeconds: 5,
  tolerate: true,
};

/** The "Editors" section for `browser_read` from `EDITORS_LOOK`'s answer, or "" when it found none (or failed). */
export function editorsText(data: unknown): string {
  const raw = data && typeof data === "object" ? (data as Record<string, unknown>).result : data;
  let found: unknown;
  try {
    found = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return "";
  }
  if (!Array.isArray(found)) return "";
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
  const lines = found.slice(0, EDITORS_MAX).flatMap((e: Record<string, unknown>) => {
    const kind = text(e?.kind, 40);
    if (!kind) return [];
    const label = text(e.label, 40);
    const named = `${kind}${label ? ` "${label}"` : ""}`;
    const frame = text(e.iframe, 200);
    const where = frame ? ` (in the iframe ${frame})` : "";
    const point = e.point;
    if (Array.isArray(point) && point.length === 2 && point.every((n) => Number.isFinite(n))) {
      return [
        `- ${named}${where}: drawn on a canvas, no element to name: click point x=${point[0]}, y=${point[1]}, then browser_type with no target`,
      ];
    }
    const selector = text(e.selector, 400);
    return selector ? [`- ${named}${where}: target css:${selector}`] : [];
  });
  return lines.length > 0
    ? `Editors on this page (browser_type with the css: target focuses and fills one):\n${lines.join("\n")}`
    : "";
}

const FOCUS_ERROR = "that element can't take focus: target its [contenteditable], textarea or .cm-content";
const takesText = (node: string) =>
  `(${node} && (${node}.isContentEditable || ${node}.tagName === "TEXTAREA" || (${node}.tagName === "INPUT" && /^(text|search|email|url|tel|password|number)$/.test(${node}.type))) && !${node}.disabled && !${node}.readOnly)`;

const script = (body: string): BrowserBatchCommand => ({
  command: "eval",
  args: ["-b", b64(`(() => { ${body} return true; })()`)],
  timeoutSeconds: COMMAND_SECONDS,
});

/**
 * A script whose `document` is the one holding the focus: the page's, or a same-origin iframe's (two levels at most)
 * when the focused element is that iframe, so an editor inside it is pasted into like any other.
 */
const deepScript = (body: string): BrowserBatchCommand =>
  script(
    `const document = (() => { let d = window.document; for (let i = 0; i < 2; i++) { const a = d.activeElement; if (a && a.tagName === "IFRAME" && a.contentDocument) d = a.contentDocument; else break; } return d; })(); ${body}`,
  );

const assertFocus = (test: string) => `if (!(${test})) throw new Error(${JSON.stringify(FOCUS_ERROR)});`;
const focusedText = takesText("document.activeElement");

/**
 * Before a command takes a `css:` target: the selector is CSS (the runner's tool also reads XPath and refs) and
 * matches exactly one element of the page, or the step fails with why.
 */
function selectorCheck(selector: string): BrowserBatchCommand {
  if (selector.includes(IFRAME_SEP)) {
    throw new Error("a css: target inside an iframe (`>>>`) only focuses an editor: use it with type or focus");
  }
  return script(
    `let matches;
     try { matches = document.querySelectorAll(${JSON.stringify(selector)}); } catch (e) { throw new Error("that isn't a CSS selector"); }
     if (matches.length !== 1) throw new Error("the CSS selector must match one element (it matches " + matches.length + ")");`,
  );
}

/** An element target as the runner's command takes it (`@e7`, or the CSS selector), after its check. */
function element(at: { ref: string } | { selector: string }): { check: BrowserBatchCommand[]; arg: string } {
  return "selector" in at ? { check: [selectorCheck(at.selector)], arg: at.selector } : { check: [], arg: ref(at) };
}

function selectorFocus(selector: string): BrowserBatchCommand {
  if (selector.includes(IFRAME_SEP)) {
    // `iframe-selector >>> editor-selector`: the editor inside a same-origin iframe (one level).
    const [frame = "", inside = ""] = selector.split(IFRAME_SEP, 2).map((s) => s.trim());
    return script(
      `const frames = document.querySelectorAll(${JSON.stringify(frame)});
       if (frames.length !== 1) throw new Error("the CSS selector must match one element");
       const inner = frames[0].contentDocument;
       if (!inner) throw new Error("that iframe can't be reached: it is from another site");
       const matches = inner.querySelectorAll(${JSON.stringify(inside)});
       if (matches.length !== 1) throw new Error("the CSS selector must match one element");
       const target = matches[0];
       if (typeof target.focus === "function") target.focus();
       const active = inner.activeElement;
       ${assertFocus(`target.contains(active) && document.activeElement === frames[0] && ${takesText("active")}`)}`,
    );
  }
  return script(
    `const matches = document.querySelectorAll(${JSON.stringify(selector)});
     if (matches.length !== 1) throw new Error("the CSS selector must match one element");
     const target = matches[0];
     if (typeof target.focus === "function") target.focus();
     ${assertFocus(`target.contains(document.activeElement) && ${focusedText}`)}`,
  );
}

function targetFocus(at: ActTarget): BrowserBatchCommand[] {
  if (isSelector(at)) return [selectorFocus(at.selector)];
  if (isPoint(at)) {
    const [move, down, up] = clickAt(at);
    const point = `document.elementFromPoint(${px(at.x)}, ${px(at.y)})`;
    return [
      move,
      script(
        `const hit = ${point};
         ${assertFocus(`${takesText("hit")} && !hit.closest("a, button, [role=button]")`)}`,
      ),
      down,
      up,
      script(assertFocus(`${focusedText} && document.activeElement.contains(${point})`)),
    ];
  }
  return [
    // The ref is resolved in the runner. Clear a previous field's focus so a no-op cannot leave it as the paste target.
    script(`if (${focusedText}) document.activeElement.blur(); ${assertFocus(`!${focusedText}`)}`),
    { command: "focus", args: [ref(at)], timeoutSeconds: COMMAND_SECONDS },
    script(assertFocus(focusedText)),
  ];
}

/** Leave room for base64 expansion and the script, without splitting Unicode surrogate pairs. */
function pasteParts(text: string): string[] {
  const maxBytes = (BROWSER_LIMITS.args / 2) * (3 / 4) - 1024;
  const literal = JSON.stringify(text);
  if (Buffer.byteLength(literal) <= maxBytes) return [literal];
  const parts: string[] = [];
  let chunk = "";
  let bytes = 2; // JSON quotes.
  for (const char of text) {
    const size = Buffer.byteLength(JSON.stringify(char)) - 2;
    if (bytes + size > maxBytes) {
      parts.push(JSON.stringify(chunk));
      chunk = "";
      bytes = 2;
    }
    chunk += char;
    bytes += size;
  }
  parts.push(JSON.stringify(chunk));
  return parts;
}

/** Transport long text in parts, but apply it as one edit so an editor can't change the selection between parts. */
function pasteCommands(text: string): BrowserBatchCommand[] {
  const [first = '""', ...rest] = pasteParts(text);
  const insert = (value: string) =>
    `if (!document.execCommand("insertText", false, ${value})) throw new Error("Couldn't insert text at the current focus");`;
  if (!rest.length) return [deepScript(`${assertFocus(focusedText)} ${insert(first)}`)];

  const key = 'const key = Symbol.for("agentes.paste");';
  return [
    deepScript(
      `${key} ${assertFocus(focusedText)}
       const paste = { field: document.activeElement, value: ${first} };
       window[key] = paste;
       setTimeout(() => { if (window[key] === paste) delete window[key]; }, 600000);`,
    ),
    ...rest.map((part, i) =>
      deepScript(
        `${key} const paste = window[key];
         if (!paste) throw new Error("The browser lost the pending paste");
         paste.value += ${part};
         ${i === rest.length - 1 ? `delete window[key]; ${assertFocus(`paste.field === document.activeElement && ${focusedText}`)} ${insert("paste.value")}` : ""}`,
      ),
    ),
  ];
}

/**
 * A double click on a point: two real clicks there, then the `dblclick` the page's handlers wait for, at that point
 * (the runner's mouse sends no click count, so its two presses alone make two clicks and no `dblclick`). An element
 * (a number, `css:`) gets the runner's own `dblclick`, a person's double click.
 */
function doubleClickAt(at: Point): BrowserBatchCommand[] {
  const [move, down, up] = clickAt(at);
  const [x, y] = [px(at.x), px(at.y)];
  return [
    move,
    down,
    up,
    down,
    up,
    script(
      `let doc = document, x = ${x}, y = ${y}, hit = doc.elementFromPoint(x, y);
       for (let i = 0; i < 2 && hit && hit.tagName === "IFRAME" && hit.contentDocument; i++) {
         const r = hit.getBoundingClientRect(); x -= r.left; y -= r.top; doc = hit.contentDocument; hit = doc.elementFromPoint(x, y);
       }
       if (!hit) throw new Error("there is nothing at that point of the page");
       hit.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, composed: true, view: doc.defaultView, detail: 2, button: 0, clientX: x, clientY: y, screenX: x, screenY: y }));`,
    ),
  ];
}

/** About how far apart (CSS pixels) the pointer's moves of a drag are: list libraries count small moves. */
const DRAG_STEP_PX = 8;
const DRAG_STEPS = { min: 10, max: 60 } as const;

/**
 * A drag from one point to another as a person does it: press, then the pointer moves in small steps (sortable lists
 * like SortableJS start a drag only after a few small moves, and follow it move by move), rests on the drop point,
 * moves there once more (a last `dragover`), and lets go.
 */
export function dragCommands(from: Point, to: Point): BrowserBatchCommand[] {
  const steps = Math.min(
    DRAG_STEPS.max,
    Math.max(DRAG_STEPS.min, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / DRAG_STEP_PX)),
  );
  const mouse = (...args: string[]): BrowserBatchCommand => ({
    command: "mouse",
    args,
    timeoutSeconds: COMMAND_SECONDS,
  });
  return [
    mouse("move", px(from.x), px(from.y)),
    mouse("down", "left"),
    { command: "wait", args: ["60"], timeoutSeconds: 5 },
    mouse("move", px(to.x), px(to.y), "--steps", String(steps), "--duration", String(steps * 16)),
    { command: "wait", args: ["120"], timeoutSeconds: 5 },
    mouse("move", px(to.x), px(to.y)),
    mouse("up", "left"),
  ];
}

/**
 * A drag's ends that are elements (a number, `css:`) are measured first, in their own round trip: the source is
 * scrolled into view, then both boxes are read, and the drag goes from the source's center to the target's.
 */
export function dragMeasure(action: { from: ActTarget; to: ActTarget }): {
  commands: BrowserBatchCommand[];
  ends(replies: BrowserReply[]): { from: Point; to: Point } | string;
} {
  const commands: BrowserBatchCommand[] = [];
  const boxAt: Partial<Record<"from" | "to", number>> = {};
  for (const end of ["from", "to"] as const) {
    const at = action[end];
    if (isPoint(at)) continue;
    const { check, arg } = element(at);
    commands.push(...check);
    if (end === "from") commands.push({ command: "scrollintoview", args: [arg], timeoutSeconds: COMMAND_SECONDS });
    boxAt[end] = commands.length;
    commands.push({ command: "get", args: ["box", arg], timeoutSeconds: COMMAND_SECONDS });
  }
  return {
    commands,
    ends(replies) {
      for (const r of replies) if (!r.ok) return r.text;
      if (replies.length < commands.length) return "the browser stopped before the drag";
      const center = (end: "from" | "to"): Point | string => {
        const at = action[end];
        if (isPoint(at)) return at;
        const box = boxOf((replies[boxAt[end] as number] as { data: unknown }).data);
        return box
          ? { x: box.x + box.width / 2, y: box.y + box.height / 2 }
          : `the ${end === "from" ? "dragged element" : "drop target"} has no box on the page (hidden?)`;
      };
      const from = center("from");
      const to = center("to");
      if (typeof from === "string") return from;
      if (typeof to === "string") return to;
      return { from, to };
    },
  };
}

/** `get box`'s answer: the element's box in the window, or null. */
function boxOf(data: unknown): { x: number; y: number; width: number; height: number } | null {
  const d = data && typeof data === "object" ? (data as Record<string, unknown>) : null;
  const b = d?.result && typeof d.result === "object" ? (d.result as Record<string, unknown>) : d;
  if (!b) return null;
  const [x, y, width, height] = [b.x, b.y, b.width, b.height];
  return typeof x === "number" &&
    typeof y === "number" &&
    typeof width === "number" &&
    typeof height === "number" &&
    width > 0 &&
    height > 0
    ? { x, y, width, height }
    : null;
}

/**
 * The commands for one action (`secretSite`: where a `type_secret`'s secret may be typed). A Vault login isn't one
 * of them: it is sealed for its one use at its step (`BrowserSurfaceOptions.vaultLogin`).
 */
export function actionCommands(
  action: ScreenAction,
  secretSite: (name: string) => string | null,
): BrowserBatchCommand[] {
  const c = (command: string, ...args: string[]): BrowserBatchCommand => ({
    command,
    args,
    timeoutSeconds: COMMAND_SECONDS,
  });
  switch (action.kind) {
    case "open":
      return [{ command: "open", args: [action.url], timeoutSeconds: OPEN_SECONDS }];
    case "back":
      return [c("back")];
    case "press":
      return [c("press", action.key)];
    case "scroll": {
      if (!("at" in action)) return [c("scroll", action.direction, String(action.pixels))];
      // `scroll` moves the window: a list that scrolls inside the page (a chat list) moves only under the wheel.
      const [dy, dx] = WHEEL[action.direction];
      if (isPoint(action.at)) {
        const move = c("mouse", "move", px(action.at.x), px(action.at.y));
        return [move, c("mouse", "wheel", String(dy * action.pixels), String(dx * action.pixels))];
      }
      const { check, arg } = element(action.at);
      return [...check, c("hover", arg), c("mouse", "wheel", String(dy * action.pixels), String(dx * action.pixels))];
    }
    case "pause":
      return [{ command: "wait", args: [String(action.ms)], timeoutSeconds: Math.ceil(action.ms / 1000) + 5 }];
    case "click":
    case "hover":
    case "double_click": {
      const at = action.at;
      if (isPoint(at)) {
        if (action.kind === "click") return clickAt(at);
        if (action.kind === "hover") return [c("mouse", "move", px(at.x), px(at.y))];
        return doubleClickAt(at);
      }
      const { check, arg } = element(at);
      return [...check, c(action.kind === "double_click" ? "dblclick" : action.kind, arg)];
    }
    case "drag": {
      if (!isPoint(action.from) || !isPoint(action.to)) throw new Error("a drag between elements is measured first");
      return dragCommands(action.from, action.to);
    }
    case "check":
    case "uncheck": {
      // A click on a point only toggles the box, whatever it is now: only its element can be set as asked.
      if (isPoint(action.at)) throw new Error("a box is ticked by its element, not by a point on the page");
      const { check, arg } = element(action.at);
      return [...check, c(action.kind, arg)];
    }
    case "fill":
      // A point, or a long text (a `file:` paste) too big for one command's argument: the target is focused and checked
      // like a paste's, then what the field holds is selected and replaced in one insert.
      return isPoint(action.at) || action.text.length > LONG_FILL_CHARS
        ? [
            ...targetFocus(action.at),
            deepScript(`${assertFocus(focusedText)} document.execCommand("selectAll");`),
            ...pasteCommands(action.text),
          ]
        : isSelector(action.at)
          ? [selectorCheck(action.at.selector), c("fill", action.at.selector, action.text)]
          : [c("fill", ref(action.at), action.text)];
    case "focus_selector":
      return [selectorFocus(action.selector), ...(action.text ? pasteCommands(action.text) : [])];
    case "focus":
      return targetFocus(action.at);
    case "type": {
      const into = "at" in action ? targetFocus(action.at) : [];
      return [...into, ...pasteCommands(action.text)];
    }
    case "select": {
      if (isPoint(action.at)) throw new Error("a list is picked by its element, not a point on the page");
      const { check, arg } = element(action.at);
      return [...check, c("select", arg, action.value)];
    }
    case "type_secret": {
      if ("login" in action) throw new Error("a Vault login is typed through the Vault, not as a named secret");
      const site = secretSite(action.secret);
      if (!site) throw new Error(`no secret named ${action.secret} was delivered for a site`);
      // A code split in one box per character: the runner types one character into each box, in order (protocol 45).
      return [c("agentes:type_secret", ref(action.at), action.secret, site, ...(action.more ?? []).map(ref))];
    }
    default:
      throw new Error(`${action.kind.replace("_", " ")} is not in the browser: it is for a desktop`);
  }
}

/** A snapshot's answer as a screen. */
export function observationOf(data: unknown): ScreenObservation | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (typeof d.snapshot !== "string") return null;
  const url = typeof d.origin === "string" ? d.origin : typeof d.url === "string" ? d.url : null;
  return observeSnapshot({ text: d.snapshot, url, refs: d.refs });
}

/** A Vault login made ready to type once (ADR 0144): the runner's command and what follows its answer. */
export interface VaultTyping {
  /** `agentes:type_vault [ref, rule, box]`: the password sealed to a one-use key of the agent's computer. */
  command: BrowserBatchCommand;
  /** What the report names it by: the site of its rule (`github.com`), never its title (ADR 0144 §4) nor a value. */
  label: string;
  /** The runner typed it: the use is recorded. */
  typed(): Promise<void>;
  /** The runner refused or failed it: what the agent reads instead of the runner's words. */
  refused(text: string): string;
}

export interface BrowserSurfaceOptions {
  link: BrowserLink;
  /** A `type_secret`'s site, from what `request_secret` delivered (never from the agent). */
  secretSite?: (name: string) => string | null;
  /**
   * A Vault login (ADR 0144), released and sealed at the step that types it, for the field `ref` on the page at `url`
   * (where it was found); or why it can't be typed. Without it a login step fails.
   */
  vaultLogin?: (login: string, ref: string, url: string | null) => Promise<VaultTyping | string>;
  /** Every look, as it happens (the caller keeps the last one). */
  onLook?: (o: ScreenObservation) => void;
}

/** The browser as a `ScreenSurface`. */
export function browserSurface(options: BrowserSurfaceOptions): ScreenSurface {
  const { link } = options;
  const seen = (o: ScreenObservation | null) => {
    if (o) options.onLook?.(o);
    return o;
  };
  return {
    async observe() {
      const r = await link.act(LOOK);
      if (!r.ok) throw new Error(r.text);
      const o = seen(observationOf(r.data));
      if (!o) throw new Error("the browser didn't return the page");
      return o;
    },
    async perform(action, { settle: wait }): Promise<ScreenActOutcome> {
      let commands: BrowserBatchCommand[];
      let vault: VaultTyping | null = null;
      if (action.kind === "type_secret" && "login" in action) {
        // Released only now, on the page it goes into: a one-use key lives two minutes on the computer.
        const ready = options.vaultLogin
          ? await options
              .vaultLogin(action.login, ref(action.at), action.url)
              .catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
          : "this browser can't type Vault logins";
        if (typeof ready === "string") return { ok: false, error: ready };
        vault = ready;
        commands = [ready.command];
      } else if (action.kind === "drag" && !(isPoint(action.from) && isPoint(action.to))) {
        // Its element ends are measured on the page first: where the pointer goes depends on it.
        let measure: ReturnType<typeof dragMeasure>;
        try {
          measure = dragMeasure(action);
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
        const ends = measure.ends(await link.batch(measure.commands));
        if (typeof ends === "string") return { ok: false, error: ends };
        commands = dragCommands(ends.from, ends.to);
      } else {
        try {
          commands = actionCommands(action, options.secretSite ?? (() => null));
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
      }
      const first = LATE.has(action.kind) ? settleLate : settle;
      const after = [first, loaded];
      const all = wait ? [...commands, ...after, ...settledAndCleared(action.kind === "open"), LOOK] : commands;
      const replies = await link.batch(all);
      // The action's own commands must all have gone through.
      for (let i = 0; i < commands.length; i++) {
        const r = replies[i];
        if (!r) return { ok: false, error: "the browser stopped before the action" };
        if (!r.ok && !(commands[i] as BrowserBatchCommand).tolerate) {
          return { ok: false, error: vault ? vault.refused(r.text) : r.text };
        }
      }
      if (vault) await vault.typed().catch(() => undefined);
      const last = wait ? replies[all.length - 1] : undefined;
      const cleared = wait ? clearedOf(replies[commands.length + after.length + CLEARED]) : undefined;
      return {
        ok: true,
        observation: last?.ok ? seen(observationOf(last.data)) : null,
        ...(vault ? { typed: vault.label } : {}),
        ...(cleared ? { cleared } : {}),
      };
    },
    capture: () => link.capture(),
  };
}
