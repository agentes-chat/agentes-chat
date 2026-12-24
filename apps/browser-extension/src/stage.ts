/**
 * Several agents on a page that has one of many things for everybody: one tab in front, one selected item, one open
 * panel (ADR 0335 §7). Nobody gets the page to itself. Each agent keeps the place it chose, and before a step of its
 * that leans on it, what another agent turned is turned back. One in the middle of its steps keeps its place for a
 * moment: a click that would take it away waits, so two that need one place work in it by turns, several steps each.
 * Most clicks take nothing from anybody. What is a place, and what it shows, is learned from what each click did.
 */

/** A control as the stage knows it. */
export interface Piece<E> {
  el: E;
  /** Its kind and the words its series shares: “Select clip …”, “Padrão …”. */
  family: string;
  /** How a series that counts ends: thirty steps of a drum machine are alike, whichever instrument they are of. */
  shape?: string;
  /** The page itself says it is where one is, and not a setting: a tab, an item of a list, what opens a panel. */
  place?: boolean;
  /** Of those, one that shows a part of the page, as a tab or what folds, and is no item of anything. */
  part?: boolean;
  /** It opens a menu, which is there for one choice and closes by itself. */
  menu?: boolean;
  /** It is something to do, as an item of a menu, and no place to be at. */
  acts?: boolean;
  name?: string;
}
export type Control = Omit<Piece<unknown>, "el" | "name"> & { name: string; holds: string };
/** The page at one moment: all its controls with what they hold, and those that are on. */
export interface Shown<E> {
  on: Set<E>;
  controls: Map<E, Control>;
}
/** Controls of which one is on at a time, as far as clicks have shown. */
interface Group<E> {
  families: Set<string>;
  /** The parts of the page that change with the one that is on. None known: it could be any. */
  areas: Set<E>;
  /** A tab another agent turned is turned back for whoever saw it. Its choice of a drum kit isn't. */
  place: boolean;
  /** The names of all that its clicks showed or changed. */
  shown: Set<string>;
  /** One was seen to take the place of another. */
  one: boolean;
  /** The series whose clicks were seen to leave none on: a button that removes it, or a choice that lets go of it. */
  ends: Set<string>;
  /** Who chose in it last and when, and since when it is that one's. */
  holder?: { actor: Actor<E>; from: number; at: number };
}
type Choice<E> = {
  piece: Piece<E>;
  /** The page says that it is on. Else nobody can tell, and it is never clicked again unasked. */
  marked: boolean;
  /** When another agent's click turned it off. */
  taken?: number;
  /** It was on when this agent looked, and it never clicked it. */
  seen: boolean;
  /** What wasn't there before and came selected with it: what a panel begins with, or a thing the click added. */
  brought: E[];
};
/** What a click brought up: one control in it, and what was clicked, by its name too. */
type Box<E> = {
  el: E;
  one: E;
  from: E;
  by: string;
  /** A part that was closed, and nothing the click added. */
  closed?: boolean;
  /** It shows how the thing that was clicked is set, for as long as that is the one selected. */
  sets?: boolean;
  /** Nothing outside it can be used until it closes: the series of what opens it. */
  covers?: string;
};
/** One agent on the page. */
export interface Actor<E> {
  /** Where it is, in each group, in the order it got there. */
  choices: Map<Group<E>, Choice<E>>;
  /** What its clicks brought that came on: the thing it is at may be one of them, and how that is set is too. */
  came: E[];
  /** What it was brought with: a click on any of that by somebody else sets the thing and takes no place. */
  showed: Set<E>;
  /** What was on when it last saw the page, by family. */
  saw: Map<E, string>;
  /** Until when it is in the middle of its steps, and whether all that is left of those only looks. */
  until: number;
  looks?: boolean;
  /** The fields it wrote in them, and when: a playhead or a search is one for everybody too. */
  wrote: Map<E, number>;
  /** Since when it waits for others, when it last asked, and the place it is about. None: what it opens covers the page. */
  since?: number;
  wants?: { group?: Group<E>; at: number };
  /** When it clicked what opens something over the whole page, until that is there. */
  covering?: number;
  /** What its last click brought up, when another agent clicked outside it, and when such a click closed it. */
  box?: Box<E> & { outside?: number; shut?: number };
}
export const newActor = <E>(): Actor<E> => ({
  choices: new Map(),
  came: [],
  showed: new Set(),
  saw: new Map(),
  until: 0,
  wrote: new Map(),
});

/** What a click did, once the page answered it. */
type Did<E> = {
  by: Actor<E>;
  piece: Piece<E>;
  before: Shown<E>;
  /** The controls it showed or changed. */
  shown: E[];
  /** What was on where something else is now. `sure`: they are of one series, so a click on it again only shows. */
  instead?: { el: E; sure: boolean };
};
type Effect<E> = {
  by: Actor<E>;
  piece: Piece<E>;
  before: Shown<E>;
  at: number;
  /** The page's count of changes, and when it last went up. */
  count: number;
  moved?: number;
  dragged: boolean;
  /** The parts of the page that clicks like it changed before, until one of them does. */
  expects: E[];
  /** It selected something and nothing showed that yet: how often the page had changed by then. */
  silent?: number;
};
export interface Page<E> {
  isOn(el: E): boolean;
  /** Still there for a person to see. */
  shows(el: E): boolean;
  contains(outer: E, inner: E): boolean;
  parent(el: E): E | null;
  /** The same control after the page drew it again. */
  now(el: E): E | undefined;
  /** Its name as it is now. */
  name(el: E): string;
  /** Of controls alike: this one can be that old one, by where each stands. */
  again?(el: E, old: E): boolean;
}

/** The page answered a click once it changed and then stayed still for this long. */
const STILL_MS = 30;
/** One that changes nothing has this long to begin, and one that never stays still this long in all. */
const SILENT_MS = 90;
const SETTLED_MS = 400;
/** Many a page marks what is selected first and shows it a moment later: where it is known to, and where it isn't. */
const EXPECTS_MS = 300;
const LEARNS_MS = 200;
/** How long one in the middle of its steps is waited for, longer when it only just got its place, and never more than this. */
const PATIENCE_MS = 600;
const TURN_MS = 1_000;
const PATIENCE_MOST_MS = 3_000;
/** One that waits asks again and again. After this long it doesn't any more. */
const ASKS_MS = 150;
/** More that come on at once are data, not where somebody is. */
const PLACES = 4;
/** On or off by themselves: how something is set, and no thing somebody is at. */
const SWITCHES = /^(switch|checkbox|radio)\b/;
/** What it is called is what it is, and many a page uses the element of one for another. */
const TABS = /^tab\b/;

/** The words the controls of one series share. */
export function familyOf(kind: string, label: string): string {
  const words = label.replace(/\d+/g, "#").split(" ");
  return `${kind} ${words.length > 1 ? `${words.slice(0, Math.min(2, words.length - 1)).join(" ")} …` : label}`;
}

export class Stage<E extends object> {
  private groups = new Map<string, Group<E>>();
  /** Series and shapes whose clicks change nothing but the control itself. */
  private plain = new Set<string>();
  /** Those of which it is known that one selects something and shows nothing. */
  private silent = new Set<string>();
  private effect?: Effect<E>;
  /** Whose box is a menu: a click anywhere outside it closes it. */
  private menus = new Set<string>();
  /** The series that open what covers the page. */
  private covers = new Set<string>();
  readonly actors = new Set<Actor<E>>();

  constructor(private page: Page<E>) {}

  private group({ family, place = false }: Pick<Piece<E>, "family" | "place">): Group<E> {
    const known = this.groups.get(family);
    if (known) {
      known.place ||= place;
      return known;
    }
    const group: Group<E> = {
      ...{ families: new Set([family]), areas: new Set(), shown: new Set(), ends: new Set() },
      ...{ place, one: false },
    };
    this.groups.set(family, group);
    return group;
  }
  /** One takes the place of the other: from now on they are one group. */
  private join(a: Group<E>, b: Group<E>) {
    a.one = true;
    if (a === b) return;
    for (const family of b.families) {
      a.families.add(family);
      this.groups.set(family, a);
    }
    for (const area of b.areas) a.areas.add(area);
    for (const name of b.shown) a.shown.add(name);
    for (const family of b.ends) a.ends.add(family);
    a.place ||= b.place;
    for (const { choices } of this.actors) {
      const choice = choices.get(b);
      choices.delete(b);
      if (choice && !choices.has(a)) choices.set(a, choice);
    }
  }

  /** Clicks on it change only itself, as a step of a drum machine: they wait for nobody and nobody waits for them. */
  isPlain(piece: Pick<Piece<E>, "family" | "shape">) {
    return this.isIn(this.plain, piece);
  }
  private isIn(those: Set<string>, { family, shape }: Pick<Piece<E>, "family" | "shape">) {
    return those.has(family) || (!!shape && those.has(shape));
  }
  /** It is one of those of which only one is on. */
  isOne(piece: Piece<E>) {
    return !this.isPlain(piece) && this.groups.get(piece.family)?.one === true;
  }

  /** Its agent has something new to do: it begins with the page as that is now. */
  begins(actor: Actor<E>) {
    actor.choices.clear();
    actor.came = [];
    actor.box = undefined;
  }
  /**
   * It is at its steps. `ms`: how long the next one may take to come. None: they are over. `used`: what this step was
   * on, which says that it is still at the place that shows it.
   */
  goesOn(actor: Actor<E>, now: number, ms: number, looks = false, used?: Piece<E>) {
    actor.until = now + ms;
    actor.looks = looks;
    actor.since = actor.wants = undefined;
    if (!ms) actor.wrote.clear();
    // A step that only sets itself can as well be made later: those go by turns.
    if (!ms || !used || this.isPlain(used)) return;
    for (const [group, choice] of actor.choices)
      if (group.holder?.actor === actor && this.leans(group, choice, used)) group.holder.at = now;
  }

  /** A click that may turn something, or a drag, about to happen. `count`: how often the page changed so far. */
  clicks(by: Actor<E>, piece: Piece<E>, before: Shown<E>, now: number, count: number, dragged = false) {
    const its = this.groups.get(piece.family);
    const expects = its && !dragged && !before.on.has(piece.el) ? this.there(its.areas) : [];
    this.effect = { by, piece, before, at: now, count, dragged, expects };
    by.covering = this.covers.has(piece.family) && !dragged ? now : undefined;
  }
  private opensMenu({ menu, name = "" }: Piece<E> | Control) {
    return menu || this.menus.has(name);
  }
  /** Its click brought that up. `menu`: the page calls it one. Of any other box it is learned (`clicked`). */
  opens(actor: Actor<E>, box: Box<E>, menu: boolean) {
    if (menu) this.menus.add(box.by);
    if (box.covers) this.covers.add(box.covers);
    actor.box = { ...box };
    actor.covering = undefined;
  }
  /** What this opens closes by itself, so a click on it again only shows that. */
  isMenu(name: string) {
    return this.menus.has(name);
  }
  /** The menu it opened, while that is there: what it goes on with is in it. */
  menuOf({ box }: Actor<E>): E | undefined {
    return box && this.menus.has(box.by) && this.page.shows(box.el) ? box.el : undefined;
  }
  /** Any click. One outside another agent's box shows whether that closes it. */
  clicked(by: Actor<E>, el: E, now: number) {
    if (by.box) by.box.outside = undefined;
    for (const { box } of this.actors)
      if (box && box !== by.box && this.page.shows(box.el) && !this.page.contains(box.el, el)) box.outside = now;
  }
  private learnsMenus(now: number) {
    for (const { box } of this.actors) {
      if (!box || box.outside === undefined) continue;
      const one = this.page.now(box.one);
      const closed = !this.page.shows(box.el) && !(one && this.page.shows(one));
      if (!closed && now - box.outside < SILENT_MS) continue;
      if (closed && !box.sets) this.menus.add(box.by);
      else this.menus.delete(box.by);
      if (closed) box.shut = box.outside;
      box.outside = undefined;
    }
  }
  /** The last click that may have turned something is still to be looked at (`settled`). */
  get pending() {
    return !!this.effect;
  }
  /** Something changed on the page. */
  changes(el: E) {
    const { effect } = this;
    if (effect?.expects.some((area) => this.page.contains(area, el))) effect.expects = [];
  }
  /** Those parts of the page that are still there. */
  private there(areas: Iterable<E>) {
    return [...areas].filter((area) => this.page.now(area) === area);
  }
  /** Whether the page is still answering it. Until then nobody can tell what is on. */
  settling(now: number, count: number): boolean {
    const { effect } = this;
    if (!effect) return false;
    if (count !== effect.count) {
      effect.count = count;
      effect.moved = now;
    }
    if (now - effect.at >= SETTLED_MS) return false;
    const { expects, silent } = effect;
    if (expects.length && now - effect.at < EXPECTS_MS && this.there(expects).length === expects.length) return true;
    if (silent === count && now - effect.at < LEARNS_MS) return true;
    return effect.moved === undefined ? now - effect.at < SILENT_MS : now - effect.moved < STILL_MS;
  }

  /**
   * What that click did: what it turned on and off, and the controls it showed or changed, which are returned with what
   * was on where something else is now (`instead`, `sure` when they are of one series). None, and still `pending`, for
   * the first of a series that selected something and showed nothing yet.
   */
  settled(after: Shown<E>, now = Number.POSITIVE_INFINITY): Did<E> | undefined {
    const { effect } = this;
    if (!effect) return;
    const { by, piece, before, dragged } = effect;
    const { el } = piece;
    const again: Again<E> = (now, old) => this.page.again?.(now, old) ?? true;
    const [gained, gone] = turned(before, after, again);
    const lost = gone.filter((e) => e !== el);
    const shown = differing(before, after, again).filter((e) => e !== el && !gained.includes(e) && !lost.includes(e));
    if (gained.length + gone.length && !shown.length && !this.isIn(this.silent, piece)) {
      if (!this.groups.get(piece.family)?.areas.size && now - effect.at < LEARNS_MS) {
        effect.silent = effect.count;
        return;
      }
      this.silent.add(piece.family);
      if (piece.shape) this.silent.add(piece.shape);
    }
    this.effect = undefined;
    const itself = before.on.has(el) !== after.on.has(el) || said(before, el) !== said(after, el);
    const did: Did<E> = { by, piece, before, shown: [...shown, ...gained.filter((e) => e !== el)] };
    // One that is on with it, as a note in the row of its whole track, is its own doing too.
    const alone = !lost.length && did.shown.every((e) => gained.includes(e) && before.controls.has(e));
    if (itself && alone && this.independent(piece, before, after)) {
      this.plain.add(piece.family);
      if (piece.shape) this.plain.add(piece.shape);
      return did;
    }
    const pieceOf = (e: E): Piece<E> =>
      e === el ? piece : { el: e, ...(after.controls.get(e) ?? before.controls.get(e) ?? piece) };
    // Where it is now: what it clicked, the parts and rows that came on with it, and a thing it added that comes selected.
    const came = gained.filter(
      (e) => e !== el && (after.controls.get(e)?.place || !before.controls.has(e)) && onlyOne(after, e),
    );
    const places = came.filter((e) => after.controls.get(e)?.place);
    const things = came.filter((e) => !places.includes(e) && !SWITCHES.test(pieceOf(e).family));
    const marks = after.on.has(el);
    const stood = this.standsFor(el, [...(marks ? [el] : []), ...things], lost, before);
    const item = stood ?? (marks ? el : undefined);
    const on = [
      ...(marks ? [el] : []),
      ...(places.length < PLACES ? places : []),
      ...(item && item !== el ? [item] : []),
    ];
    // What the page doesn't mark may be selected all the same, unless it is gone with its own click or added something.
    const unsaid = !on.length && !things.length && !dragged && !piece.acts && this.page.now(el);
    const chosen = (unsaid ? [el] : on).map(pieceOf);
    const single = lost.filter((e) => onlyOne(before, e));
    // The button that added a thing takes nobody's place: the thing does.
    const marked = chosen.filter((c) => after.on.has(c.el) && (c.el !== el || item === el));
    /** What was on where one of these is now. */
    const taken = new Set<E>();
    for (const c of marked) {
      const series = (e: E) => before.controls.get(e)?.family ?? "";
      const [kind] = c.family.split(" ");
      const same = single.filter((e) => series(e) === c.family);
      // Of others of its kind only the one next to it: a panel's own buttons go off with it too.
      const other = same.length
        ? undefined
        : this.nearest(
            single.filter(
              (e) => !marked.some(({ family }) => family === series(e)) && series(e).startsWith(`${kind} `),
            ),
            [c.el],
          );
      for (const e of other ? [other] : same) {
        const control = before.controls.get(e);
        if (control) this.join(this.group(c), this.group(control));
        taken.add(e);
        if (c.el === item) did.instead = { el: e, sure: !other };
      }
      // One of a series of which one is on adds nothing: what stood by it as it came on was how it is set.
      for (const { choices } of this.actors)
        for (const choice of choices.values()) if (same.includes(choice.piece.el)) choice.brought = [];
    }
    // One of a series that the page never marks, clicked where something else was selected: it is in that one's place.
    if (unsaid && did.shown.length && !this.opensMenu(piece) && hasSeveral(after, piece))
      for (const e of this.items(single, before)) {
        const control = this.stands(e) && before.controls.get(e);
        if (!control) continue;
        this.join(this.group(piece), this.group(control));
        taken.add(e);
      }
    for (const e of single) {
      const control = !taken.has(e) && before.controls.get(e);
      if (control) this.groups.get(control.family)?.ends.add(piece.family);
    }
    const main = this.group(item ? pieceOf(item) : (chosen[0] ?? piece));
    const areas = did.shown.flatMap((e) => this.area(e, item ?? el) ?? []);
    for (const area of areas) main.areas.add(area);
    // What came on with it, as the tab a panel begins with, says something of that panel and not of the whole page.
    for (const c of chosen) {
      const group = this.group(c);
      const own = group === main || group.areas.size ? undefined : this.area(c.el, item ?? el);
      if (own) group.areas.add(own);
    }
    for (const e of did.shown) main.shown.add(after.controls.get(e)?.name ?? "");
    main.place ||= did.shown.length > 0;
    /** In a part that it changed in more than one place: how the thing selected now is set. */
    const isSet = (e: E) => areas.some((area, i) => areas.indexOf(area) < i && this.page.contains(area, e));
    for (const actor of this.actors) {
      if (actor === by) continue;
      for (const e of lost) {
        const family = actor.saw.get(e);
        const group = family && this.groups.get(family);
        // Whoever saw on what went off goes on as if it still were.
        if (family && group && !actor.choices.has(group) && (taken.has(e) || before.controls.get(e)?.place))
          actor.choices.set(group, {
            piece: { ...pieceOf(e), family },
            marked: true,
            taken: effect.at,
            seen: true,
            brought: [],
          });
      }
      for (const choice of actor.choices.values()) if (lost.includes(choice.piece.el)) choice.taken = effect.at;
      const back = [...actor.choices.values()].some(
        (choice) => choice.marked && !choice.seen && lost.includes(choice.piece.el) && !this.adds(choice),
      );
      // Of all that came on with its click, what it was at went off and is still there, next to what is on instead.
      const off = back || actor.showed.has(el) ? [] : actor.came.filter((e) => lost.includes(e) && !isSet(e));
      const was = this.nearest(
        off.filter((e) => this.stands(e)),
        item ? [item] : things.length ? things : [el],
      );
      if (was) {
        const others = [...actor.choices];
        actor.choices.clear();
        this.at(actor, pieceOf(was), true).taken = effect.at;
        for (const [group, choice] of others) if (!actor.choices.has(group)) actor.choices.set(group, choice);
        actor.came = [];
      }
      const unmarked = actor.choices.get(main);
      if (unmarked && !unmarked.marked && unmarked.piece.el !== el) unmarked.taken = effect.at;
    }
    // One that only just got its place back has a turn again.
    const stays = main.holder?.actor === by && by.choices.get(main)?.taken === undefined;
    main.holder = { actor: by, from: stays ? (main.holder?.from ?? effect.at) : effect.at, at: effect.at };
    for (const [group, choice] of by.choices) if (lost.includes(choice.piece.el)) by.choices.delete(group);
    if (things.length) by.showed.clear();
    for (const e of did.shown) by.showed.add(e);
    by.came = item && item !== el ? [] : [...by.came.filter((e) => !lost.includes(e)), ...things];
    const its = item && this.group(pieceOf(item));
    // Of one group it is at the thing itself, and not at what came on with it.
    for (const c of chosen)
      if (c.el === item || this.group(c) !== its)
        this.at(by, c, after.on.has(c.el), c.el === el && stood !== el ? things : []);
    // It turned that off itself.
    if (before.on.has(el) && !after.on.has(el)) by.choices.delete(this.group(piece));
    // What it wrote where all write was for this.
    if (piece.acts || dragged || (item ? item !== el : !marks && !this.opensMenu(piece))) by.wrote.clear();
    return did;
  }
  /**
   * Of what came on with a click, the thing that is selected now: it stands where one was that went off, while how it
   * is set stands in a panel. None when nothing was selected there, or when it stands with what was clicked.
   */
  private standsFor(el: E, came: E[], lost: E[], before: Shown<E>): E | undefined {
    const items = this.items(lost, before);
    const one = items.length ? this.nearest(came, items) : undefined;
    return one && (one === el || !this.page.contains(this.around(one, items) ?? el, el)) ? one : undefined;
  }
  /** Of what went off the things that were selected, and no part of the page that was open. */
  private items(lost: E[], before: Shown<E>) {
    return lost.filter((e) => {
      const control = before.controls.get(e);
      return !!control && !control.part && this.groups.get(control.family)?.place;
    });
  }
  /** Another of its series was on and stays on, or it is nothing that is on or off: it takes no other's place. */
  private independent(piece: Piece<E>, before: Shown<E>, after: Shown<E>) {
    const { el } = piece;
    if (!before.on.has(el) && !after.on.has(el)) return true;
    return [...before.on].some((e) => e !== el && after.on.has(e) && alike(piece, before.controls.get(e)));
  }
  private at(actor: Actor<E>, piece: Piece<E>, marked: boolean, brought: E[] = []) {
    const group = this.group(piece);
    const choice: Choice<E> = { piece, marked, seen: false, brought };
    actor.choices.delete(group);
    actor.choices.set(group, choice);
    return choice;
  }
  /** The smallest part of the page that holds this one and one of those. */
  private around(e: E, to: E[]): E | null {
    let up: E | null = e;
    while (up && !to.some((other) => up && this.page.contains(up, other))) up = this.page.parent(up);
    return up;
  }
  /** Of these the one that stands nearest to any of those. None when nothing tells. */
  private nearest([first, ...more]: E[], to: E[]): E | undefined {
    if (!first || !more.length) return first;
    let [best, part, ties] = [first, this.around(first, to), 0];
    for (const e of more) {
      const other = this.around(e, to);
      if (other === part) ties++;
      else if (other && (!part || this.page.contains(part, other))) [best, part, ties] = [e, other, 0];
    }
    return ties || !part ? undefined : best;
  }
  /** Still on the page, drawn again or not. */
  private stands(old: E) {
    const el = this.page.now(old);
    return !!el && this.page.shows(el) && (el === old || this.page.again?.(el, old) !== false);
  }
  /** What it brought is there without it, so its click adds one each time: that one is a choice of its own. */
  private adds({ brought }: Choice<E>) {
    return brought.some((e) => this.stands(e));
  }
  /** The last thing this agent chose that the page marked, whoever has it by now. */
  own({ choices }: Actor<E>): E | undefined {
    const mine = [...choices.values()].filter((choice) => choice.marked && !choice.seen && !this.adds(choice));
    const there = mine.map(({ piece }) => ({ el: this.page.now(piece.el), part: piece.part })).filter(({ el }) => el);
    return (there.findLast(({ part }) => !part) ?? there.at(-1))?.el;
  }
  /**
   * Whether another agent chose something since then that this control has changed with before, or of which nobody
   * knows yet what changes with it.
   */
  turned(actor: Actor<E>, { family, name = "" }: Piece<E>, since: number) {
    return [...this.groups.values()].some(
      ({ holder, families, areas, shown }) =>
        !!holder &&
        holder.actor !== actor &&
        holder.at > since &&
        !families.has(family) &&
        (!areas.size || shown.has(name)),
    );
  }
  /** It wanted this one, which is on already: it is there too. */
  joins(actor: Actor<E>, piece: Piece<E>) {
    this.at(actor, piece, true);
  }

  /** The widest part of the page around a control that isn't around the one that shows it. */
  private area(el: E, by: E): E | undefined {
    let area: E | undefined;
    for (let up: E | null = el; up && !this.page.contains(up, by); up = this.page.parent(up)) area = up;
    return area;
  }

  /** Whether what a control is about changes with this one of the group, which its agent chose or only saw on. */
  private leans(group: Group<E>, { piece: chosen, seen }: Choice<E>, piece: Piece<E>) {
    if (group.families.has(piece.family)) return false;
    // What is in a menu is done to what is selected, wherever that menu is.
    if ((piece.acts || this.opensMenu(piece)) && !chosen.part && !seen) return true;
    const areas = this.there(group.areas);
    return !areas.length || areas.some((area) => this.page.contains(area, piece.el));
  }

  /** This one of its choices can be had again: another agent turned it off, and it is there. */
  private again(choice: Choice<E>): Piece<E> | undefined {
    const { piece, marked, taken } = choice;
    if (!marked || taken === undefined || this.isPlain(piece) || this.adds(choice)) return;
    const el = this.page.now(piece.el);
    if (!el || (TABS.test(piece.family) && this.page.name(el) !== piece.name)) return;
    piece.el = el;
    return this.page.isOn(el) ? undefined : piece;
  }
  /**
   * What to turn on again before this agent's step on a control: the first of its choices that another agent turned
   * off and the control leans on.
   */
  lost({ choices }: Actor<E>, piece: Piece<E>): Piece<E> | undefined {
    for (const [group, choice] of choices) {
      if ((choice.seen && !group.place) || this.opensMenu(choice.piece) || !this.leans(group, choice, piece)) continue;
      const its = this.again(choice);
      if (its) return its;
    }
  }
  /**
   * What may hold a control that isn't on the page: the last thing this agent chose that another one turned off.
   * `like`: what held it before, one of several alike whose clicks only show something. Then it is the agent's own of
   * those, or the one it saw on.
   */
  held({ choices }: Actor<E>, like?: Pick<Piece<E>, "family">): Piece<E> | undefined {
    const those = like && this.groups.get(like.family);
    for (const [group, choice] of [...choices].reverse()) {
      if (like ? group !== those : choice.seen || this.opensMenu(choice.piece)) continue;
      const { piece, marked } = choice;
      const el = like && !marked && this.page.now(piece.el);
      const its = el ? { ...piece, el } : this.again(choice);
      if (its) return its;
    }
  }
  /**
   * What may show again what this agent read and isn't on the page now, the likeliest first: the places it was at that
   * another one turned off, and then those that were on as it read. `isPlace`: whether the page says one of them is.
   */
  showed({ choices, saw }: Actor<E>, isPlace: (el: E) => boolean): E[] {
    const its = [...choices.values()].reverse();
    const own = its.flatMap((choice) => (this.opensMenu(choice.piece) ? [] : (this.again(choice)?.el ?? [])));
    const on = [...saw.keys()].flatMap((el) => this.page.now(el) ?? []);
    return [...new Set([...own, ...on.filter((el) => !this.page.isOn(el) && isPlace(el))])];
  }
  /** Whether this agent had that by then, and another one's click took it or closed what it had opened since. */
  lostSince({ choices, box }: Actor<E>, el: E, since: number) {
    const [taken = 0, shut = 0] = [
      [...choices.values()].find(({ piece }) => piece.el === el)?.taken,
      box?.from === el ? box.shut : undefined,
    ];
    return Math.max(taken, shut) > since;
  }

  /**
   * This agent's choice that the page never marked as on, once another agent chose another of its kind: a step on what
   * they show would land on the other's. Nobody but the agent can tell whether clicking it again selects it.
   */
  displaced(actor: Actor<E>, piece: Piece<E>): Piece<E> | undefined {
    for (const [group, its] of actor.choices) {
      const { piece: choice, marked, taken } = its;
      if (marked || taken === undefined || !group.areas.size) continue;
      if (this.isPlain(choice) || !this.leans(group, its, piece)) continue;
      // One that left the page can't be selected again.
      const el = this.page.now(choice.el);
      if (!el) continue;
      choice.el = el;
      return choice;
    }
  }

  /** Whether clicking this takes from an agent the place it is at. Its place by now, whoever has it. */
  private takes({ el, family }: Piece<E>, { choices, saw, looks }: Actor<E>) {
    const those = [...choices].filter(
      ([{ families, ends }, { seen }]) => (families.has(family) || ends.has(family)) && !(looks && seen),
    );
    if (those.length) return those.some(([, choice]) => choice.piece.el !== el && this.has(choice));
    // Another of a series of which it saw one on: it may lean on that, unless it only looks from here.
    return !looks && [...saw].some(([seen, series]) => seen !== el && series === family && this.page.isOn(seen));
  }
  /** Its agent is there, as far as the page tells. */
  private has({ piece, marked, taken }: Choice<E>) {
    return marked ? this.page.isOn(piece.el) : taken === undefined;
  }

  /**
   * This agent was shown the page. What it saw on is where it is, until it chooses. Another's menu is that one's, and
   * so is a thing another one selected.
   */
  shows(actor: Actor<E>, { on, controls }: Shown<E>) {
    actor.saw.clear();
    const theirs = [...this.actors].flatMap((other) =>
      other === actor
        ? []
        : [...other.choices.values()].flatMap((c) => (c.seen || c.taken !== undefined ? [] : c.piece.el)),
    );
    for (const el of on) {
      const control = controls.get(el);
      if (control && !this.opensMenu(control) && (control.place || !theirs.includes(el)))
        actor.saw.set(el, control.family);
    }
    for (const [group, { seen }] of actor.choices) if (seen) actor.choices.delete(group);
  }

  /**
   * Whether this agent's step waits for others in the middle of theirs, whose place it would take, whose menu it would
   * close or whose field it would write over. Nobody is waited for longer than a moment.
   */
  waits(actor: Actor<E>, piece: Piece<E>, action: "click" | "write", now: number): boolean {
    this.learnsMenus(now);
    // Nobody else goes on until its menu closes.
    const own = this.menuOf(actor);
    if (own && this.page.contains(own, piece.el)) return false;
    const its = this.groups.get(piece.family);
    if (action === "click" && its && this.yields(actor, piece, its, now)) return true;
    const covers = action === "click" && this.covers.has(piece.family);
    const due = ({ covering = -SETTLED_MS }: Actor<E>) => now - covering < SETTLED_MS;
    const holder = [...this.actors].find((other) => {
      if (other === actor || other.until <= now) return false;
      if (due(other)) return true;
      const { box } = other;
      if (box && this.menus.has(box.by) && this.page.shows(box.el) && !this.page.contains(box.el, piece.el))
        return true;
      if (covers && [...other.choices.values()].some((choice) => !choice.seen && this.has(choice))) return true;
      if (action === "click") return !this.isPlain(piece) && this.takes(piece, other);
      const [mine, theirs] = [actor.wrote.get(piece.el), other.wrote.get(piece.el)];
      if (theirs === undefined || (mine !== undefined && mine < theirs)) return false;
      // One that lost its place writes there again only once it has it back.
      return ![...other.choices.values()].some((c) => c.taken !== undefined && !c.seen);
    });
    if (!holder) return false;
    actor.since ??= now;
    if (action === "click") actor.wants = { ...(covers ? {} : { group: its }), at: now };
    const waited = now - actor.since;
    const turns = covers ? [...this.groups.values()] : its ? [its] : [];
    // What it only just selected it has yet to use, however long it has been there.
    const taken = turns.some(
      ({ holder: turn }) => turn?.actor === holder && (now - turn.from < TURN_MS || now - turn.at < PATIENCE_MS),
    );
    // A field for all is set for what its agent does next: where a title goes, what a search is to find.
    const fresh = due(holder) || (action === "click" ? taken : !holder.looks);
    return waited < (fresh ? PATIENCE_MOST_MS : PATIENCE_MS);
  }
  /**
   * It has had its turn and is about to go on to the next thing, while others wait for the place: now they lose the
   * least by it, and so does it.
   */
  private yields(actor: Actor<E>, { el }: Piece<E>, its: Group<E>, now: number) {
    const [turn, at] = [its.holder, actor.choices.get(its)];
    if (turn?.actor !== actor || now - turn.from < TURN_MS || !at || at.piece.el === el || !this.has(at)) return false;
    const waits = ({ wants }: Actor<E>) => !!wants && now - wants.at < ASKS_MS && (!wants.group || wants.group === its);
    if (![...this.actors].some((other) => other !== actor && waits(other))) return false;
    actor.until = now;
    actor.since ??= now;
    return now - actor.since < PATIENCE_MS;
  }
}

const said = <E>({ controls }: Shown<E>, el: E) => {
  const control = controls.get(el);
  return control && `${control.name}${control.holds}`;
};
const alike = (a: Pick<Control, "family" | "shape">, b?: Control) =>
  a.family === b?.family || (!!a.shape && a.shape === b?.shape);
const hasSeveral = <E>({ controls }: Shown<E>, { family }: Pick<Control, "family">) =>
  [...controls.values()].filter((control) => control.family === family).length > 1;
/** Whether no other of its series is on. Of several that are, each is data, as the notes of a tune, and no place. */
function onlyOne<E>({ on, controls }: Shown<E>, el: E) {
  const own = controls.get(el);
  return !!own && ![...on].some((e) => e !== el && alike(own, controls.get(e)));
}
type Says<E> = (el: E) => string | undefined;
type Again<E> = (now: E, old: E) => boolean;
function byName<E>(els: E[], says: Says<E>) {
  const all = new Map<string, E[]>();
  for (const el of els) {
    const name = says(el) ?? "";
    const same = all.get(name);
    if (same) same.push(el);
    else all.set(name, [el]);
  }
  return all;
}
/**
 * Those of `some` that have no like among `others`: a control drawn again is another element and the same one. With
 * more alike than there were, the page tells which ones they are (`pair`), and if it can't, the first ones.
 */
function without<E>(some: E[], others: E[], says: Says<E>, said: Says<E>, pair: Again<E>) {
  const were = byName(others, said);
  const like = new Set<E>();
  for (const [name, all] of byName(some, says)) {
    const left = new Set(all);
    const olds = were.get(name) ?? [];
    let unsaid = olds.length;
    for (const other of olds) {
      const [one, more] = olds.length < all.length ? [...left].filter((el) => pair(el, other)) : [];
      if (!one || more) continue;
      left.delete(one);
      like.add(one);
      unsaid--;
    }
    for (const el of [...left].slice(0, unsaid)) like.add(el);
  }
  return some.filter((el) => !like.has(el));
}
/** What came on and what went off. */
function turned<E>(before: Shown<E>, after: Shown<E>, again: Again<E>): [gained: E[], lost: E[]] {
  const on = [...after.on].filter((e) => !before.on.has(e));
  const off = [...before.on].filter((e) => !after.on.has(e));
  const was: Says<E> = (el) => before.controls.get(el)?.name;
  const is: Says<E> = (el) => after.controls.get(el)?.name;
  // One that is still there and went off has no like: it is itself.
  const drawn = (els: E[], there: Map<E, Control>) => els.filter((el) => !there.has(el));
  const [came, left] = [drawn(on, before.controls), drawn(off, after.controls)];
  const fresh = without(came, left, is, was, again);
  const gone = without(left, came, was, is, (old, now) => again(now, old));
  return [
    on.filter((el) => !came.includes(el) || fresh.includes(el)),
    off.filter((el) => !left.includes(el) || gone.includes(el)),
  ];
}
/** The controls that weren't there before, or that say something else. */
function differing<E>(before: Shown<E>, after: Shown<E>, again: Again<E>): E[] {
  const fresh = [...after.controls.keys()].filter((el) => said(before, el) !== said(after, el));
  const gone = [...before.controls.keys()].filter((el) => !after.controls.has(el));
  return without(
    fresh,
    gone,
    (el) => said(after, el),
    (el) => said(before, el),
    again,
  );
}
