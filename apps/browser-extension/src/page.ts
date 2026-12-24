import { type BrowserCommand, type BrowserRisk, PAGE_KEYS } from "@agenteschat/adapters/browser-device";

import { pageCursor } from "./cursor";
import {
  CONTROLS,
  clean,
  defaultSubmitter,
  dialogFor,
  editor,
  fill,
  formFor,
  type Look,
  linkFor,
  look,
  named,
  rendered,
  roots,
  SECRET,
  samePage,
  trigger,
  typed,
} from "./dom";
import { drawFace } from "./face";
import { type Listed, listed } from "./listing";
import { controlRisk } from "./risk";
import { controlKey, controlOf, counted, type Learned, mapLines, ofInterface, type SiteMap } from "./site-map";

type OnControl = Extract<BrowserCommand, { ref: string }>;
type Reviewed = { risk?: BrowserRisk; link?: string };
export type PageTask = {
  origin: string;
  handle: string;
} & (
  | { kind: "show"; name: string; takeOver: string; face: number[]; color: string; from: number }
  /** `tidy`: closes the menu somebody else left open over the page. */
  | { kind: "hide" | "check" | "dismiss" | "snap" | "tidy" | "controls" }
  /** `idle`: once the page has nothing more to do. */
  | { kind: "pulse"; idle?: boolean }
  /** The page in at most `room` characters: whole, or what changed since this agent last saw it. */
  | { kind: "read"; room: number; changes?: boolean; known?: SiteMap }
  | { kind: "has"; words: string }
  | { kind: "scroll"; pixels: number }
  /**
   * One action on one control. It acts at once, unless the page shows a critical consequence or a way out of the site
   * and nobody `reviewed` that: then it answers `needs` and keeps the control under `hold`, for the go-ahead that may
   * come (`held`). `dry`: only look.
   */
  | {
      kind: "do";
      command: OnControl;
      on?: string;
      among?: string;
      /** What the plan's next step names. */
      then?: string;
      dry?: boolean;
      hold?: string;
      held?: string;
      reviewed?: Reviewed;
    }
);
export type PageResult =
  | {
      ok: true;
      text: string;
      /** Nothing was done yet: where it leads and what it risks. */
      needs?: Reviewed & { ref: string };
      /** No control has that name now. */
      missing?: boolean;
      /** A list of the page's own was opened: the option is still to be clicked. */
      list?: boolean;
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
  label: string;
  fingerprint: string;
  submitter?: HTMLElement;
  review?: string;
  /** What was open or selected for it to show: a menu's button, a panel's tab, an item of a list. */
  openers?: Entry[];
};
type Seen = { href: string; controls: Map<string, string>; text: string[] };
/** One agent on this page: its own cursor, handles and memory of what it saw. */
type Seat = {
  name: string;
  cursor: ReturnType<typeof pageCursor>;
  face: HTMLCanvasElement;
  refs: Map<string, Entry>;
  /** The same openers, by the name of what they showed. */
  inside: Map<string, Entry[]>;
  /** The switches it clicked since it was last shown the page. */
  turned: Entry[];
  /** What else came on with its last click, as an item it added that comes selected. */
  lit: HTMLElement[];
  /** What it left on: another agent's click may turn it off, and this one goes on as if it hadn't. */
  on: Set<HTMLElement>;
  /** What was turned on again for the step it is at. */
  again?: { step: string; done: Set<Entry>; at: number };
  ids: WeakMap<HTMLElement, string>;
  next: number;
  seen?: Seen;
  /** What each field held as it was last shown, until this agent does something itself. */
  saw: Map<string, string>;
  /** What each field held in the last list, whoever did something since. */
  listed: Map<string, string>;
  /** What it clicked last, and its name. */
  clicked?: string;
  target?: HTMLElement;
  /** The openers of the site's map it was told about. */
  told: Set<string>;
  /** What this agent was shown open. */
  open: WeakSet<HTMLElement>;
  held?: { id: string; ref: string; entry: Entry };
};
type PageState = {
  chip: HTMLElement;
  shadow: ShadowRoot;
  faces: HTMLElement;
  names: HTMLElement;
  seats: Map<string, Seat>;
  changes: number;
  /** Whose click was the last on a control. */
  clicks: WeakMap<HTMLElement, Seat>;
  /** Whose click that was and what was on before it, until its effect was looked at. */
  last?: { seat: Seat; before: Set<HTMLElement> };
  /** Whose click was the last of all. */
  by?: Seat;
  /** The last control clicked, with what was on the page before it. */
  opening?: { seat: Seat; by: string; before: Set<string> };
  learned: Learned[];
  /** Who turned something on again and is about to use it: the others wait for that one action. */
  taken?: { seat: Seat; until: number };
  dispose: () => void;
};
const world = globalThis as typeof globalThis & { agentesTab?: PageState };
const success = (text: string, more: object = {}): PageResult => ({ ok: true, text, ...more });
const reject = (text: string): PageResult => ({ ok: false, text });
const stale = () => reject("The tab or control changed. Read the page again.");
const replaced = () =>
  reject(
    "That control isn't there any more. If a menu or a panel held it, open that and name the control with on, in the same call.",
  );

/** The page's address for what is on it. A hash that isn't a route is only where it keeps its state or its place. */
const here = () => samePage(location.href);

const busy = () =>
  document.querySelectorAll('[aria-busy="true"],[role="progressbar"]:not([aria-valuenow])').length +
  (document.readyState === "loading" ? 1 : 0);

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
  const dispose = () => {
    if (world.agentesTab === state) delete world.agentesTab;
    window.removeEventListener("pagehide", dispose);
    observer.disconnect();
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
    clicks: new WeakMap(),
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
 * References point to actual nodes in this document, never a CSS selector. Each task runs whole before the next one,
 * so agents that share the page never see each other's half-done action.
 */
export function onPage(task: PageTask): PageResult {
  const result = answer(task);
  const learned = world.agentesTab?.learned.splice(0);
  return result.ok && learned?.length ? { ...result, learned } : result;
}
function answer(task: PageTask): PageResult {
  if (window !== window.top || location.origin !== task.origin || !/^https?:$/.test(location.protocol)) return stale();
  if (task.kind === "show") {
    const old = world.agentesTab;
    if (old && !old.chip.isConnected) old.dispose();
    const state = world.agentesTab ?? sharedPage(task.takeOver);
    const title = success(document.title.slice(0, 160));
    // The page moved without a new document: what the agent knows of it stays.
    if (state.seats.has(task.handle)) return title;
    const face = drawFace(task.face, 24);
    const name = task.name.slice(0, 32);
    const cursor = pageCursor(state.shadow, name, face, task.color, state.seats.size);
    state.seats.set(task.handle, {
      name,
      cursor,
      face,
      refs: new Map(),
      inside: new Map(),
      turned: [],
      lit: [],
      on: new Set(),
      ids: new WeakMap(),
      saw: new Map(),
      listed: new Map(),
      open: new WeakSet(),
      told: new Set(),
      next: task.from,
    });
    drawChip(state);
    return title;
  }
  const state = world.agentesTab;
  const seat = state?.seats.get(task.handle);
  if (!state || !seat) return stale();
  if (task.kind === "hide") {
    state.seats.delete(task.handle);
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
  if (task.kind === "check") return success(document.title.slice(0, 160));
  if (task.kind === "pulse") {
    return success("", { changes: state.changes, busy: busy() });
  }
  if (task.kind === "tidy") {
    const menu = coveringMenu();
    if (menu) pressEscape(menu);
    return success("");
  }
  if (task.kind === "snap") {
    for (const other of state.seats.values()) other.cursor.clear();
    const page = look();
    const blocked = roots().some((root) =>
      Array.from(
        root.querySelectorAll<HTMLElement>(`${SECRET},iframe,frame,fencedframe,object,embed,input,textarea,select`),
      ).some((el) => rendered(el) && (!el.matches("input,textarea,select") || page.sensitive(el))),
    );
    return blocked ? reject("This page has private or embedded fields. Ask the person to take over.") : success("");
  }
  if (task.kind === "scroll") {
    seat.cursor.point(null, task.pixels < 0 ? "up" : "down");
    window.scrollBy({ top: task.pixels, behavior: "instant" });
    return success(`Scrolled to ${Math.round(window.scrollY)}.`);
  }
  const page = look();
  if (task.kind === "has") {
    const words = task.words.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
    const there = () =>
      page.pageText(200_000).normalize("NFKC").replace(/\s+/g, " ").toLowerCase().includes(words) ||
      [...page.controls()].some((el) => page.label(el).toLowerCase().includes(words));
    return success("", { missing: !there() });
  }
  if (task.kind === "controls") {
    const all = [...lines(seat, page, [...page.controls()].slice(0, LISTED))].map(([, line]) => line);
    return success(all.join("\n").slice(0, 20_000), { next: seat.next });
  }
  if (task.kind === "read") return read(seat, page, task);
  return task.kind === "do" ? act(seat, page, task) : stale();
}

const written = (el: HTMLElement) => el.matches("input,textarea,select") || el.isContentEditable;
/**
 * In a shared tab the page may stand on what somebody else selected since this agent looked: a field that holds other
 * words than it saw is no longer the one it means. Said once, so it can still write there if it does.
 */
function movedOn(seat: Seat, page: Look, el: HTMLElement): string | undefined {
  const key = `${page.kind(el)} ${page.label(el)}`;
  const [saw, now] = [seat.saw.get(key), page.holds(el)];
  if (saw === undefined || saw === now || (world.agentesTab?.seats.size ?? 0) < 2) return;
  seat.saw.clear();
  const back = seat.clicked ? `Click ${say(seat.clicked)} again, or select what is yours,` : "Select what is yours";
  return `${say(page.label(el))} holds${now.slice(0, 200) || " nothing"} now, and it held${saw.slice(0, 200) || " nothing"} when you looked: somebody else selected or changed something here. Nothing was written. ${back} and then write, in the same call with alone.`;
}

const STATES = ["aria-expanded", "aria-pressed", "aria-selected"];
const isOn = (el: HTMLElement) => STATES.some((a) => el.getAttribute(a) === "true");
const switches = (el: HTMLElement) => STATES.some((a) => el.hasAttribute(a));
const expanded = (el: HTMLElement) => el.getAttribute("aria-expanded") === "true";

function refFor(seat: Seat, page: Look, el: HTMLElement) {
  let ref = seat.ids.get(el);
  if (!ref) {
    ref = `e${seat.next++}`;
    seat.ids.set(el, ref);
  }
  seat.refs.set(ref, { ...entryOf(page, el), openers: seat.refs.get(ref)?.openers });
  return ref;
}
const entryOf = (page: Look, element: HTMLElement): Entry => ({
  element,
  label: page.label(element),
  fingerprint: fingerprint(page, element),
  submitter: defaultSubmitter(element),
});

/** The same control after the page drew it again: the only one alike in all that its handle stands for. */
function drawnAgain(page: Look, { element, label, fingerprint: print }: Entry): HTMLElement | undefined {
  if (element.isConnected) return element;
  // Its id says little: many pages make a new one each time they draw it.
  const same = (el: HTMLElement) => {
    const [now, was] = [fingerprint(page, el), print].map((p) => JSON.parse(p).toSpliced(ID, 1));
    return JSON.stringify(now) === JSON.stringify(was);
  };
  const alike = [...page.controls((el) => el.localName === element.localName)].filter(
    (el) => page.label(el) === label && same(el),
  );
  return alike.length === 1 ? alike[0] : undefined;
}

const lit = () =>
  new Set(document.querySelectorAll<HTMLElement>(STATES.map((a) => `[${a}="true"]`).join()) as Iterable<HTMLElement>);

/** What an agent's last click did to what is on: what that turned off is off for it, since nobody else took it away. */
function settle(state: PageState | undefined, page: Look) {
  if (!state?.last) return;
  const { seat, before } = state.last;
  state.last = undefined;
  for (const el of seat.on) if (!isOn(el)) seat.on.delete(el);
  seat.lit = [...lit()].filter((el) => !before.has(el) && !expanded(el) && page.usable(el)).slice(0, 40);
}

const TAKEN_MS = 600;
const DRAWS_MS = 200;
/**
 * Turns on again what showed a control: in a shared tab somebody else's click closes the menu, the panel or the
 * selection this agent goes on with. One at a time and once a step, since the page has to answer in between.
 */
function reopen(seat: Seat, page: Look, step: string, openers: Entry[] = [], mine = false): boolean {
  if (seat.again?.step !== step) seat.again = { step, done: new Set(), at: 0 };
  // What it turned on just now may still be drawing what is looked for.
  if (Date.now() - seat.again.at < DRAWS_MS) return false;
  for (const opener of openers) {
    if (seat.again.done.has(opener) || (mine && !seat.on.has(opener.element))) continue;
    const toggle = drawnAgain(page, opener);
    if (!toggle || isOn(toggle) || !page.usable(toggle)) continue;
    if (riskFor(page, { action: "click", tab: "", ref: "" }, toggle)) continue;
    seat.again.done.add(opener);
    seat.again.at = Date.now();
    if (world.agentesTab) world.agentesTab.taken = { seat, until: Date.now() + TAKEN_MS };
    clicked(seat, page, toggle);
    press(toggle);
    return true;
  }
  return false;
}

/** A menu somebody else left open over the page keeps this agent from everything under it. */
function uncover(seat: Seat, step: string) {
  const { by } = world.agentesTab ?? {};
  if (!by || by === seat || seat.again?.step === step) return;
  seat.again = { step, done: new Set(), at: 0 };
  const menu = coveringMenu();
  if (menu) keyed(menu, "Escape", look());
}
function coveringMenu() {
  const menu = Array.from(document.querySelectorAll<HTMLElement>('[role="menu"],[role="listbox"]')).find(rendered);
  // One that hides the page: a list that is always there, or a panel's own menu bar, stays as it is.
  return document.querySelector('body > [aria-hidden="true"], body > [inert]') ? menu : undefined;
}

function namesOn(page: Look): Set<string> {
  const names = new Set<string>();
  for (const el of page.controls()) if (names.add(controlKey(page.kind(el), page.label(el))).size > LISTED) break;
  return names;
}
/** What showed up since this agent's last click is what that click opens. */
function opened(state: PageState | undefined, seat: Seat, page: Look, now = namesOn(page)) {
  if (state?.opening?.seat !== seat) return;
  const { by, before } = state.opening;
  const fresh = [...now].filter((key) => !before.has(key) && ofInterface(...controlOf(key)));
  if (!fresh.length) return;
  state.opening = undefined;
  // Many at once are another page, or data.
  const opens = counted(fresh);
  if (opens.length <= 80) state.learned.push({ by, opens });
}

function clicked(seat: Seat, page: Look, el: HTMLElement) {
  const state = world.agentesTab;
  state?.clicks.set(el, seat);
  if (state) {
    const [kind, label] = [page.kind(el), page.label(el)];
    state.opening = ofInterface(kind, label) ? { seat, by: controlKey(kind, label), before: namesOn(page) } : undefined;
    state.last = { seat, before: lit() };
    state.by = seat;
  }
  if (!switches(el)) return;
  seat.on.add(el);
  seat.turned = [...seat.turned.filter((entry) => entry.element !== el), entryOf(page, el)];
}

/** Controls read for one list. A row of a grid is many of them and one line. */
const LISTED = 1_500;
/** With more of one name than this it is a list's own button, and its place says little. */
const NAMESAKES = 6;
/** For controls of one name, the words that tell each from the others, as `in` takes them. None when nothing does. */
function wordsBy(page: Look, same: HTMLElement[]): string[] {
  const places = same.map((el) => page.around(el, same));
  const said = [places.map((p) => p.inside.slice(0, 30).trim()), places.map((p) => p.after.slice(-30).trim())];
  return said.find((words) => new Set(words).size === same.length && words.every(Boolean)) ?? [];
}

function* lines(seat: Seat, page: Look, controls: HTMLElement[]) {
  const all = controls.map((el) => ({ el, kind: page.kind(el), label: page.label(el) }));
  const names = new Map<string, HTMLElement[]>();
  for (const { el, kind, label } of all) {
    const key = `${kind} ${label}`;
    names.set(key, [...(names.get(key) ?? []).slice(0, NAMESAKES), el]);
  }
  const by = new Map<HTMLElement, string>();
  for (const same of names.values())
    if (same.length > 1 && same.length <= NAMESAKES)
      for (const [i, words] of wordsBy(page, same).entries()) if (same[i]) by.set(same[i], words);
  settle(world.agentesTab, page);
  // What showed up or changed along with what this agent turned on is there because of it. Many at once are data.
  const on = seat.seen ? seat.turned.filter(({ element }) => isOn(element)) : [];
  const own = on.length <= 4 ? on : [];
  const fresh: { el: HTMLElement; label: string }[] = [];
  /** An item that came selected is what the fields are about when one of them holds its name. */
  const about = () => {
    const names = fresh.flatMap(({ el }) => (written(el) && "value" in el ? [clean(String(el.value))] : []));
    const items = seat.lit.filter((el) => names.some((name) => name.length > 2 && page.label(el).includes(name)));
    return items.length === 1 ? items : [];
  };
  function* each(): Generator<Listed> {
    for (const { el, kind, label } of all) {
      if (expanded(el)) seat.open.add(el);
      else seat.open.delete(el);
      const holds = page.holds(el);
      const key = `${kind} ${label}`;
      const changed = !seat.ids.has(el) || (written(el) && seat.listed.get(key) !== holds);
      if (seat.seen && changed && !on.some((o) => o.element === el)) fresh.push({ el, label });
      if (written(el)) {
        seat.saw.set(key, holds);
        seat.listed.set(key, holds);
      }
      yield { ref: () => refFor(seat, page, el), kind, label, holds, by: by.get(el) };
    }
  }
  const showed = (el: HTMLElement, label: string, by: Entry[]) => {
    const entry = seat.refs.get(seat.ids.get(el) ?? "");
    if (entry) entry.openers = by;
    seat.inside.set(clean(label).toLowerCase(), by);
  };
  try {
    yield* listed(each());
  } finally {
    // A list cut short by its room says as much about what it did hold.
    const items = about();
    for (const el of items) seat.on.add(el);
    // What added the item would add another.
    const kept = items.length ? own.filter((o) => o.element !== seat.target) : own;
    const openers = [...kept, ...items.map((el) => entryOf(page, el))];
    if (openers.length) for (const { el, label } of fresh) if (!items.includes(el)) showed(el, label, openers);
    for (const toggle of document.querySelectorAll<HTMLElement>('[aria-expanded="true"][aria-controls]')) {
      const box = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
      if (!box || !page.usable(toggle)) continue;
      const opener = entryOf(page, toggle);
      for (const { el, label } of all) {
        if (el === toggle || !box.contains(el)) continue;
        // What holds it may itself be in what a selection showed: that comes first.
        const outer = seat.refs.get(seat.ids.get(el) ?? "")?.openers ?? [];
        showed(el, label, [...outer.filter((o) => o.element !== toggle), opener]);
      }
    }
  }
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
  seat.cursor.point(el, "read");
  return success(`Around ${say(name)}:\nControls:\n${list.join("\n")}\nText:\n${page.plainText(part, PART.text)}`, {
    next: seat.next,
  });
}

/** The one of these it just used, or that is on now. Else the part that holds them all, or each one's when that is most of the page. */
function readAll(seat: Seat, page: Look, all: HTMLElement[]): PageResult {
  const on = all.filter(isOn);
  const one = all.find((el) => el === seat.target) ?? (on.length === 1 ? on[0] : undefined);
  const [first, ...others] = one ? [one] : all;
  if (!first) return stale();
  const together = readAround(seat, page, first, others);
  if (!others.length || !together.ok || together.text.split("\n").length < PART.controls) return together;
  const parts = all.slice(0, 3).map((el) => readAround(seat, page, el));
  return success(parts.map((part) => part.text).join("\n"), { next: seat.next });
}

/** The first place on the page that says these words. */
function wording(page: Look, words: string): HTMLElement | undefined {
  const wanted = clean(words).toLowerCase();
  if (!wanted) return;
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const { data, parentElement: el } = texts.currentNode as Text;
    // A heading is often drawn in pieces.
    const said = data.trim() && el && (clean(data).toLowerCase().includes(wanted) ? el : el.parentElement);
    if (said && page.visible(said) && clean(page.plainText(said, 400)).toLowerCase().includes(wanted)) return said;
  }
}

const LINES = 250;
/** Handles kept with those of controls that left the page, which may be drawn again. */
const KEPT = 2_000;
/** A control keeps its handle for as long as it is on the page, so an agent goes on with the ones it knows. */
function read(
  seat: Seat,
  page: Look,
  { room: whole, changes = false, known }: Extract<PageTask, { kind: "read" }>,
): PageResult {
  if (!changes) seat.cursor.point(null, "read");
  // What it was told of before stays good, listed again or not: a long page's controls don't all fit.
  if (seat.refs.size > KEPT)
    for (const [ref, { element }] of seat.refs) if (!element.isConnected) seat.refs.delete(ref);
  const controls = new Map<string, string>();
  let used = 0;
  const all: HTMLElement[] = [];
  for (const el of page.controls()) if (all.push(el) > LISTED) break;
  let more = all.length > LISTED;
  const names = new Set(all.map((el) => controlKey(page.kind(el), page.label(el))));
  opened(world.agentesTab, seat, page, names);
  const inside = known ? mapLines(known, names, seat.told) : [];
  const map = inside.length
    ? `\nWhat opens what here, from earlier work on this site (not on the page now; name it with on, in the same call and right after the step that opens it):\n${inside.join("\n")}`
    : "";
  const room = whole - map.length;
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
  seat.turned = [];
  seat.lit = [];
  const next = seat.next;
  const place = `${location.origin} | ${clean(document.title)}`;
  const rest = more
    ? "\nThe page has more controls than fit here. Name one with on, or read with on for the part around it."
    : "";
  if (changes && before && before.href === here()) {
    const drawn = [...controls].filter(([ref, line]) => before.controls.get(ref) !== line).map(([, line]) => line);
    const gone = [...before.controls.keys()].filter((ref) => !controls.has(ref));
    const old = new Set(before.text);
    const now = new Set(text);
    const added = text.filter((line) => !old.has(line));
    const lost = before.text.filter((line) => !now.has(line));
    const parts = [
      drawn.length && `Controls new or changed:\n${drawn.join("\n")}`,
      gone.length && `Controls gone: ${gone.slice(0, 40).join(" ")}${gone.length > 40 ? " and more" : ""}`,
      added.length && `Text added:\n${added.join("\n")}`,
      lost.length && `Text gone:\n${lost.slice(0, 12).join("\n").slice(0, 600)}`,
    ].filter(Boolean);
    if (!parts.length) return success(`${place}\nNothing on the page changed.${map}`, { next });
    const changed = `${place}\nOnly this changed on the page:\n${parts.join("\n")}`;
    if (changed.length < (used + text.join("\n").length) * 0.6)
      return success(`${changed.slice(0, room)}${map}`, { next });
  }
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

const letters = (s: string) => s.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
/** Those of one name that stand among these words, or right after them. All of them when no such words are there. */
function standing(page: Look, all: HTMLElement[], among: string) {
  const places = all.map((el) => ({ el, ...page.around(el, all) }));
  const inside = places.filter((p) => letters(p.inside).includes(letters(among)));
  const near = inside.length ? inside : places.filter((p) => letters(p.after).includes(letters(among)));
  return near.length ? near.map((p) => p.el) : all;
}
const say = (name: string) => `“${name.slice(0, 80)}”`;

function act(seat: Seat, page: Look, task: Extract<PageTask, { kind: "do" }>): PageResult {
  const { command, reviewed } = task;
  if (command.action === "press" && command.key === "Escape" && command.ref === PAGE_KEYS && !task.on) {
    pressEscape(document.body);
    return success("Pressed Escape.", { next: seat.next, busy: busy() });
  }
  let ref = command.ref;
  let entry: Entry | undefined;
  const state = world.agentesTab;
  if (state?.taken && state.taken.seat !== seat && Date.now() < state.taken.until)
    return success("", { missing: true });
  settle(state, page);
  const step = task.hold ?? "";
  if (task.held) {
    if (seat.held?.id !== task.held) return reject("The page changed since the person's answer. Read it and go on.");
    ({ ref, entry } = seat.held);
  } else if (task.on) {
    const found = named(page, command.action, task.on);
    // Of several, the only one it was shown is the one it means: another agent opened the rest since.
    const shown = task.among ? [] : found.filter((el) => seat.ids.has(el));
    const all = shown.length === 1 ? shown : found;
    const [el, ...others] = task.among && all.length > 1 ? standing(page, all, task.among) : all;
    if (!el) {
      const place = command.action === "read" ? wording(page, task.on) : undefined;
      if (place) return readAround(seat, page, place, [], task.on);
      uncover(seat, step);
      reopen(seat, page, step, seat.inside.get(clean(/"(.+)"$/.exec(task.on)?.[1] ?? task.on).toLowerCase()));
      return success("", { missing: true });
    }
    // To read, the one it just used, else all that carry the name.
    if (others.length && command.action === "read") return readAll(seat, page, all);
    if (others.length) {
      const list = [el, ...others].slice(0, 8).map((o) => {
        const { inside, after } = page.around(o, all);
        const where = [inside && ` in ${JSON.stringify(inside)}`, after && ` after ${JSON.stringify(after)}`];
        return `${refFor(seat, page, o)} ${page.kind(o)}${where.join("")}`;
      });
      const text = `${others.length + 1} controls are named ${say(task.on)}. Add in, with words that only the one you mean stands by, or use its ref:\n${list.join("\n")}`;
      return { ok: false, text, unnamed: true };
    }
    ref = refFor(seat, page, el);
    entry = seat.refs.get(ref);
  } else {
    entry = seat.refs.get(ref);
    const again = entry && !reviewed && drawnAgain(page, entry);
    // Under a menu somebody opened over the page, or in a panel that is hidden now.
    if (entry && !reviewed && (!again || !page.usable(again))) {
      if (!entry.openers && !again) return replaced();
      uncover(seat, step);
      reopen(seat, page, step, entry.openers);
      return success("", { missing: true });
    }
    if (entry && again && again !== entry.element) {
      entry = { ...entry, ...entryOf(page, again) };
      seat.ids.set(again, ref);
      seat.refs.set(ref, entry);
    }
  }
  if (!entry) return replaced();
  const el = entry.element;
  // What it selected to get to this control was taken over by somebody else: it is selected again first.
  if (!reviewed && command.action !== "read" && command.action !== "scroll") {
    const known = entry.openers ?? seat.inside.get(clean(page.label(el)).toLowerCase());
    const openers = known?.filter((o) => o.element !== el);
    const { again } = seat;
    const drawing = again?.step === step && Date.now() - again.at < DRAWS_MS;
    const off = openers?.some((o) => {
      const toggle = seat.on.has(o.element) && (drawing || again?.done.has(o)) && drawnAgain(page, o);
      return again?.step === step && toggle && !isOn(toggle);
    });
    if (reopen(seat, page, step, openers, true) || off) return success("", { missing: true });
  }
  const known = entry;
  const control = trigger(command, el);
  const original = (now: Look) =>
    now.usable(el) &&
    fingerprint(now, el) === known.fingerprint &&
    trigger(command, el) === control &&
    (control === el || (control === known.submitter && now.usable(control)));
  if (!original(page))
    return task.held ? reject("The page changed since the person's answer. Read it and go on.") : replaced();
  if (command.action === "read") return readAround(seat, page, el);
  if (command.action === "scroll") {
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    seat.cursor.point(el, "read");
    return success(`Scrolled to ${say(page.label(el))}.`, { next: seat.next });
  }
  const name = page.label(control);
  const risk = riskFor(page, command, el);
  const link = linkFor(command, el);
  const gesture = command.action === "fill" || command.action === "press" ? "type" : "click";
  if (reviewed) {
    const same =
      risk === reviewed.risk && link === reviewed.link && (!entry.review || reviewSnapshot(page, el) === entry.review);
    if (!same) return reject("The page changed since the person's answer. Read it and go on.");
    if (task.dry) return success(name);
  } else {
    const leaves = link && !link.startsWith(`${location.origin}/`);
    const critical = risk || command.risk || leaves;
    if (critical || task.dry) {
      el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      if (critical) entry.review = reviewSnapshot(page, el);
      if (task.hold) seat.held = { id: task.hold, ref, entry };
      seat.cursor.point(el, gesture, true);
      return success(name, { needs: { ref, ...(risk ? { risk } : {}), ...(link ? { link } : {}) } });
    }
  }
  opened(state, seat, page);
  const other = command.action === "fill" || command.action === "select" ? movedOn(seat, page, el) : undefined;
  if (other) return reject(other);
  seat.saw.clear();
  seat.held = undefined;
  if (state) state.taken = undefined;
  const did = { next: seat.next, busy: busy() };
  el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  seat.cursor.point(el, gesture);
  if (command.action === "click" || command.action === "double_click") {
    const clicks = world.agentesTab?.clicks;
    const last = clicks?.get(el);
    // Two agents that go to open the same menu: the second click would close it on both.
    if (command.action === "click" && expanded(el)) {
      if (last && last !== seat && !seat.open.has(el))
        return success(`${say(name)} is open already: ${last.name} opened it.`, did);
      // Clicked to get to what it holds, which is there.
      const held = document.getElementById(el.getAttribute("aria-controls") ?? "");
      if (held && task.then && named(page, "click", task.then).some((next) => held.contains(next)))
        return success(`${say(name)} is open already.`, did);
    }
    clicked(seat, page, el);
    seat.clicked = name;
    seat.target = el;
    press(el);
    // The first of two clicks can redraw the control: there is nothing left to click then.
    if (command.action === "double_click" && el.isConnected) press(el, 2);
    return success(`${command.action === "click" ? "Clicked" : "Double-clicked"} ${say(name)}.`, did);
  }
  el.focus({ preventScroll: true });
  const root = el.getRootNode() as Document | ShadowRoot;
  if (root.activeElement !== el || !original(look())) return stale();
  if (command.action === "press") {
    keyed(el, command.key, page);
    return success(`Pressed ${command.key} in ${say(page.label(el))}.`, did);
  }
  if (command.action === "select" && !(el instanceof HTMLSelectElement) && opensList(el)) {
    clicked(seat, page, el);
    if (!expanded(el)) press(el);
    return success(name, { ...did, list: true });
  }
  const failed = command.action === "fill" ? fill(el, command.text) : choose(el, command.text);
  if (failed) return reject(failed);
  return success(`${command.action === "fill" ? "Filled" : "Chose an option in"} ${say(name)}.`, did);
}

/** The events a person's click makes, in order: menus often open on the pointer and not on the click. */
function press(el: HTMLElement, count = 1) {
  const box = el.getBoundingClientRect();
  const at = {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    clientX: box.left + box.width / 2,
    clientY: box.top + box.height / 2,
    button: 0,
    // A click without its count reads as the keyboard's: a page that answered the pointer already would answer twice.
    detail: count,
  };
  const pointer = { ...at, detail: 0, pointerId: 1, pointerType: "mouse", isPrimary: true };
  // A mouse gets somewhere before it presses: some lists ignore the press of one that never moved.
  el.dispatchEvent(new PointerEvent("pointermove", pointer));
  el.dispatchEvent(new MouseEvent("mousemove", { ...at, detail: 0 }));
  el.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, buttons: 1 }));
  if (el.dispatchEvent(new MouseEvent("mousedown", { ...at, buttons: 1 }))) el.focus({ preventScroll: true });
  el.dispatchEvent(new PointerEvent("pointerup", pointer));
  el.dispatchEvent(new MouseEvent("mouseup", at));
  el.dispatchEvent(new PointerEvent("click", { ...pointer, detail: count }));
  if (count === 2) el.dispatchEvent(new MouseEvent("dblclick", at));
}

/** A choice drawn by the page itself: its options show up in a list once it is clicked. */
const opensList = (el: HTMLElement) =>
  !typed(el) && (el.getAttribute("role") === "combobox" || el.getAttribute("aria-haspopup") === "listbox");

function choose(el: HTMLElement, text: string): string | undefined {
  if (!(el instanceof HTMLSelectElement)) return "Not a select control. Click it, then click the option.";
  const options = Array.from(el.options).filter((o) => !o.matches(":disabled"));
  const choice =
    options.find((o) => clean(o.label) === clean(text)) ??
    options.find((o) => clean(o.label).toLowerCase() === clean(text).toLowerCase());
  if (!choice)
    return `No option has that name. It has: ${options
      .slice(0, 30)
      .map((o) => clean(o.label))
      .join(" | ")}`;
  el.selectedIndex = choice.index;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

/** Where the focus is, as the key a person presses, or else on `el`. */
function pressEscape(el: HTMLElement) {
  const at = document.activeElement;
  keyed(at instanceof HTMLElement && at !== document.body ? at : el, "Escape", look());
}

function keyed(el: HTMLElement, name: string, page: Look): undefined {
  const key = name === "Space" ? " " : name;
  const fire = (type: string) =>
    el.dispatchEvent(
      new KeyboardEvent(type, {
        key,
        code: name,
        keyCode: KEYS[name],
        bubbles: true,
        cancelable: true,
        composed: true,
      } as KeyboardEventInit),
    );
  if (fire("keydown") && el.isConnected) {
    const presses =
      'a,button,summary,[role="button"],input[type="checkbox"],input[type="radio"],input[type="button"],input[type="submit"]';
    if ((key === "Enter" || key === " ") && el.matches(presses)) el.click();
    else if (key === "Enter" && el instanceof HTMLInputElement) el.form?.requestSubmit(defaultSubmitter(el));
    else if (key === "Enter" && editor(el)) document.execCommand("insertParagraph");
    else if (key === "Tab") {
      const items = Array.from(document.querySelectorAll<HTMLElement>(CONTROLS)).filter(page.usable);
      items[items.indexOf(el) + 1]?.focus();
    }
  }
  fire("keyup");
}
const KEYS: Record<string, number> = {
  Enter: 13,
  Escape: 27,
  Tab: 9,
  ArrowUp: 38,
  ArrowDown: 40,
  ArrowLeft: 37,
  ArrowRight: 39,
  Space: 32,
};
