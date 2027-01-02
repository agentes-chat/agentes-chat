import { HOVERLESS } from "./hooks/useMatchMedia";

/** A phone or tablet typing on its on-screen keyboard (touch first, no mouse). */
export const onScreenKeyboard = () =>
  typeof navigator !== "undefined" &&
  navigator.maxTouchPoints > 0 &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(pointer: coarse)").matches;

/** A pointer that can rest over something without pressing it: a mouse or a pen, never a finger. */
export const hoverPointer = (pointerType: string) => pointerType === "mouse" || pointerType === "pen";

/** A screen whose main pointer can't rest over anything (a phone, a tablet): a tap stands in for hover. */
export const hoverless = () => typeof window.matchMedia === "function" && window.matchMedia(HOVERLESS).matches;

/** Keys that can move the focus besides Tab: between radios, tabs or a menu's items. In a field they move the caret. */
const MOVES = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]);

/**
 * A key the browser turns into text itself: a dead key, an input method's, a phone keyboard's. Safari and the macOS
 * app fire the key that ends a composition after `compositionend`, still with keyCode 229.
 */
export const composes = (e: KeyboardEvent) =>
  e.isComposing || e.keyCode === 229 || e.key === "Dead" || e.key === "Process" || e.key === "Unidentified";

/**
 * Apple Private Use Area codepoints for macOS function/arrow keys (NSUpArrowFunctionKey U+F700 .. U+F747).
 * macOS WKWebView / Safari with Korean/CJK IME can mistakenly insert these into inputs, rendering as missing-glyph boxes.
 */
const MAC_FUNCTION_KEY_TEST = /[\uF700-\uF747]/;
const MAC_FUNCTION_KEY_RE = /[\uF700-\uF747]/g;

/** Strips stray macOS Private Use Area function-key characters (U+F700–U+F747). */
export const stripMacFunctionKeys = (text: string) =>
  MAC_FUNCTION_KEY_TEST.test(text) ? text.replace(MAC_FUNCTION_KEY_RE, "") : text;

/** Takes stray macOS function-key characters out of a focused text field, keeping the caret, and says so with an input event. */
export function sweepMacFunctionKeys(field: Element | null) {
  if (!(field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement)) return;
  const raw = field.value;
  if (!MAC_FUNCTION_KEY_TEST.test(raw)) return;
  const caret = stripMacFunctionKeys(raw.slice(0, field.selectionStart ?? raw.length)).length;
  // The prototype's setter: React tracks the value it set itself and would ignore an input event after a plain write.
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(field, stripMacFunctionKeys(raw));
  try {
    field.setSelectionRange(caret, caret);
  } catch {
    // A field with no caret (email, number): only its value changes.
  }
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

let byKeys = false;
let tracked: Document | null = null;

/**
 * Whether the person moves around with the keys: the focus moved while Tab, an arrow or a page key was down, until the
 * next press of a mouse, a finger or a pen. A key that moves nothing changes nothing (Tab that picks a mention in the
 * box, an arrow that moves the caret or scrolls the page), nor do typing, Enter and Escape. A key held with ⌘, Ctrl or
 * Alt is a shortcut, not a move, except Tab: by default, Safari and the macOS app reach a button only with ⌥Tab.
 * `<html data-pointer>` says the pointer leads, so that only the keys draw focus rings: a browser also draws one on
 * whatever a script focuses after any key, typing included (a dialog that closes on Enter gives the focus back to its
 * button). Also keeps an input method's own Enter from the app (`composes`). Installed once per document, by the
 * first caller.
 */
export function trackInput() {
  if (typeof document === "undefined" || tracked === document) return;
  tracked = document;
  const root = document.documentElement;
  const set = (keys: boolean) => {
    byKeys = keys;
    root.toggleAttribute("data-pointer", !keys);
  };
  set(false);
  // The Enter that confirms a word in an input method (Japanese, Chinese, Korean) is the input method's: it ends
  // here, so that no field's own Enter (send, pick, save) takes it for the person's.
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Enter" && composes(e)) e.stopPropagation();
    },
    true,
  );
  // A stray macOS arrow/function key typed as a character (U+F700–U+F747) never lands in an input. Only a single typed
  // character: a paste or an IME's text that holds one is left to the field (the Composer strips it).
  document.addEventListener(
    "beforeinput",
    (e) => {
      if (e.inputType === "insertText" && e.data?.length === 1 && MAC_FUNCTION_KEY_TEST.test(e.data))
        e.preventDefault();
    },
    true,
  );
  // The macOS app's WebKit also puts the arrow's character in the field by a way no event above sees (the box shows,
  // the field's state never had it). After an arrow or a composition, the focused text field is swept: the
  // character goes, the caret stays, and an input event tells the field's owner (React's onChange) the new value.
  const sweep = () => setTimeout(() => sweepMacFunctionKeys(document.activeElement), 0);
  document.addEventListener(
    "keyup",
    (e) => {
      if (MOVES.has(e.key)) sweep();
    },
    true,
  );
  document.addEventListener("compositionend", sweep, true);
  // While the key is down, not only during its event: Radix's roving focus (a menu's arrows) moves it in a timeout.
  let moving = false;
  document.addEventListener(
    "keydown",
    (e) => {
      moving = e.key === "Tab" || (MOVES.has(e.key) && !(e.metaKey || e.ctrlKey || e.altKey));
    },
    true,
  );
  document.addEventListener(
    "keyup",
    () => {
      moving = false;
    },
    true,
  );
  document.addEventListener(
    "focusin",
    () => {
      if (moving) set(true);
    },
    true,
  );
  document.addEventListener(
    "pointerdown",
    () => {
      moving = false;
      set(false);
    },
    true,
  );
}

/** The person moves with the keys now (`trackInput`). */
export const movesByKeys = () => byKeys;

/**
 * Whether the one element an IntersectionObserver watches is on screen now (undefined: no answer). One call can
 * carry several answers for it, oldest first: hidden and shown again before the observer called (across a resize to
 * a phone's width and back) gives [off, on], and only the last one says where it is.
 */
export const onScreenNow = (entries: readonly { isIntersecting: boolean }[]) => entries.at(-1)?.isIntersecting;

/**
 * The element that scrolls what `el` is in (the work area, a conversation, else the document). `fits`: one whose content
 * still fits counts too, for who keeps the answer while the content grows.
 */
export function scrollerOf(el: Element | null, fits = false): HTMLElement | null {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === "auto" || o === "scroll") && (fits || p.scrollHeight > p.clientHeight)) return p;
  }
  return (document.scrollingElement as HTMLElement | null) ?? null;
}

/** The last control in `root` that Tab reaches, counted as Radix's focus scope does: tab index 0 or more, enabled, shown. */
export const lastTabbable = (root: Element) =>
  [...root.querySelectorAll<HTMLElement>("*")]
    .filter(
      (el) =>
        el.tabIndex >= 0 &&
        !(el as HTMLButtonElement).disabled &&
        !el.hidden &&
        el.checkVisibility?.({ checkVisibilityCSS: true }) !== false,
    )
    .at(-1);

/**
 * Whether something on the page holds the focus: what opened as an overlay closed keeps it, the overlay gives none back.
 * A dialog itself doesn't count: an outer dialog takes the focus back as an inner one closes, for lack of anywhere else.
 */
export const focusHeld = () => {
  const held = document.activeElement;
  return held !== null && held !== document.body && !held.matches('[role="dialog"]');
};

/** What opens over the page and keeps the keys while open: a dialog, a menu, a list of options. */
export const OPEN_LAYER = '[role="dialog"], [role="menu"], [role="listbox"]';

/** Typing in a field (a text box, a select, an editable text): single-key shortcuts and Esc are the field's. */
export const typingInField = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

/** A page or computer a person is controlling (`data-control` on it): its keys are the person's, never the app's. */
const IN_CONTROL = "[data-control]";

/**
 * Whether the focus rests where no one chose: on the page itself, or in a conversation's box, where the app puts it
 * as the conversation opens. Something taking the keys (a page coming under control) may take it from there.
 */
export const focusIdle = () => {
  const held = document.activeElement;
  return held === null || held === document.body || held.closest(".ac-composer") !== null;
};

/**
 * Whether the app may put the focus in a conversation's box by itself (the conversation opening, a key typed on it):
 * never on a touch screen, whose keyboard would open over the page, nor while a dialog, menu or list is open, a page
 * or computer is under a person's control, a field other than a conversation's box holds the focus, or the person
 * has text selected (to copy it).
 */
export const mayTakeFocus = () => {
  if (onScreenKeyboard() || document.querySelector(`${OPEN_LAYER}, ${IN_CONTROL}`)) return false;
  const held = document.activeElement;
  if (typingInField(held) && !(held as HTMLElement).closest(".ac-composer")) return false;
  return !window.getSelection()?.toString();
};

/** Focus a text box with the caret after its text, the page left where it is (a jump to a message stays put). */
export const focusAtEnd = (box: HTMLTextAreaElement | HTMLInputElement) => {
  if (document.activeElement !== box) box.focus({ preventScroll: true });
  // An empty field already has its caret at the end. Reading scrollHeight after focus forces
  // WebKit to lay out the newly visible conversation again.
  const end = box.value.length;
  if (!end) return;
  box.setSelectionRange(end, end);
  // A draft taller than the box: its end in view, where the caret is (not every browser scrolls to it).
  box.scrollTop = box.scrollHeight;
};
