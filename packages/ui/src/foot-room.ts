import { useSyncExternalStore } from "react";

/** What stands at the window's foot (a message box, a bar of actions), by how far up from the foot it reaches, in px. */
const held = new Map<HTMLElement, number>();
const listeners = new Set<() => void>();
let room = 0;
/** A box that grows in a glide (the line at work over a message box) is read once, when it rests. */
const REST_MS = 120;

/** By its layout, so a pane still sliding in counts where it lands. 0 while nothing of it shows. */
function reach(el: HTMLElement) {
  if (!el.offsetHeight) return 0;
  let top = 0;
  for (let at: Element | null = el; at instanceof HTMLElement; at = at.offsetParent) top += at.offsetTop;
  return Math.max(0, window.innerHeight - top);
}

/** The topmost one's: a thread's message box over the conversation's behind it, which comes earlier in the page. */
function settle() {
  let top: HTMLElement | null = null;
  for (const [el, up] of held)
    if (up && (!top || top.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) top = el;
  const now = (top && held.get(top)) ?? 0;
  if (now === room) return;
  room = now;
  for (const tell of listeners) tell();
}

/** A `ref` for what stands at the window's foot: what floats in its corners (the notices, a call's small window) keeps
 *  above it while it is mounted. */
export function holdFoot(el: HTMLElement | null) {
  // A call's own window (popped out) has a foot of its own.
  if (!el || el.ownerDocument !== document) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const read = () => {
    held.set(el, reach(el));
    settle();
  };
  const ro = new ResizeObserver(() => {
    clearTimeout(timer);
    if (held.has(el)) timer = setTimeout(read, REST_MS);
    else read();
  });
  ro.observe(el);
  // Its column too: a keyboard or a resized window moves the box without changing its size.
  if (el.parentElement) ro.observe(el.parentElement);
  return () => {
    clearTimeout(timer);
    ro.disconnect();
    held.delete(el);
    settle();
  };
}

export const footRoom = () => room;

/** How far up from the window's foot what stands there reaches, in px; 0 with nothing there. */
export const useFootRoom = () =>
  useSyncExternalStore(
    (tell) => {
      listeners.add(tell);
      return () => listeners.delete(tell);
    },
    footRoom,
    () => 0,
  );
