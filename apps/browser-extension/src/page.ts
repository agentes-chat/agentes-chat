import type { BrowserCommand, BrowserRisk } from "@agenteschat/adapters/browser-device";

import { pageCursor } from "./cursor";
import {
  CONTROLS,
  clean,
  defaultSubmitter,
  dialogFor,
  editor,
  formFor,
  type Look,
  linkFor,
  look,
  named,
  rendered,
  roots,
  SECRET,
  trigger,
  typed,
} from "./dom";
import { controlRisk } from "./risk";

type OnControl = Extract<BrowserCommand, { ref: string }>;
type Reviewed = { risk?: BrowserRisk; link?: string };
export type PageTask = {
  origin: string;
  handle: string;
} & (
  | { kind: "show"; name: string; takeOver: string; face: number[]; color: string; from: number }
  | { kind: "hide" | "check" | "dismiss" | "pulse" | "snap" }
  /** The page in at most `room` characters: whole, or what changed since this agent last saw it. */
  | { kind: "read"; room: number; changes?: boolean }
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
      /** The first number free for a new ref. */
      next?: number;
      /** How often the page changed so far. */
      changes?: number;
      /** How many things on the page say they are loading (of an action: just before it). */
      busy?: number;
    }
  | { ok: false; text: string };

type Entry = { element: HTMLElement; fingerprint: string; submitter?: HTMLElement; review?: string };
type Seen = { href: string; controls: Map<string, string>; text: string[] };
/** One agent on this page: its own cursor, handles and memory of what it saw. */
type Seat = {
  name: string;
  cursor: ReturnType<typeof pageCursor>;
  face: HTMLCanvasElement;
  refs: Map<string, Entry>;
  ids: WeakMap<HTMLElement, string>;
  next: number;
  seen?: Seen;
  held?: { id: string; ref: string; entry: Entry };
};
type PageState = {
  chip: HTMLElement;
  shadow: ShadowRoot;
  faces: HTMLElement;
  names: HTMLElement;
  seats: Map<string, Seat>;
  changes: number;
  dispose: () => void;
};
const world = globalThis as typeof globalThis & { agentesTab?: PageState };
const success = (text: string, more: object = {}): PageResult => ({ ok: true, text, ...more });
const reject = (text: string): PageResult => ({ ok: false, text });
const stale = () => reject("The tab or control changed. Read the page again.");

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
  const state: PageState = { chip, shadow, faces, names, seats: new Map(), changes: 0, dispose };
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
  if (window !== window.top || location.origin !== task.origin || !/^https?:$/.test(location.protocol)) return stale();
  if (task.kind === "show") {
    const old = world.agentesTab;
    if (old && !old.chip.isConnected) old.dispose();
    const state = world.agentesTab ?? sharedPage(task.takeOver);
    const title = success(document.title.slice(0, 160));
    // The page moved without a new document: what the agent knows of it stays.
    if (state.seats.has(task.handle)) return title;
    const face = document.createElement("canvas");
    face.width = face.height = 48;
    face.style.cssText = "width:24px;height:24px";
    if (task.face.length)
      face.getContext("2d")?.putImageData(new ImageData(new Uint8ClampedArray(task.face), 48, 48), 0, 0);
    const name = task.name.slice(0, 32);
    const cursor = pageCursor(state.shadow, name, face, task.color, state.seats.size);
    state.seats.set(task.handle, { name, cursor, face, refs: new Map(), ids: new WeakMap(), next: task.from });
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
  if (task.kind === "read") return read(seat, page, task.room, task.changes);
  return task.kind === "do" ? act(seat, page, task) : stale();
}

function refFor(seat: Seat, page: Look, el: HTMLElement) {
  let ref = seat.ids.get(el);
  if (!ref) {
    ref = `e${seat.next++}`;
    seat.ids.set(el, ref);
  }
  seat.refs.set(ref, { element: el, fingerprint: fingerprint(page, el), submitter: defaultSubmitter(el) });
  return ref;
}

/** A control keeps its handle for as long as it is on the page, so an agent goes on with the ones it knows. */
function read(seat: Seat, page: Look, room: number, changes = false): PageResult {
  if (!changes) seat.cursor.point(null, "read");
  seat.refs.clear();
  const controls = new Map<string, string>();
  let used = 0;
  let more = false;
  for (const el of page.controls()) {
    more = controls.size >= 250 || used > room * 0.6;
    if (more) break;
    const ref = refFor(seat, page, el);
    const line = `${ref} ${page.kind(el)} ${JSON.stringify(page.label(el))}${page.holds(el)}`;
    controls.set(ref, line);
    used += line.length + 1;
  }
  const text = page.pageText(Math.max(500, room - used - 300), false).split("\n");
  const before = seat.seen;
  seat.seen = { href: location.href, controls, text };
  const next = seat.next;
  const place = `${location.origin} | ${clean(document.title)}`;
  const rest = more ? "\nThe page has more controls than fit here. Name one with on." : "";
  if (changes && before?.href === location.href) {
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
    if (!parts.length) return success(`${place}\nNothing on the page changed.`, { next });
    const changed = `${place}\nOnly this changed on the page:\n${parts.join("\n")}`;
    if (changed.length < (used + text.join("\n").length) * 0.6) return success(changed.slice(0, room), { next });
  }
  const whole = `${place}\nControls:\n${[...controls.values()].join("\n")}${rest}\nText:\n${text.join("\n")}`;
  return success(whole.slice(0, room), { next });
}

function fingerprint(page: Look, el: HTMLElement) {
  const form = formFor(el);
  const submit = defaultSubmitter(el);
  return JSON.stringify([
    location.href,
    el.localName,
    el.id,
    el.getAttribute("name"),
    el.getAttribute("role"),
    el.getAttribute("type"),
    el.title,
    submit && [page.label(submit), submit.formAction, submit.formMethod, submit.disabled, submit.id, submit.value],
    page.label(el),
    el instanceof HTMLInputElement && ["button", "submit"].includes(el.type) ? el.value : null,
    el.closest<HTMLAnchorElement>("a[href]")?.href,
    el instanceof HTMLButtonElement || el instanceof HTMLInputElement ? el.formAction : null,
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

const say = (name: string) => `“${name.slice(0, 80)}”`;

function act(seat: Seat, page: Look, task: Extract<PageTask, { kind: "do" }>): PageResult {
  const { command, reviewed } = task;
  let ref = command.ref;
  let entry: Entry | undefined;
  if (task.held) {
    if (seat.held?.id !== task.held) return reject("The page changed since the person's answer. Read it and go on.");
    ({ ref, entry } = seat.held);
  } else if (task.on) {
    const [el, ...others] = named(page, command.action, task.on);
    if (!el) return success("", { missing: true });
    if (others.length) {
      const list = [el, ...others].slice(0, 8).map((o) => {
        const where = page.around(o);
        return `${refFor(seat, page, o)} ${page.kind(o)}${where ? ` in ${JSON.stringify(where)}` : ""}`;
      });
      return reject(
        `${others.length + 1} controls are named ${say(task.on)}. Use the ref of the one you mean:\n${list.join("\n")}`,
      );
    }
    ref = refFor(seat, page, el);
    entry = seat.refs.get(ref);
  } else entry = seat.refs.get(ref);
  if (!entry) return stale();
  const el = entry.element;
  const known = entry;
  const control = trigger(command, el);
  const original = (now: Look) =>
    now.usable(el) &&
    fingerprint(now, el) === known.fingerprint &&
    trigger(command, el) === control &&
    (control === el || (control === known.submitter && now.usable(control)));
  if (!original(page))
    return task.held ? reject("The page changed since the person's answer. Read it and go on.") : stale();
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
  seat.held = undefined;
  const did = { next: seat.next, busy: busy() };
  el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  seat.cursor.point(el, gesture);
  if (command.action === "click") {
    press(el);
    return success(`Clicked ${say(name)}.`, did);
  }
  el.focus({ preventScroll: true });
  const root = el.getRootNode() as Document | ShadowRoot;
  if (root.activeElement !== el || !original(look())) return stale();
  if (command.action === "press") {
    keyed(el, command.key, page);
    return success(`Pressed ${command.key} in ${say(page.label(el))}.`, did);
  }
  const failed = command.action === "fill" ? fill(el, command.text) : choose(el, command.text);
  if (failed) return reject(failed);
  return success(`${command.action === "fill" ? "Filled" : "Chose an option in"} ${say(name)}.`, did);
}

/** The events a person's click makes, in order: menus often open on the pointer and not on the click. */
function press(el: HTMLElement) {
  const box = el.getBoundingClientRect();
  const at = {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    clientX: box.left + box.width / 2,
    clientY: box.top + box.height / 2,
    button: 0,
  };
  const pointer = { ...at, pointerId: 1, pointerType: "mouse", isPrimary: true };
  el.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, buttons: 1 }));
  if (el.dispatchEvent(new MouseEvent("mousedown", { ...at, buttons: 1 }))) el.focus({ preventScroll: true });
  el.dispatchEvent(new PointerEvent("pointerup", pointer));
  el.dispatchEvent(new MouseEvent("mouseup", at));
  el.click();
}

function fill(el: HTMLElement, text: string): string | undefined {
  if (editor(el)) {
    getSelection()?.selectAllChildren(el);
    // The one way every rich text editor takes as typing. It keeps the page's own undo.
    document.execCommand(text ? "insertText" : "delete", false, text);
    const words = (s: string) => s.replace(/\s+/g, "");
    return words(el.innerText).includes(words(text)) ? undefined : "The editor didn't take this text.";
  }
  if (!typed(el) || el.readOnly) return "Not an editable text field.";
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, text);
  if (el.value !== text) return "The field rejected this value.";
  el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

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
