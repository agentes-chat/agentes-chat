import {
  type BrowserAction,
  type BrowserCommand,
  type BrowserRisk,
  PAGE_KEYS,
} from "@agenteschat/adapters/browser-device";

import { type Gesture, pageCursor } from "./cursor";
import {
  CONTROLS,
  clean,
  defaultSubmitter,
  dialogFor,
  fill,
  fits,
  formFor,
  isNamed,
  LISTED,
  type Look,
  linkFor,
  look,
  named,
  type Place,
  rendered,
  roots,
  SECRET,
  samePage,
  takes,
  trigger,
} from "./dom";
import { choose, keyed, press, pressEscape, slide } from "./events";
import { drawFace } from "./face";
import { type Listed, listed } from "./listing";
import { controlRisk } from "./risk";
import { controlKey, controlOf, counted, type Learned, mapLines, ofInterface, type SiteMap, wayTo } from "./site-map";
import { type Actor, type Control, familyOf, newActor, type Shown, Stage } from "./stage";

type OnControl = Extract<BrowserCommand, { ref: string }>;
type Reviewed = { risk?: BrowserRisk; link?: string };
/**
 * One action on one control. It acts at once, unless the page shows a critical consequence or a way out of the site and
 * nobody `reviewed` that: then it answers `needs` and keeps the control for the go-ahead that may come (`held`).
 */
type Act = {
  kind: "do";
  command: OnControl;
  on?: string;
  among?: string;
  /** The same each time this one step is tried, and what `held` names later. */
  step: string;
  /** What the plan's next step names. "": nothing. None: that step isn't written yet. */
  after?: string;
  /** Steps that wait behind it, and for how long the next one may take to come. 0: it was the last. */
  behind?: number;
  rest?: number;
  /** Only look. */
  dry?: boolean;
  held?: string;
  reviewed?: Reviewed;
};
export type PageTask = {
  origin: string;
  handle: string;
} & (
  | { kind: "show"; name: string; takeOver: string; face: number[]; color: string; from: number }
  | { kind: "hide" | "check" | "dismiss" | "snap" }
  /** The list of those this can be done to. */
  | { kind: "controls"; action: BrowserAction }
  /** `idle`: once the page has nothing more to do. */
  | { kind: "pulse"; idle?: boolean }
  /** The page in at most `room` characters: whole, or what changed since this agent last saw it. */
  | { kind: "read"; room: number; changes?: boolean; known?: SiteMap }
  | { kind: "has"; words: string }
  | { kind: "say"; words: string }
  | { kind: "scroll"; pixels: number }
  | Act
);
export type PageResult =
  | {
      ok: true;
      text: string;
      /** Nothing was done yet: where it leads and what it risks. */
      needs?: Reviewed & { ref: string };
      /** Not there now. `text` says what to answer when it doesn't come. */
      missing?: boolean;
      /** Another agent is in the middle of its steps there, or the page is still answering the last one. */
      waiting?: boolean;
      /** Nothing was done: what the next step names decides this one, and it isn't known yet (`after`). */
      asks?: boolean;
      /** The first number free for a new ref. */
      next?: number;
      /** What clicks on this page turned out to open, since this was last told. */
      learned?: Learned[];
      /** How often the page changed so far. */
      changes?: number;
      /** How many things on the page say they are loading (of an action: just before it). */
      busy?: number;
    }
  | { ok: false; text: string; unnamed?: boolean };

type Entry = {
  element: HTMLElement;
  kind: string;
  label: string;
  fingerprint: string;
  submitter?: HTMLElement;
  review?: string;
  /** Which of several alike it is, as the list it was read in had them. */
  place?: Place;
};
type Found = { ref: string; entry: Entry };
type Seen = { href: string; controls: Map<string, string>; text: string[] };
/** The step an agent is at, for as long as it takes. */
type Step = {
  id: string;
  from: number;
  /** What was clicked to get to its control, and when: what another agent turned off, or what holds it. */
  tried: Map<HTMLElement, number>;
  found?: Found;
  /** The list it opened to choose in, by its name. */
  list?: string;
  /** It closed a menu that covered the page. */
  uncovered?: boolean;
};
/** One agent on this page: its own cursor, handles and memory of what it saw. */
type Seat = {
  name: string;
  cursor: ReturnType<typeof pageCursor>;
  face: HTMLCanvasElement;
  /** Its place among the others (`stage.ts`). */
  actor: Actor<HTMLElement>;
  refs: Map<string, Entry>;
  ids: WeakMap<HTMLElement, string>;
  next: number;
  seen?: Seen;
  /** What each field held as it was last shown, until this agent does something itself. */
  saw: Map<string, string>;
  /** What it used last, and when. */
  last?: { el: HTMLElement; name: string; at: number };
  /** The openers of the site's map it was told about. */
  told: Set<string>;
  /** When it was last shown the page. */
  looked: number;
  /** The words by which it last told one from several, in the steps it is at. */
  among?: string;
  held?: Found & { id: string };
  step?: Step;
};
type PageState = {
  chip: HTMLElement;
  shadow: ShadowRoot;
  faces: HTMLElement;
  names: HTMLElement;
  seats: Map<string, Seat>;
  /** How often anything on the page changed, and how often something that says what a control is or holds. */
  changes: number;
  moves: number;
  stage: Stage<HTMLElement>;
  /** The last click on each control, by its name: a page may draw it again. */
  clicks: Map<string, { el: HTMLElement; seat: Seat; at: number }>;
  /** The last click the page may answer, with the menus and the controls there were before it. */
  clicked?: { opener: Entry; at: number; layers: Set<HTMLElement>; names: Set<string> };
  /** What showed each control that wasn't there, by the control's name. */
  inside: Map<string, Entry>;
  /** What opens each control the page keeps in a closed part. Null: more than one does. */
  closed: Map<string, Entry | null>;
  /** How to know a control that was clicked, or that was on, after the page drew it again. */
  entries: WeakMap<HTMLElement, Entry>;
  known?: SiteMap;
  learned: Learned[];
  /** Who moved the page last: with others at work the window doesn't jump from one to the other. */
  scrolled?: { seat: Seat; at: number };
  dispose: () => void;
};
const world = globalThis as typeof globalThis & { agentesTab?: PageState };
type Good = Extract<PageResult, { ok: true }>;
const success = (text: string, more: Partial<Good> = {}): Good => ({ ok: true, text, ...more });
const reject = (text: string): PageResult => ({ ok: false, text });
const waiting = () => success("", { waiting: true });
const missing = (text: string) => success(text, { missing: true });
const stale = () => reject("The tab or control changed. Read the page again.");
const replaced = () =>
  reject(
    "That control isn't there any more. If a menu or a panel held it, open that and name the control with on, in the same call.",
  );
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The page's address for what is on it. A hash that isn't a route is only where it keeps its state or its place. */
const here = () => samePage(location.href);

const busy = () =>
  document.querySelectorAll('[aria-busy="true"],[role="progressbar"]:not([aria-valuenow])').length +
  (document.readyState === "loading" ? 1 : 0);

const STATES = ["aria-expanded", "aria-pressed", "aria-selected", "aria-checked"];
const isOn = (el: HTMLElement) =>
  STATES.some((a) => el.getAttribute(a) === "true") ||
  !["false", null].includes(el.getAttribute("aria-current")) ||
  (el instanceof HTMLInputElement && el.type === "radio" && el.checked);
const expanded = (el: HTMLElement) => el.getAttribute("aria-expanded") === "true";
const written = (el: HTMLElement) => el.matches("input,textarea,select") || el.isContentEditable;
const plain = (name: string) => clean(name).toLowerCase();
const say = (name: string) => `“${name.slice(0, 80)}”`;

/** What says what a control is or holds. A page that plays changes its styles and texts all the time. */
const TELLING = [
  ...[...STATES, "aria-current", "aria-hidden", "aria-disabled", "aria-label", "aria-valuenow"],
  ...["data-state", "disabled", "hidden", "value", "checked", "open", "inert"],
];

/** The one button in the corner of the page, for however many agents are on it. */
function sharedPage(takeOver: string): PageState {
  const chip = document.createElement("div");
  chip.style.cssText =
    "all:initial!important; position:fixed!important; bottom:16px!important; right:16px!important; z-index:2147483647!important; display:block!important; color-scheme:light dark!important";
  const shadow = chip.attachShadow({ mode: "closed" });
  const button = document.createElement("button");
  button.type = "button";
  button.style.cssText =
    "display:flex;gap:8px;align-items:center;max-width:85vw;overflow-wrap:anywhere;flex-wrap:wrap;border:1px solid color-mix(in srgb,CanvasText 14%,transparent);border-radius:14px 14px 14px 4px;background:Canvas;color:CanvasText;padding:8px 12px;box-shadow:0 6px 22px #0002,0 1px 3px #0001;font:500 13px/20px system-ui;cursor:pointer";
  const faces = document.createElement("span");
  faces.style.cssText = "display:flex;gap:4px";
  const names = document.createElement("bdi");
  names.style.opacity = "0.75";
  const take = document.createElement("strong");
  take.textContent = takeOver;
  button.append(faces, names, take);
  shadow.append(button);
  const observer = new MutationObserver(() => state.changes++);
  const moved = () => state.moves++;
  const telling = new MutationObserver((records) => {
    const drawn = (nodes: NodeList) => Array.from(nodes).some((node) => node instanceof Element);
    if (records.some((r) => r.type === "attributes" || drawn(r.addedNodes) || drawn(r.removedNodes))) moved();
  });
  const dispose = () => {
    if (world.agentesTab === state) delete world.agentesTab;
    window.removeEventListener("pagehide", dispose);
    for (const event of ["input", "change"]) document.removeEventListener(event, moved, true);
    observer.disconnect();
    telling.disconnect();
    for (const seat of state.seats.values()) seat.cursor.remove();
    chip.remove();
  };
  const state: PageState = {
    chip,
    shadow,
    faces,
    names,
    seats: new Map(),
    changes: 0,
    moves: 0,
    stage: new Stage<HTMLElement>({
      isOn,
      shows: (el) => el.isConnected && rendered(el),
      contains: (outer, inner) => outer.contains(inner),
      parent: (el) => el.parentElement,
      now: (el) => {
        const entry = el.isConnected ? undefined : state.entries.get(el);
        return entry ? drawnAgain(look(), entry) : el.isConnected ? el : undefined;
      },
    }),
    clicks: new Map(),
    inside: new Map(),
    closed: new Map(),
    entries: new WeakMap(),
    learned: [],
    dispose,
  };
  button.addEventListener("click", (event) => {
    const [handle] = state.seats.keys();
    if (!event.isTrusted || world.agentesTab !== state) return;
    dispose();
    void chrome.runtime.sendMessage({ type: "takeOver", handle }).catch(() => {});
  });
  document.documentElement.append(chip);
  observer.observe(document, { childList: true, subtree: true, attributes: true, characterData: true });
  telling.observe(document, { childList: true, subtree: true, attributeFilter: TELLING });
  for (const event of ["input", "change"]) document.addEventListener(event, moved, true);
  // A document restored from the back/forward cache must not retain its previous indicator or controls.
  window.addEventListener("pagehide", dispose, { once: true });
  world.agentesTab = state;
  return state;
}

function drawChip({ seats, faces, names }: PageState) {
  const all = [...seats.values()];
  faces.replaceChildren(...all.slice(0, 4).map((seat) => seat.face));
  const [first, ...others] = all;
  names.textContent = `${first?.name ?? ""}${others.length ? ` +${others.length}` : ""}`;
}

/**
 * Runs only in the top frame’s isolated world. There is no page-to-worker bridge or script from the agent.
 * References point to actual nodes in this document, never a CSS selector. What an action checks and what it does are
 * one uninterrupted piece, so agents that share the page never see each other's half-done one.
 */
export async function onPage(task: PageTask): Promise<PageResult> {
  const result = await answer(task);
  const learned = world.agentesTab?.learned.splice(0);
  return result.ok && learned?.length ? { ...result, learned } : result;
}
async function answer(task: PageTask): Promise<PageResult> {
  if (window !== window.top || location.origin !== task.origin || !/^https?:$/.test(location.protocol)) return stale();
  if (task.kind === "show") return sit(task);
  const state = world.agentesTab;
  const seat = state?.seats.get(task.handle);
  if (!state || !seat) return stale();
  if (task.kind === "hide") {
    state.seats.delete(task.handle);
    state.stage.actors.delete(seat.actor);
    seat.cursor.remove();
    if (state.seats.size) drawChip(state);
    else state.dispose();
    return success("");
  }
  if (task.kind === "dismiss") {
    seat.cursor.clear();
    seat.held = undefined;
    return success("");
  }
  if (!state.chip.isConnected) return reject("The sharing indicator disappeared. Stop and share again.");
  switch (task.kind) {
    case "check":
      return success(document.title.slice(0, 160));
    case "pulse":
      // Work the page still has to do comes first: a busy one answers a click late.
      if (task.idle && !document.hidden) await new Promise((resolve) => requestIdleCallback(resolve, { timeout: 200 }));
      return success("", { changes: state.changes, busy: busy() });
    case "say":
      seat.cursor.say(task.words);
      return success("");
    case "snap":
      return snap(state);
    case "scroll":
      void seat.cursor.travel(null, task.pixels < 0 ? "up" : "down");
      window.scrollBy({ top: task.pixels, behavior: "instant" });
      return success(`Scrolled to ${Math.round(window.scrollY)}.`);
    case "has":
      return patiently(state, seat, () => (says(task.words) ? success("") : missing("")));
    case "controls": {
      const page = look();
      const fitting = [...page.controls((el) => fits(task.action, el))].slice(0, LISTED);
      const all = [...lines(seat, page, fitting)].map(([, line]) => line);
      return success(all.join("\n").slice(0, 20_000), { next: seat.next });
    }
    case "read":
      return read(state, seat, look(), task);
    case "do":
      return act(state, seat, task);
  }
}

function sit(task: Extract<PageTask, { kind: "show" }>): PageResult {
  const old = world.agentesTab;
  if (old && !old.chip.isConnected) old.dispose();
  const state = world.agentesTab ?? sharedPage(task.takeOver);
  const title = success(document.title.slice(0, 160));
  // The page moved without a new document: what the agent knows of it stays.
  if (state.seats.has(task.handle)) return title;
  const face = drawFace(task.face, 24);
  const name = task.name.slice(0, 32);
  const actor = newActor<HTMLElement>();
  state.stage.actors.add(actor);
  state.seats.set(task.handle, {
    name,
    cursor: pageCursor(state.shadow, name, face, task.color, state.seats.size),
    face,
    actor,
    refs: new Map(),
    ids: new WeakMap(),
    saw: new Map(),
    looked: 0,
    told: new Set(),
    next: task.from,
  });
  drawChip(state);
  return title;
}

function snap(state: PageState): PageResult {
  for (const other of state.seats.values()) other.cursor.clear();
  const page = look();
  const blocked = roots().some((root) =>
    Array.from(
      root.querySelectorAll<HTMLElement>(`${SECRET},iframe,frame,fencedframe,object,embed,input,textarea,select`),
    ).some((el) => rendered(el) && (!el.matches("input,textarea,select") || page.sensitive(el))),
  );
  return blocked ? reject("This page has private or embedded fields. Ask the person to take over.") : success("");
}

function says(text: string) {
  const page = look();
  const loose = (s: string) => s.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
  const words = loose(text);
  return (
    loose(page.pageText(200_000)).includes(words) ||
    [...page.controls()].some((el) => loose(page.label(el)).includes(words))
  );
}

/** How long one visit waits for what isn't there or isn't its turn, before the worker sends the step again. */
const VISIT_MS = 240;
/**
 * Tries again as the page changes. In a tab nobody sees timers are slow: there it tries once, and the worker, whose
 * own aren't, asks again.
 */
async function patiently(state: PageState, seat: Seat, attempt: () => PageResult | Promise<PageResult>) {
  const end = performance.now() + (document.hidden ? 0 : VISIT_MS);
  let result = await attempt();
  let looked = performance.now();
  let { changes } = state;
  while (result.ok && (result.missing || result.waiting) && performance.now() < end) {
    await pause(result.waiting ? 8 : 24);
    if (world.agentesTab !== state || ![...state.seats.values()].includes(seat)) return stale();
    // Styles alone can show a control, which the count of changes doesn't tell.
    if (!result.waiting && state.changes === changes && performance.now() - looked < 200) continue;
    looked = performance.now();
    changes = state.changes;
    result = await attempt();
  }
  return result.ok && (result.missing || result.waiting) ? { ...result, busy: busy(), changes: state.changes } : result;
}

/** A control as the page's stage knows it. */
const PLACES = `[role="tab"],[role="option"],[role="treeitem"],[role="row"],[role="gridcell"],[role="menuitemradio"],[aria-selected],[aria-expanded],[aria-current]`;
function describe(page: Look, el: HTMLElement): Control {
  const [kind, label] = [page.kind(el), page.label(el)];
  const series = /(\p{L}+)[\s.:#-]+\d+$/u.exec(label)?.[1];
  return {
    family: familyOf(kind, label),
    // A step of one instrument is like that of another, drawn the same.
    ...(series ? { shape: `${kind} ${series} # ${el.classList[0] ?? ""}` } : {}),
    // “Pattern A”, “Page 2”: where one is, though the page only says that it is pressed.
    place: el.matches(PLACES) || (el.hasAttribute("aria-pressed") && /(^|\s)(\p{Lu}|\d{1,2})$/u.test(label)),
    name: `${kind} ${label}`,
    holds: page.holds(el),
  };
}
const pieceOf = (page: Look, el: HTMLElement) => ({ el, ...describe(page, el) });
/** All the controls there are now, and which are on. */
function shown(page: Look): Shown<HTMLElement> {
  const controls = new Map(page.all().map((el) => [el, describe(page, el)]));
  return { controls, on: new Set([...controls.keys()].filter(isOn)) };
}

const LAYERS = `[role="menu"],[role="listbox"],[role="dialog"],[role="alertdialog"],dialog[open],[popover]`;
const layers = () => Array.from(document.querySelectorAll<HTMLElement>(LAYERS)).filter(rendered);
/** The one box these all came in, apart from what showed them. */
function boxOf([first, ...others]: HTMLElement[], opener: HTMLElement): HTMLElement | undefined {
  let box: HTMLElement | null | undefined = first;
  while (box && !others.every((el) => box?.contains(el))) box = box.parentElement;
  return box && !box.contains(opener) ? box : undefined;
}
/** One that keeps everything under it from being used: a list that is always there, or a panel's own menu, doesn't. */
const coveringMenu = () =>
  document.querySelector('body > [aria-hidden="true"], body > [inert]')
    ? layers().find((el) => el.matches('[role="menu"],[role="listbox"]'))
    : undefined;

/** Once the page answered a click: where that leaves each agent, and what the click opens. */
function digest(state: PageState, page: Look) {
  if (!state.stage.pending) return;
  const after = shown(page);
  const did = state.stage.settled(after);
  if (!did || !state.clicked) return;
  const { layers: before, opener, names } = state.clicked;
  // What went away as it closed is in it as much as what comes when it opens.
  if (did.before.on.has(did.piece.el) && !isOn(drawnAgain(page, opener) ?? did.piece.el)) {
    const now = new Set([...after.controls.keys()].map((el) => controlKey(page.kind(el), page.label(el))));
    for (const key of names) if (!now.has(key)) state.inside.set(plain(controlOf(key)[1]), opener);
  }
  const layer = layers().find((el) => !before.has(el) && did.shown.some((control) => el.contains(control)));
  // Many a menu is a plain box, which only a click outside it tells from a panel that stays.
  const by = keyOf(opener);
  const fresh = did.shown.filter(
    (el) => !did.before.controls.has(el) && controlKey(page.kind(el), page.label(el)) !== by,
  );
  const el = layer ?? boxOf(fresh, did.piece.el);
  const [one] = layer ? did.shown.filter((control) => layer.contains(control)) : fresh;
  if (el && one) {
    state.entries.set(one, placed(page, one));
    state.stage.opens(did.by, { el, one, by }, !!layer);
  }
  opened(state, page, did.shown);
}
/** An answer that takes longer is somebody else's, or the page's own. */
const ANSWERS_MS = 2_000;
/** Controls that weren't there before the last click are what it opens. */
function opened(state: PageState, page: Look, controls: HTMLElement[]) {
  const { clicked } = state;
  if (!clicked || performance.now() - clicked.at > ANSWERS_MS) return;
  const { opener, names } = clicked;
  const fresh = new Map(controls.map((el) => [controlKey(page.kind(el), page.label(el)), el]));
  for (const key of names) fresh.delete(key);
  if (!fresh.size) return;
  state.clicked = undefined;
  for (const el of fresh.values()) state.inside.set(plain(page.label(el)), opener);
  if (!ofInterface(opener.kind, opener.label)) return;
  const opens = counted([...fresh.keys()].filter((key) => ofInterface(...controlOf(key))));
  // Many at once are another page, or data.
  if (opens.length && opens.length <= 80) state.learned.push({ by: keyOf(opener), opens });
}

function clickOn(state: PageState, seat: Seat, page: Look, el: HTMLElement, count = 1) {
  const piece = pieceOf(page, el);
  if (!state.stage.isPlain(piece)) {
    const [before, opener, now] = [shown(page), placed(page, el), performance.now()];
    const names = new Set([...before.controls.keys()].map((e) => controlKey(page.kind(e), page.label(e))));
    state.stage.clicks(seat.actor, piece, before, now, state.moves);
    state.clicked = { opener, names, at: now, layers: new Set(layers()) };
    state.entries.set(el, opener);
  }
  state.clicks.set(piece.name, { el, seat, at: performance.now() });
  state.stage.clicked(seat.actor, el, performance.now());
  press(el);
  // The first of two clicks can redraw the control: there is nothing left to click then.
  if (count === 2 && el.isConnected) press(el, 2);
}

function refFor(seat: Seat, page: Look, el: HTMLElement, place?: Place) {
  let ref = seat.ids.get(el);
  if (!ref) {
    ref = `e${seat.next++}`;
    seat.ids.set(el, ref);
  }
  seat.refs.set(ref, entryOf(page, el, place ?? seat.refs.get(ref)?.place));
  return ref;
}
const entryOf = (page: Look, element: HTMLElement, place?: Place): Entry => ({
  element,
  kind: page.kind(element),
  label: page.label(element),
  fingerprint: fingerprint(page, element),
  submitter: defaultSubmitter(element),
  ...(place ? { place } : {}),
});
/** The same, for finding it again among those alike: this asks about every control of the page. */
const placed = (page: Look, el: HTMLElement) => entryOf(page, el, page.place(el));

const keyOf = ({ kind, label }: Entry) => controlKey(kind, label);

/** Alike in all that a handle stands for. The id says little: many pages make a new one each time they draw it. */
function sameAs(page: Look, el: HTMLElement, { fingerprint: print }: Entry) {
  const [now, was] = [fingerprint(page, el), print].map((p) => JSON.stringify(JSON.parse(p).toSpliced(ID, 1)));
  return now === was;
}
/** The same control after the page drew it again: the only one alike, or of several the one in its place. */
function drawnAgain(page: Look, entry: Entry): HTMLElement | undefined {
  const { element, kind, label, place } = entry;
  if (element.isConnected) return element;
  const same = page.namesakes(kind, label);
  const alike = same.filter((el) => sameAs(page, el, entry));
  if (!place) return alike.length === 1 ? alike[0] : undefined;
  if (same.length === place.of) return alike.find((el) => el === same[place.at]);
  // One came or went: only the words by it still tell.
  const [one, more] = place.by ? standing(page, alike, place.by, true) : [];
  return more || alike.length < 2 ? undefined : one;
}

function* lines(seat: Seat, page: Look, controls: HTMLElement[]) {
  // A control the page drew again keeps the handle the agent knows.
  for (const [ref, was] of seat.refs) {
    if (was.element.isConnected || page.namesakes(was.kind, was.label).every((el) => seat.ids.has(el))) continue;
    const el = drawnAgain(page, was);
    if (el && !seat.ids.has(el)) seat.ids.set(el, ref);
  }
  function* each(): Generator<Listed> {
    for (const el of controls) {
      const [kind, label, holds, place] = [page.kind(el), page.label(el), page.holds(el), page.place(el)];
      if (written(el)) seat.saw.set(`${kind} ${label}`, holds);
      yield { ref: () => refFor(seat, page, el, place), kind, label, holds, by: place?.by };
    }
  }
  yield* listed(each());
}

const PART = { controls: 60, text: 3_000 };
/** The part of the page a control or a heading stands in: as much around it as says what it belongs to. */
function readAround(seat: Seat, page: Look, el: HTMLElement, others: HTMLElement[] = [], name = page.label(el)) {
  let part: HTMLElement = el;
  while (part.parentElement && part !== document.body && !others.every((o) => part.contains(o)))
    part = part.parentElement;
  for (let up = part.parentElement; up && up !== document.body; up = up.parentElement) {
    if (up.querySelectorAll(CONTROLS).length > PART.controls * 1.5 || page.plainText(up, PART.text).length >= PART.text)
      break;
    part = up;
  }
  const own = Array.from(part.querySelectorAll<HTMLElement>(CONTROLS)).filter(page.usable);
  if (!own.includes(el) && page.usable(el)) own.unshift(el);
  const list = [...lines(seat, page, own)].slice(0, PART.controls).map(([, line]) => line);
  void seat.cursor.skim([el]);
  return success(`Around ${say(name)}:\nControls:\n${list.join("\n")}\nText:\n${page.plainText(part, PART.text)}`, {
    next: seat.next,
  });
}

/** The one of these it just used, or that is on now. Else the part that holds them all, or each one's when that is most of the page. */
function readAll(seat: Seat, page: Look, all: HTMLElement[]): PageResult {
  const on = all.filter(isOn);
  const one = all.find((el) => el === seat.last?.el) ?? (on.length === 1 ? on[0] : undefined);
  const [first, ...others] = one ? [one] : all;
  if (!first) return stale();
  const together = readAround(seat, page, first, others);
  if (!others.length || together.text.split("\n").length < PART.controls) return together;
  const parts = all.slice(0, 3).map((el) => readAround(seat, page, el));
  return success(parts.map((part) => part.text).join("\n"), { next: seat.next });
}

/** The first place on the page that says these words. `only`: these and no others. */
function wording(page: Look, words: string, only = false): HTMLElement | undefined {
  const wanted = plain(words);
  if (!wanted) return;
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const { data, parentElement: el } = texts.currentNode as Text;
    if (only) {
      if (el && plain(data) === wanted && page.visible(el)) return el;
      continue;
    }
    // A heading is often drawn in pieces.
    const said = data.trim() && el && (plain(data).includes(wanted) ? el : el.parentElement);
    if (said && page.visible(said) && plain(page.plainText(said, 400)).includes(wanted)) return said;
  }
}

/** Where each of the others is now: what it used last, and what it has selected or open. */
function whereabouts(state: PageState, seat: Seat): string {
  const all = [...state.seats.values()].flatMap((other) => {
    if (other === seat || !other.last || performance.now() - other.last.at > 60_000) return [];
    const on = [...other.actor.choices.values()].filter(
      ({ piece, marked, seen }) => marked && !seen && piece.el !== other.last?.el && !state.stage.isPlain(piece),
    );
    const places = on.slice(-3).map(({ piece }) => say(state.entries.get(piece.el)?.label ?? piece.family));
    return [`${other.name} at ${say(other.last.name)}${places.length ? ` with ${places.join(", ")} on` : ""}`];
  });
  return all.length ? `Where they are now: ${all.join(". ")}.\n` : "";
}

/** What a control opens and closes, where the page says it: a menu, a panel, a section folded up. */
const partOf = (toggle: HTMLElement) =>
  toggle.localName === "summary"
    ? toggle.parentElement
    : document.getElementById(toggle.getAttribute("aria-controls") ?? toggle.getAttribute("popovertarget") ?? "");
/**
 * What is in the parts the page can open: from an open one, to open it again if somebody closes it, and from a closed
 * one what it keeps ready, as the page's own map of itself. A page that draws a part only once it opens says nothing.
 */
function parts(state: PageState, page: Look, all: HTMLElement[]): SiteMap {
  const map: SiteMap = {};
  const inner = look(true);
  state.closed.clear();
  for (const toggle of all) {
    const part = partOf(toggle);
    if (!part || part.contains(document.body)) continue;
    const opener = placed(page, toggle);
    if (page.visible(part) && (toggle.localName !== "summary" || part.hasAttribute("open"))) {
      for (const el of all) if (el !== toggle && part.contains(el)) state.inside.set(plain(page.label(el)), opener);
      continue;
    }
    const holds = Array.from(part.querySelectorAll<HTMLElement>(CONTROLS)).filter(
      (el) => el !== toggle && inner.usable(el) && comesWith(part, el),
    );
    for (const el of holds) {
      const name = plain(inner.label(el));
      state.closed.set(name, state.closed.has(name) ? null : opener);
    }
    const names = holds.map((el) => [inner.kind(el), inner.label(el)] as const).filter((name) => ofInterface(...name));
    const opens = counted(names.map((name) => controlKey(...name)));
    if (opens.length && opens.length <= PART.controls) map[keyOf(opener)] = { opens, at: 0 };
  }
  return map;
}
/** It shows once the part around it does: nothing between them, or itself, is hidden on its own. */
function comesWith(part: HTMLElement, el: HTMLElement) {
  for (let up: HTMLElement | null = el; up && up !== part; up = up.parentElement)
    if (up.matches('[hidden],[inert],[aria-hidden="true"]') || getComputedStyle(up).display === "none") return false;
  return true;
}

const LINES = 250;
/** Handles kept with those of controls that left the page, which may be drawn again. */
const KEPT = 2_000;
/** A control keeps its handle for as long as it is on the page, so an agent goes on with the ones it knows. */
function read(
  state: PageState,
  seat: Seat,
  page: Look,
  { room: whole, changes = false, known }: Extract<PageTask, { kind: "read" }>,
): PageResult {
  const { stage } = state;
  digest(state, page);
  const now = shown(page);
  const all = [...now.controls.keys()];
  opened(state, page, all);
  stage.shows(seat.actor, now);
  seat.looked = performance.now();
  // Its steps are over: nobody waits for it now.
  if (changes) {
    stage.goesOn(seat.actor, performance.now(), 0);
    seat.among = undefined;
  }
  for (const el of now.on) if (!state.entries.has(el)) state.entries.set(el, placed(page, el));
  // What a click showed says more than what is written ready: a page often fills a menu as it opens.
  const site = { ...parts(state, page, all), ...(known ?? state.known) };
  state.known = site;
  // What it was told of before stays good, listed again or not: a long page's controls don't all fit.
  if (seat.refs.size > KEPT)
    for (const [ref, { element }] of seat.refs) if (!element.isConnected) seat.refs.delete(ref);
  const controls = new Map<string, string>();
  let used = 0;
  let more = all.length > LISTED;
  const names = new Set(all.map((el) => controlKey(page.kind(el), page.label(el))));
  const inside = mapLines(site, names, seat.told);
  const map = inside.length
    ? `\nWhat opens what here (not on the page now: name it, and what opens it is opened first):\n${inside.join("\n")}`
    : "";
  const where = whereabouts(state, seat);
  const room = whole - map.length - where.length;
  for (const [key, line] of lines(seat, page, all)) {
    if (controls.size >= LINES || used > room * 0.6) {
      more = true;
      break;
    }
    controls.set(key, line);
    used += line.length + 1;
  }
  const text = page.pageText(Math.max(500, room - used - 300), false).split("\n");
  const before = seat.seen;
  seat.seen = { href: here(), controls, text };
  const next = seat.next;
  const place = `${where}${location.origin} | ${clean(document.title)}`;
  const rest = more
    ? "\nThe page has more controls than fit here. Name one with on, or read with on for the part around it."
    : "";
  const elements = (refs: string[]) => refs.flatMap((ref) => seat.refs.get(ref)?.element ?? []);
  if (changes && before && before.href === here()) {
    const drawn = [...controls].filter(([ref, line]) => before.controls.get(ref) !== line);
    const gone = [...before.controls.keys()].filter((ref) => !controls.has(ref));
    const old = new Set(before.text);
    const kept = new Set(text);
    const added = text.filter((line) => !old.has(line));
    const lost = before.text.filter((line) => !kept.has(line));
    void seat.cursor.skim(elements(drawn.map(([ref]) => ref)));
    const parts = [
      drawn.length && `Controls new or changed:\n${drawn.map(([, line]) => line).join("\n")}`,
      gone.length && `Controls gone: ${gone.slice(0, 40).join(" ")}${gone.length > 40 ? " and more" : ""}`,
      added.length && `Text added:\n${added.join("\n")}`,
      lost.length && `Text gone:\n${lost.slice(0, 12).join("\n").slice(0, 600)}`,
    ].filter(Boolean);
    if (!parts.length) return success(`${place}\nNothing on the page changed.${map}`, { next });
    const changed = `${place}\nOnly this changed on the page:\n${parts.join("\n")}`;
    if (changed.length < (used + text.join("\n").length) * 0.6)
      return success(`${changed.slice(0, room)}${map}`, { next });
  }
  // A look around, each agent's own.
  const [own, refs] = [[...state.seats.values()].indexOf(seat), [...controls.keys()]];
  if (!changes) void seat.cursor.skim(elements([1, 4, 2, 5].map((i) => refs[(i * 11 + own * 5) % refs.length] ?? "")));
  const listing = `${place}\nControls:\n${[...controls.values()].join("\n")}${rest}${map}\nText:\n${text.join("\n")}`;
  return success(listing.slice(0, whole), { next });
}

const ID = 2;
function fingerprint(page: Look, el: HTMLElement) {
  const form = formFor(el);
  const submit = defaultSubmitter(el);
  return JSON.stringify([
    here(),
    el.localName,
    el.id,
    el.getAttribute("name"),
    el.getAttribute("role"),
    el.getAttribute("type"),
    el.title,
    submit && [
      page.label(submit),
      samePage(submit.formAction),
      submit.formMethod,
      submit.disabled,
      submit.id,
      submit.value,
    ],
    page.label(el),
    el instanceof HTMLInputElement && ["button", "submit"].includes(el.type) ? el.value : null,
    el.closest<HTMLAnchorElement>("a[href]")?.href,
    el instanceof HTMLButtonElement || el instanceof HTMLInputElement ? samePage(el.formAction) : null,
    form?.action,
    form?.method,
    el instanceof HTMLSelectElement
      ? Array.from(el.options)
          .slice(0, 30)
          .map((o) => [o.label, o.value, o.disabled])
      : null,
  ]);
}

/** A one-time decision applies to the form the person saw. This snapshot stays in the isolated document. */
function reviewSnapshot(page: Look, el: HTMLElement) {
  const form = formFor(el);
  const dialog = dialogFor(el);
  const inputs =
    form &&
    Array.from(form.elements).flatMap((field) => {
      if (
        !(
          field instanceof HTMLInputElement ||
          field instanceof HTMLSelectElement ||
          field instanceof HTMLTextAreaElement
        ) ||
        field.matches(':disabled,[type="hidden"]') ||
        page.sensitive(field)
      )
        return [];
      return [[field.name, field.value, field instanceof HTMLInputElement && field.checked]];
    });
  return JSON.stringify([dialog && page.plainText(dialog, 500), form && page.plainText(form, 500), inputs]);
}

function riskFor(page: Look, command: OnControl, el: HTMLElement) {
  const control = trigger(command, el);
  const form = formFor(control);
  const dialog = dialogFor(control);
  const target = linkFor(command, el);
  const path = target && URL.canParse(target) ? new URL(target).pathname : "";
  const heading = (dialog ?? form)?.querySelector('h1,h2,h3,legend,[role="heading"]');
  const context = [
    path,
    form?.id,
    form?.getAttribute("name"),
    dialog?.getAttribute("aria-label"),
    dialog && page.plainText(dialog, 280),
    heading && page.plainText(heading, 220),
  ].join(" ");
  const identity = [
    control.id,
    control.getAttribute("name"),
    control.title,
    control.getAttribute("aria-label"),
    control instanceof HTMLInputElement && ["button", "submit"].includes(control.type)
      ? control.value
      : page.plainText(control, 160),
  ].join(" ");
  return controlRisk(command, page.label(control), identity, context);
}
const leaves = (link: string | undefined) => !!link && !link.startsWith(`${location.origin}/`);
/** Clicked for an agent that didn't ask for it, to get to what it did ask for. */
function harmless(page: Look, el: HTMLElement) {
  const click = { action: "click", tab: "", ref: "" } as const;
  return !riskFor(page, click, el) && !leaves(linkFor(click, el));
}

const letters = (s: string) => s.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
/** Those of one name that stand among these words, or right after them. All, or `only` those, when no such words are there. */
function standing(page: Look, all: HTMLElement[], among: string, only = false) {
  const places = all.map((el) => ({ el, ...page.around(el, all) }));
  const inside = places.filter((p) => letters(p.inside).includes(letters(among)));
  const near = inside.length ? inside : places.filter((p) => letters(p.after).includes(letters(among)));
  return near.length || only ? near.map((p) => p.el) : all;
}

/** Where an agent goes next, and what it does there. */
type Aim = { el: HTMLElement; gesture: Gesture; act: () => PageResult | Promise<PageResult> };
/** A page draws what a click opens a moment after it. */
const DRAWS_MS = 250;
/** What another agent turned off and doesn't come on again by then won't. */
const BACK_MS = 800;
const none: ReadonlySet<HTMLElement> = new Set();

/** One step: the cursor goes there, and what it does happens as it lands, on the page as it is then. */
async function act(state: PageState, seat: Seat, task: Act): Promise<PageResult> {
  if (seat.step?.id !== task.step) seat.step = { id: task.step, from: performance.now(), tried: new Map() };
  const { step } = seat;
  return patiently(state, seat, async () => {
    const aimed = aim(state, seat, step, task);
    if (!("act" in aimed)) return aimed;
    reveal(state, seat, aimed.el);
    if (!(await seat.cursor.travel(aimed.el, aimed.gesture, task.behind))) return aimed.act();
    if (world.agentesTab !== state || seat.step !== step) return stale();
    // Everything again: others acted on the page while it was on its way.
    const still = aim(state, seat, step, task, true);
    return !("act" in still) ? still : still.el === aimed.el ? still.act() : waiting();
  });
}

const SCROLLS_MS = 1_500;
/** Brings it into sight. With another agent at work elsewhere on the page the window stays, and the cursor at its edge. */
function reveal(state: PageState, seat: Seat, el: HTMLElement) {
  const { top, bottom, left, right } = el.getBoundingClientRect();
  if (top >= 0 && left >= 0 && bottom <= innerHeight && right <= innerWidth) return;
  const { scrolled } = state;
  const now = performance.now();
  if (scrolled && scrolled.seat !== seat && now - scrolled.at < SCROLLS_MS) return;
  state.scrolled = { seat, at: now };
  el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
}

/** The command a step comes down to on this control: setting a switch is a click, and choosing in a list a choice. */
function concrete(command: OnControl, el: HTMLElement): OnControl {
  if (command.action !== "set") return command;
  const way = takes(el);
  return way === "switch"
    ? { ...command, action: "click" }
    : { ...command, action: way === "option" || way === "list" ? "select" : "fill" };
}

/** What this step does next: where and what, or an answer. `again`: the control it was on its way to is the one. */
function aim(state: PageState, seat: Seat, step: Step, task: Act, again = false): Aim | PageResult {
  const { stage } = state;
  const { actor } = seat;
  const { command, reviewed } = task;
  const now = performance.now();
  if (stage.settling(now, state.moves)) return waiting();
  const page = look();
  digest(state, page);
  if (command.action === "press" && command.key === "Escape" && command.ref === PAGE_KEYS && !task.on) {
    pressEscape(page);
    stage.goesOn(actor, now, task.rest ?? 0);
    return success("Pressed Escape.", { next: seat.next, busy: busy() });
  }
  const found = locate(state, seat, page, step, task, again);
  if (!("entry" in found)) return found;
  const { ref, entry } = found;
  step.found = found;
  const el = entry.element;
  const does = step.list ? ({ ...command, action: "click" } as const) : concrete(command, el);
  const control = trigger(does, el);
  const original = (at: Look) =>
    at.usable(el) &&
    fingerprint(at, el) === entry.fingerprint &&
    trigger(does, el) === control &&
    (control === el || (control === entry.submitter && at.usable(control)));
  if (!original(page))
    return task.held ? reject("The page changed since the person's answer. Read it and go on.") : replaced();
  if (does.action === "read") return readAround(seat, page, el);
  if (does.action === "scroll") {
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    state.scrolled = { seat, at: now };
    void seat.cursor.skim([el]);
    return success(`Scrolled to ${say(page.label(el))}.`, { next: seat.next });
  }
  const piece = pieceOf(page, el);
  const writes = does.action === "fill" || does.action === "select" || does.action === "press";
  if (!reviewed) {
    const lost = stage.lost(actor, piece, none);
    const tried = lost && step.tried.get(lost.el);
    if (lost && tried === undefined && harmless(page, lost.el)) return first(state, seat, page, step, lost.el);
    if (lost && tried !== undefined && now - tried < BACK_MS) return waiting();
    if (lost)
      return reject(
        `${say(page.label(lost.el))}, which you had selected, was turned off by somebody else and doesn't come on again. Nothing was done.`,
      );
    const off = stage.displaced(actor, piece);
    if (off)
      return reject(
        `${say(state.entries.get(off.el)?.label ?? off.family)}, which you had selected, isn't any more: somebody else selected another. Nothing was done. Select it again and go on, in the same call.`,
      );
    if (stage.waits(actor, piece, writes ? "write" : "click", now)) return waiting();
  }
  const name = page.label(control);
  const risk = riskFor(page, does, el);
  const link = linkFor(does, el);
  const gesture = does.action === "fill" || does.action === "press" ? "type" : "click";
  if (reviewed) {
    const same =
      risk === reviewed.risk && link === reviewed.link && (!entry.review || reviewSnapshot(page, el) === entry.review);
    // The option of a list it was let open is what was asked about.
    if (!same && !step.list) return reject("The page changed since the person's answer. Read it and go on.");
    if (task.dry) return success(name);
  } else {
    const critical = risk || command.risk || leaves(link);
    if (critical || task.dry) {
      reveal(state, seat, el);
      if (critical) entry.review = reviewSnapshot(page, el);
      seat.held = { id: task.step, ref, entry };
      void seat.cursor.hold(el, gesture);
      return success(name, { needs: { ref, ...(risk ? { risk } : {}), ...(link ? { link } : {}) } });
    }
  }
  const other = writes && does.action !== "press" ? movedOn(state, seat, page, el) : undefined;
  if (other) return reject(other);
  const done = (text: string): PageResult => {
    stage.goesOn(actor, performance.now(), task.rest ?? 0);
    seat.last = { el, name, at: performance.now() };
    seat.saw.clear();
    seat.held = undefined;
    return success(text, { next: seat.next, busy: was });
  };
  const was = busy();
  const click = (text: string, count = 1) => {
    clickOn(state, seat, page, el, count);
    return done(text);
  };
  if (does.action === "click" || does.action === "double_click") {
    const act = () => {
      if (step.list) return click(`Set ${say(step.list)} to ${name.slice(0, 80)}.`);
      if (command.action === "set") {
        const on = /^(on|yes|true|sim|ligad[oa]|ativad[oa]|marcad[oa]|1)$/i.test(command.text.trim());
        if (isOn(el) === on || (el instanceof HTMLInputElement && el.checked === on))
          return done(`${say(name)} is ${on ? "on" : "off"} already.`);
        return click(`Turned ${say(name)} ${on ? "on" : "off"}.`);
      }
      if (does.action === "double_click") return click(`Double-clicked ${say(name)}.`, 2);
      const already = there(state, seat, page, piece, task.after);
      if (already === null) return success("", { asks: true });
      return already ? done(already) : click(`Clicked ${say(name)}.`);
    };
    return { el, gesture, act };
  }
  return {
    el,
    gesture,
    act: async () => {
      if (does.action === "press") {
        el.focus({ preventScroll: true });
        keyed(el, does.key, page);
        return done(`Pressed ${does.key} in ${say(page.label(el))}.`);
      }
      if (takes(el) === "list") {
        if (!expanded(el)) clickOn(state, seat, page, el);
        Object.assign(step, { list: name, from: performance.now(), found: undefined });
        stage.goesOn(actor, performance.now(), ANSWERS_MS);
        return waiting();
      }
      actor.wrote.add(el);
      if (takes(el) === "slide") {
        const failed = await slide(el, does.text, page);
        return failed ? reject(failed) : done(`Set ${say(name)} to ${does.text}.`);
      }
      el.focus({ preventScroll: true });
      const root = el.getRootNode() as Document | ShadowRoot;
      if (root.activeElement !== el || !original(look())) return stale();
      const failed = does.action === "fill" ? fill(el, does.text) : choose(el, does.text);
      if (failed) return reject(failed);
      const chosen = el instanceof HTMLSelectElement ? clean(el.selectedOptions[0]?.label ?? "") : "";
      return done(does.action === "fill" ? `Filled ${say(name)}.` : `Set ${say(name)} to ${chosen.slice(0, 80)}.`);
    },
  };
}

/**
 * Why a click here would undo what it is for: another agent turned it on since this one looked, or it is the one that is
 * on. Null: only the next step tells.
 */
function there(
  { stage, clicks }: PageState,
  seat: Seat,
  page: Look,
  piece: ReturnType<typeof pieceOf>,
  after: string | undefined,
): string | null | undefined {
  const { el, name } = piece;
  if (!isOn(el)) return;
  const label = page.label(el);
  const last = clicks.get(name);
  const theirs = last && last.seat !== seat && last.at > seat.looked && (last.el === el || !last.el.isConnected);
  const open = expanded(el);
  if (!theirs && !open && !stage.isOne(piece)) return;
  if (!theirs && open) {
    if (after === undefined) return null;
    // Clicked to get to what it holds, which is there: where the page says that is, or else right after it.
    const box = partOf(el);
    const part = page.part(el, page.namesakes(page.kind(el), label));
    const holds = (next: HTMLElement) => (box ?? part.nextElementSibling)?.contains(next);
    if (!after || !named(page, "click", after).some(holds)) return;
  }
  if (!stage.isPlain(piece)) stage.joins(seat.actor, piece);
  const did = open ? "opened" : "turned";
  return `${say(label)} is ${open ? "open" : "on"} already${theirs ? `: ${last.seat.name} ${did} it${open ? "" : " on"}` : ""}.`;
}

/** Another control before the step's own: what brings back this agent's place, or what holds the control. */
function first(state: PageState, seat: Seat, page: Look, step: Step, el: HTMLElement): Aim | PageResult {
  const { stage } = state;
  if (stage.waits(seat.actor, pieceOf(page, el), "click", performance.now())) return waiting();
  const act = () => {
    step.tried.set(el, performance.now());
    clickOn(state, seat, look(), el);
    stage.goesOn(seat.actor, performance.now(), BACK_MS);
    return waiting();
  };
  return { el, gesture: "click", act };
}

/** The control a step is about. Else what to do first to get to it, or what to answer. */
function locate(
  state: PageState,
  seat: Seat,
  page: Look,
  step: Step,
  task: Act,
  again: boolean,
): Found | Aim | PageResult {
  const { command, on, among } = task;
  const own = (el: HTMLElement): Found => {
    const ref = refFor(seat, page, el);
    return { ref, entry: seat.refs.get(ref) ?? entryOf(page, el) };
  };
  if (step.list && "text" in command) {
    const kinds = ["option", "menuitem", "menuitemradio", "treeitem"];
    const options = named(page, "click", command.text).filter((el) => kinds.includes(page.kind(el)));
    const [option] = options;
    if (option) return own(option);
    return missing(`The list of ${say(step.list)} has no ${say(command.text)}.`);
  }
  if (task.held)
    return seat.held?.id === task.held
      ? seat.held
      : reject("The page changed since the person's answer. Read it and go on.");
  if (again && step.found && page.usable(step.found.entry.element)) return step.found;
  if (!on) {
    const entry = seat.refs.get(command.ref);
    if (!entry) return replaced();
    const el = task.reviewed ? entry.element : drawnAgain(page, entry);
    if (!el || !page.usable(el))
      return absent(state, seat, page, step, entry.label, el ? "That control can't be used now." : undefined);
    if (el === entry.element) return { ref: command.ref, entry };
    const next = { ...entry, ...entryOf(page, el) };
    seat.ids.set(el, command.ref);
    seat.refs.set(command.ref, next);
    return { ref: command.ref, entry: next };
  }
  const found = named(page, command.action, on);
  // Of several, the only one it was shown is the one it means: another agent opened the rest since.
  const known = among ? [] : found.filter((el) => seat.ids.has(el));
  const mine = found.filter((el) => seat.actor.box?.el.contains(el));
  const all = mine.length === 1 ? mine : known.length === 1 ? known : found;
  // Words that told one row from the others hold for the steps after it: it is still at that row.
  if (among) seat.among = among;
  const there = seat.among && all.length > 1 ? standing(page, all, seat.among) : all;
  const [el, ...others] = among || there.length === 1 ? there : all;
  if (el && !others.length && command.action !== "read") return own(el);
  // To read, all called just that, or the place that says just that, before what only holds the words.
  if (command.action === "read") {
    const place = all.some((one) => isNamed(page, one, on)) ? undefined : wording(page, on, true);
    const loose = el || place ? place : wording(page, on);
    if (loose) return readAround(seat, page, loose, [], on);
    if (el) return readAll(seat, page, all);
  }
  if (!el) {
    // “set Kit = 808”, where the page has a button for each kit.
    const [button, more] =
      command.action === "set" ? standing(page, named(page, "click", command.text), on) : ([] as HTMLElement[]);
    if (button && !more && takes(button) !== "text" && letters(page.around(button, []).inside)) {
      const around = page.around(button, [button]);
      if (letters(`${around.inside}${around.after}`).includes(letters(on))) return own(button);
    }
    return absent(state, seat, page, step, on);
  }
  const list = [el, ...others].slice(0, 8).map((o) => {
    const { inside, after } = page.around(o, all);
    const where = [inside && ` in ${JSON.stringify(inside)}`, after && ` after ${JSON.stringify(after)}`];
    return `${refFor(seat, page, o)} ${page.kind(o)}${where.join("")}`;
  });
  const text = `${others.length + 1} controls are named ${say(on)}. Add in, with words that only the one you mean stands by, or use its ref:\n${list.join("\n")}`;
  return { ok: false, text, unnamed: true };
}

/** One of several alike that each open the same, as the items of a list that fill one panel. */
function alike(page: Look, el: HTMLElement) {
  const drawn = (one: HTMLElement) =>
    [describe(page, one).family, one.classList[0], one.ariaExpanded === null, one.ariaHasPopup].join();
  const like = drawn(el);
  return page.all().some((other) => other !== el && drawn(other) === like);
}

/** A control that isn't there: what brings it, as far as this page has shown or this site is known. */
function absent(state: PageState, seat: Seat, page: Look, step: Step, on: string, why?: string): Aim | PageResult {
  const label = /"(.+)"$/.exec(on)?.[1] ?? on;
  const { actor } = seat;
  const waited = performance.now() - step.from;
  const may = (el: HTMLElement | undefined) =>
    el && !step.tried.has(el) && !isOn(el) && page.usable(el) && harmless(page, el) ? el : undefined;
  const opener = state.inside.get(plain(label)) ?? state.closed.get(plain(label));
  const holds = opener && may(drawnAgain(page, opener));
  // Which one of several alike is this agent's own choice, below.
  const own = opener && actor.box?.by === keyOf(opener);
  const back = holds && (own || !alike(page, holds)) ? holds : may(state.stage.lost(actor, undefined, step.tried)?.el);
  if (back) return first(state, seat, page, step, back);
  if (state.known && waited > DRAWS_MS) {
    const names = new Map(page.all().map((el) => [controlKey(page.kind(el), page.label(el)), el]));
    const way = wayTo(state.known, new Set(names.keys()), label);
    const el = may(way ? names.get(way) : undefined);
    if (el && !alike(page, el)) return first(state, seat, page, step, el);
  }
  const menu = coveringMenu();
  if (menu && !step.uncovered) {
    const theirs = [...state.stage.actors].some(
      (a) => a !== actor && a.until > performance.now() && a.box?.el.contains(menu),
    );
    if (theirs && waited < 3_000) return waiting();
    // Its own may still be drawing what it holds.
    if (!actor.box?.el.contains(menu) || waited > DRAWS_MS) {
      step.uncovered = true;
      keyed(menu, "Escape", page);
      return waiting();
    }
  }
  return missing(why ?? `No control is named ${say(on)}.`);
}

/**
 * In a shared tab the page may stand on what somebody else selected since this agent looked: a field that holds other
 * words than it saw is no longer the one it means. Said once, so it can still write there if it does.
 */
function movedOn(state: PageState, seat: Seat, page: Look, el: HTMLElement): string | undefined {
  const [saw, now] = [seat.saw.get(`${page.kind(el)} ${page.label(el)}`), page.holds(el)];
  if (saw === undefined || saw === now || state.seats.size < 2) return;
  seat.saw.clear();
  const back = seat.last ? `Click ${say(seat.last.name)} again, or select what is yours,` : "Select what is yours";
  return `${say(page.label(el))} holds${now.slice(0, 200) || " nothing"} now, and it held${saw.slice(0, 200) || " nothing"} when you looked: somebody else selected or changed something here. Nothing was written. ${back} and then write, in the same call.`;
}
