import { editor, fill, focusOn, loose, takes, typed } from "./dom";
import { frame, type Point, pointOn } from "./drag";

/** Words put in a text that others write in too: at its end, or in place of some of it. The rest stays as it is. */

/** All that a field or an editor holds, as it is written: its lines, and no space that isn't there. */
export const textOf = (el: HTMLElement) => (typed(el) ? el.value : editor(el) ? el.innerText : "");
/** A text of its own, and no line of a form. */
export const isText = (el: HTMLElement) => editor(el) || el instanceof HTMLTextAreaElement;

type Letters = { text: string; nodes: { node: Text; from: number }[] };
/** The letters of an editor with where each one is, line by line. */
function lettersOf(el: HTMLElement): Letters {
  const nodes: Letters["nodes"] = [];
  const inline = new Map<Element, boolean>();
  const blockOf = (node: Node) => {
    let up = node.parentElement;
    while (up && up !== el) {
      const is = inline.get(up) ?? getComputedStyle(up).display.startsWith("inline");
      inline.set(up, is);
      if (!is) break;
      up = up.parentElement;
    }
    return up;
  };
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let text = "";
  let line: Element | null | undefined;
  while (walker.nextNode()) {
    const { currentNode: node } = walker;
    if (node instanceof HTMLBRElement) text += "\n";
    if (!(node instanceof Text)) continue;
    const at = blockOf(node);
    if (line && at !== line) text += "\n";
    line = at;
    nodes.push({ node, from: text.length });
    text += node.data;
  }
  return { text, nodes };
}

/** Who writes words down from a page changes its spaces and the kind of its marks. */
const ALIKE = ['["“”„«»]', "['‘’]", "[-–—]"].map((marks) => ({ marks, is: new RegExp(marks) }));
const patternOf = (words: string, flags: string) => {
  const letter = (c: string) => ALIKE.find(({ is }) => is.test(c))?.marks ?? c.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
  const word = (w: string) => Array.from(w, letter).join("");
  return new RegExp(words.trim().split(/\s+/).map(word).join("\\s+"), flags);
};

/** Some letters of the text in a field or an editor. */
export type Passage = { el: HTMLElement; from: number; to: number };
/** Every place in these that holds the words, from the first of them up to where the last ones end next. */
export function placesOf(fields: HTMLElement[], first: string, last?: string): Passage[] {
  const texts = fields.map((el) => ({ el, text: typed(el) ? el.value : lettersOf(el).text }));
  // Capitals and all, before any other way.
  for (const flags of ["g", "gi"]) {
    const found = texts.flatMap(({ el, text }) =>
      [...text.matchAll(patternOf(first, flags))].flatMap(({ index: from, 0: words }) => {
        if (!last) return [{ el, from, to: from + words.length }];
        const ends = patternOf(last, flags);
        for (ends.lastIndex = from; ; ends.lastIndex -= 1) {
          const end = ends.exec(text);
          if (!end) return [];
          if (ends.lastIndex >= from + words.length) return [{ el, from, to: ends.lastIndex }];
        }
      }),
    );
    if (found.length) return found;
  }
  return [];
}

export const wordsOf = ({ el, from, to }: Passage) => (typed(el) ? el.value : lettersOf(el).text).slice(from, to);

/** Where a letter of an editor is in the page. `ends`: what comes before it, and not what follows. */
function spotIn({ nodes }: Letters, at: number, ends = false): [Text, number] | undefined {
  const one = nodes.findLast(({ from }) => (ends ? from < at : from <= at)) ?? nodes[0];
  return one && [one.node, Math.min(one.node.data.length, at - one.from)];
}
/** The place of the window where it begins. Of a plain field, where a cursor is best seen. */
export function placeOf({ el, from }: Passage): Point {
  const spot = editor(el) ? spotIn(lettersOf(el), from) : undefined;
  if (!spot) return pointOn(el);
  const range = document.createRange();
  range.setStart(...spot);
  range.setEnd(spot[0], Math.min(spot[0].data.length, spot[1] + 1));
  const { left, top, bottom } = range.getBoundingClientRect();
  return [left, (top + bottom) / 2];
}
/** The element that holds it, to be scrolled to. */
export const lineOf = ({ el, from }: Passage) => (editor(el) && spotIn(lettersOf(el), from)?.[0].parentElement) || el;

/** Several lines, as an editor takes them at once. False: this one takes nothing that is pasted. */
function pasted(el: HTMLElement, text: string) {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", text);
  const init = { clipboardData, bubbles: true, cancelable: true, composed: true };
  return !el.dispatchEvent(new ClipboardEvent("paste", init));
}
/** An editor has drawn by then what it took. */
const DRAWS = 12;
const REFUSED = "The editor didn't take this text.";
/** In place of what `marks` marks in an editor: `words`, as they are then to be. It keeps the page's own undo. */
async function put(el: HTMLElement, marks: () => void, words: () => string): Promise<string | undefined> {
  focusOn(el);
  marks();
  // It hears where the caret is a moment after that got there.
  await frame();
  const [was, text] = [el.innerText, words()];
  // One that draws only some of its lines takes several typed at once for a change to those next to them.
  if (!text.includes("\n") || !pasted(el, text)) document.execCommand(text ? "insertText" : "delete", false, text);
  // Of a long text it may draw only the end, where the caret is now.
  const end = loose(text).slice(-60);
  const took = () => el.innerText !== was && loose(el.innerText).includes(end);
  for (let n = 0; n < DRAWS && !took(); n++) await frame();
  return took() ? undefined : REFUSED;
}

/** Other words in place of these. Says what went wrong, if anything did. */
export async function rewrite({ el, from, to }: Passage, text: string): Promise<string | undefined> {
  if (typed(el)) return fill(el, el.value.slice(0, from) + text + el.value.slice(to));
  const letters = lettersOf(el);
  const [start, end] = [spotIn(letters, from), spotIn(letters, to, true)];
  return start && end
    ? put(
        el,
        () => getSelection()?.setBaseAndExtent(...start, ...end),
        () => text,
      )
    : REFUSED;
}

/** As a person goes to the end of a long text: an editor that draws only the lines in sight draws the last ones then. */
function toEnd(el: HTMLElement) {
  const selection = getSelection();
  selection?.selectAllChildren(el);
  selection?.collapseToEnd();
  const mac = /mac/i.test(navigator.platform);
  const key = { key: "End", code: "End", keyCode: 35, ctrlKey: !mac, metaKey: mac };
  el.dispatchEvent(new KeyboardEvent("keydown", { ...key, bubbles: true, cancelable: true, composed: true }));
}
/** More at the end of what it holds: in a text on a line of its own. Says what went wrong, if anything did. */
export async function append(el: HTMLElement, text: string): Promise<string | undefined> {
  if (takes(el) !== "text") return "Not an editable text field.";
  if (typed(el)) {
    const lines = isText(el);
    const apart = !el.value || (lines ? /\n[^\S\n]*$/ : /\s$/).test(el.value) ? "" : lines ? "\n" : " ";
    return fill(el, el.value + apart + text);
  }
  const apart = () => (/\S[^\n]*$/.test(el.innerText) ? "\n" : "");
  return put(
    el,
    () => toEnd(el),
    () => apart() + text,
  );
}
/** The place of the window where the caret stands in an editor. None: it isn't there. */
export function caretIn(el: HTMLElement): Point | undefined {
  const selection = getSelection();
  if (!editor(el) || !selection?.rangeCount || !el.contains(selection.focusNode)) return;
  const { left, top, bottom } = selection.getRangeAt(0).getBoundingClientRect();
  return bottom > top ? [left, (top + bottom) / 2] : undefined;
}
/** Where the last letter it holds is now. */
export function endOf(el: HTMLElement): Passage {
  const { length } = (typed(el) ? el.value : lettersOf(el).text).trimEnd();
  return { el, from: Math.max(0, length - 1), to: length };
}
