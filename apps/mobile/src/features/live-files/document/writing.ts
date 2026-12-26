import type { LiveRoom, LiveSelection } from "@agenteschat/client";
import { LOCAL } from "@agenteschat/live";
import { type DocBlock, deleteBlocks, readBlock, replaceBlocks } from "@agenteschat/live/document";
import { normalizeHref } from "@agenteschat/live/rich";
import { caretOf, placeNow } from "./blocks";
import {
  type Caret,
  joinBlock,
  linkHere,
  linkRange,
  openEnd,
  type Place,
  placeAt,
  splitBlock,
  takeBack,
  typeInto,
  wordsOf,
} from "./edits";
import { askSelection } from "./logic";
import {
  formatRange,
  hasMark,
  type Marks,
  mapCaret,
  marksAt,
  plainOf,
  rangeHas,
  type TextDiff,
  textDiff,
  typedDiff,
  withMark,
} from "./text";

/**
 * Writing in a document on the phone (ADR 0200, ADR 0339): which block is written in, what is chosen there, what the
 * tools over the keyboard light and do, and where the others see this person. It draws nothing: the block's field says
 * what was typed and where its caret went, the tools what was pressed, and the screen draws `state`.
 */

/** The block written in. `place`: what its field is to have chosen, until the person moves it. */
export interface Taken {
  id: string;
  place?: Caret | undefined;
}

/** Which tools are in effect where the caret is. */
export interface Lit {
  bold: boolean;
  italic: boolean;
  link: boolean;
}

export interface WritingState {
  taken: Taken | null;
  lit: Lit;
  /** What the glass over the keyboard holds: the tools, everything the block can be, or the place for an address. */
  over: "tools" | "styles" | "address";
}

/** What the person is told: the document refused an edit, a link has no word to go on, an address that isn't one. */
export type WritingTrouble = "refused" | "noWord" | "noAddress";

const DARK: Lit = { bold: false, italic: false, link: false };
const START: Caret = { start: 0, end: 0 };

export type Writing = ReturnType<typeof createWriting>;

export function createWriting({
  room,
  trouble,
  focus,
}: {
  room: Pick<LiveRoom, "doc" | "setLocal" | "destroyed">;
  trouble: (what: WritingTrouble) => void;
  /** Gives the keyboard back to the words, from the address's field. */
  focus: () => void;
}) {
  const { doc } = room;
  let state: WritingState = { taken: null, lit: DARK, over: "tools" };
  let caret = START;
  /** Marks turned on or off with nothing chosen: what is typed next at that place takes them. */
  let pending: { marks: Marks; at: number } | null = null;
  /** The empty paragraph a touch under the text made: it goes again if nothing comes of it. */
  let made: string | null = null;
  /** What the address being typed goes on, by the letters around it. */
  let linked: ReturnType<typeof caretOf> | null = null;
  const heard = new Set<() => void>();

  /** The words written in, as stored now: a block of another kind is another node. */
  const words = () => (state.taken ? wordsOf(doc, state.taken.id) : null);

  const litNow = (): Lit => {
    const at = words();
    if (!at) return DARK;
    const { start, end } = caret;
    const marks = pending?.marks ?? marksAt(at, start);
    const has = (mark: string) => (end > start ? rangeHas(at, start, end, mark) : hasMark(marks, mark));
    return { bold: has("bold"), italic: has("italic"), link: linkHere(at, caret) !== null };
  };

  /** Tells the screen where writing is, when that changed, and everyone else in the file where this person's caret is. */
  const say = (next: Partial<Omit<WritingState, "lit">> = {}) => {
    const was = state;
    state = { ...was, ...next };
    const lit = litNow();
    if (lit.bold !== was.lit.bold || lit.italic !== was.lit.italic || lit.link !== was.lit.link) state.lit = lit;
    if (state.taken === was.taken && state.over === was.over && state.lit === was.lit) state = was;
    else for (const tell of [...heard]) tell();
    if (room.destroyed || !(state.taken || was.taken)) return;
    const at = words();
    room.setLocal(
      state.taken
        ? {
            mode: "editing",
            sel: { document: [state.taken.id] },
            cursorPm: at ? caretOf(at, caret) : undefined,
          }
        : { mode: "viewing", sel: undefined, cursorPm: undefined },
    );
  };

  /** Runs an edit of the document: null when it was refused, which is told. */
  const attempt = <T>(edit: () => T): T | null => {
    try {
      return edit();
    } catch {
      trouble("refused");
      return null;
    }
  };
  const format = (range: Caret, marks: Marks) => {
    const at = words();
    if (at) attempt(() => doc.transact(() => formatRange(at, range.start, range.end, marks), LOCAL));
  };

  /** What is chosen, given back to the field: iOS lets go of it when its words are drawn with other marks. */
  const again = (next: Partial<Omit<WritingState, "lit">> = {}) =>
    say({ ...next, taken: state.taken && { id: state.taken.id, place: caret } });

  /** The block written in, its caret the person's again. */
  const free = () => (state.taken?.place ? { id: state.taken.id } : state.taken);

  /** Writing goes on there. Null: it ends. */
  const take = (place: Place | null) => {
    const left = made;
    if (left && left !== place?.id) {
      made = null;
      takeBack(doc, left);
    }
    pending = null;
    linked = null;
    if (place) caret = { start: place.start, end: place.end };
    say({ taken: place && { id: place.id, place: caret }, over: "tools" });
  };

  /** A key that makes, joins or ends blocks: from then on the paragraph a touch made is one the person wants. */
  const go = (change: (id: string) => Place | "ends" | null) => {
    const { taken } = state;
    const next = taken && attempt(() => change(taken.id));
    if (!next) return;
    made = null;
    take(next === "ends" ? null : next);
  };

  /** What the address being typed goes on now, wherever the others' changes took it. */
  const linking = (): Caret | null => {
    if (state.over !== "address" || !linked) return null;
    const start = placeNow(doc, linked.anchor)?.at ?? 0;
    const end = placeNow(doc, linked.head)?.at ?? 0;
    return end > start ? { start, end } : null;
  };

  return {
    subscribe: (tell: () => void) => {
      heard.add(tell);
      return () => void heard.delete(tell);
    },
    state: () => state,
    linking,

    /** Writes in block `id`, the caret after `at` letters (null: after the last). False: the phone doesn't write there. */
    edit: (id: string, at: number | null = null): boolean => {
      const element = wordsOf(doc, id);
      if (!element) return false;
      const { length } = plainOf(element);
      take(placeAt(id, Math.min(at ?? length, length)));
      return true;
    },
    /** Goes on writing under everything. */
    under: () => {
      const end = attempt(() => openEnd(doc));
      if (!end) return;
      take(end.place);
      if (end.made) made = end.place.id;
    },
    end: () => {
      if (state.taken) take(null);
    },
    /** The field of block `id` lost the keyboard (null: the address's, which had taken it from the words'). */
    left: (id: string | null) => {
      if (state.taken && id === (state.over === "address" ? null : state.taken.id)) take(null);
    },

    /** The field of block `id` went from `was` to `next` under the person's fingers. */
    typed: (id: string, was: string, next: string) => {
      const element = wordsOf(doc, id);
      const here = state.taken?.id === id;
      const change = element && (here ? typedDiff(was, next, caret) : textDiff(was, next));
      if (!change) return;
      // What someone else wrote there and the field doesn't show yet moves where this goes.
      const others = textDiff(was, plainOf(element));
      const diff = others ? { ...change, at: mapCaret(change.at, others) } : change;
      // Words typed over others are written as the first of those was.
      const marks = (here && pending?.marks) || marksAt(element, diff.at + (diff.remove > 0 ? 1 : 0));
      const done = attempt(() => ({ place: typeInto(doc, id, diff, marks) }));
      // A field just left tells its last words late: they go in, and writing stays where it went.
      if (!here) return;
      // Refused, the field goes back to the document's words, the caret where it was in them.
      if (!done) return again();
      pending = null;
      if (done.place) {
        made = null;
        take(done.place);
        return;
      }
      const at = change.at + change.insert.length;
      caret = { start: at, end: at };
      say({ taken: free() });
    },
    /** The person's caret, or what they chose, in the field of block `id`. */
    moved: (id: string, to: Caret) => {
      if (state.taken?.id !== id) return;
      caret = { start: to.start, end: to.end };
      // What was turned on for the next words goes once the caret is somewhere else.
      if (pending && (to.end > to.start || to.start < pending.at || to.start > pending.at + 1)) pending = null;
      say({ taken: free() });
    },
    /** What is chosen, once someone else's change in its words is in: it stays on the person's own. */
    through: (diff: TextDiff): Caret => ({ start: mapCaret(caret.start, diff), end: mapCaret(caret.end, diff) }),
    shifted: (id: string, to: Caret) => {
      if (state.taken?.id !== id) return;
      caret = to;
      again();
    },
    /** Return. */
    split: () => go((id) => splitBlock(doc, id, caret)),
    /** Delete, which only at the words' start does more than its field. */
    join: () => {
      if (caret.end === 0) go((id) => joinBlock(doc, id));
    },

    /** Bold or italic: on what is chosen (off when all of it has it), else for the words typed next. */
    toggle: (mark: "bold" | "italic") => {
      const at = words();
      if (!at) return;
      if (caret.end > caret.start) {
        format(caret, { [mark]: rangeHas(at, caret.start, caret.end, mark) ? null : {} });
        again();
        return;
      }
      const marks = pending?.marks ?? marksAt(at, caret.start);
      pending = { marks: withMark(marks, mark, !hasMark(marks, mark)), at: caret.start };
      say();
    },
    /** The block as something else, its words and what is chosen in them the same. */
    restyle: (how: (block: DocBlock) => DocBlock) => {
      const id = state.taken?.id;
      const block = id && readBlock(doc, id);
      if (!id || !block) return;
      const next = how(block);
      if (next !== block) attempt(() => replaceBlocks(doc, id, undefined, [next], LOCAL));
      pending = null;
      again({ over: "tools" });
    },
    /** Block `id` out of the document, unless someone already took it. */
    takeOut: (id: string) => {
      if (readBlock(doc, id)) attempt(() => deleteBlocks(doc, id, undefined, LOCAL));
    },
    styles: (open: boolean) => say({ over: open ? "styles" : "tools" }),
    /** A link comes off where one is. Else its address is asked, for what is chosen or the word the caret is in. */
    link: () => {
      const at = words();
      if (!at) return;
      const here = linkHere(at, caret);
      if (here) {
        format(here, { link: null });
        again();
        return;
      }
      const on = linkRange(at, caret);
      if (!on) return trouble("noWord");
      linked = caretOf(at, on);
      say({ over: "address" });
    },
    /** The address as typed: one that isn't stays in its field, none leaves the words as they were. */
    address: (typed: string | null) => {
      const on = linking();
      if (typed?.trim() && on) {
        const href = normalizeHref(typed);
        if (!href) return trouble("noAddress");
        format(on, { link: { href } });
      }
      linked = null;
      if (on) caret = { start: on.end, end: on.end };
      // Said first: the address's field losing the keyboard to the words' then ends nothing.
      again({ over: "tools" });
      focus();
    },

    /** What is in the person's hands, as a message about it says it: the words chosen, else the block's. */
    about: (): LiveSelection | null => {
      const block = state.taken && readBlock(doc, state.taken.id);
      const at = words();
      if (!block || !at) return null;
      return askSelection(block, plainOf(at).slice(caret.start, caret.end) || undefined);
    },
  };
}
