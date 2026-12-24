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
}
export type Control = Omit<Piece<unknown>, "el"> & { name: string; holds: string };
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
  /** One was seen to take the place of another. */
  one: boolean;
  /** Who chose in it last, and since when it is that one's. */
  holder?: { actor: Actor<E>; from: number };
}
type Choice<E> = {
  piece: Piece<E>;
  /** The page says that it is on. Else nobody can tell, and it is never clicked again unasked. */
  marked: boolean;
  /** Another agent's click turned it off. */
  taken: boolean;
  /** It was on when this agent looked, and it never clicked it. */
  seen: boolean;
};
/** What a click brought up: one control in it, and the name of what was clicked. `closed`: a part that was closed, and nothing the click added. */
type Box<E> = { el: E; one: E; by: string; closed?: boolean };
/** One agent on the page. */
export interface Actor<E> {
  /** Where it is, in each group, in the order it got there. */
  choices: Map<Group<E>, Choice<E>>;
  /** What was on when it last saw the page, by family. */
  saw: Map<E, string>;
  /** Until when it is in the middle of its steps, and whether all that is left of those only looks. */
  until: number;
  looks?: boolean;
  /** The fields it wrote in them: a playhead or a search is one for everybody too. */
  wrote: Set<E>;
  /** Since when it waits for others. */
  since?: number;
  /** What its last click brought up, and when another agent clicked outside it. */
  box?: Box<E> & { outside?: number };
}
export const newActor = <E>(): Actor<E> => ({ choices: new Map(), saw: new Map(), until: 0, wrote: new Set() });

type Effect<E> = {
  by: Actor<E>;
  piece: Piece<E>;
  before: Shown<E>;
  at: number;
  /** The page's count of changes, and when it last went up. */
  count: number;
  moved?: number;
};
export interface Page<E> {
  isOn(el: E): boolean;
  /** Still there for a person to see. */
  shows(el: E): boolean;
  contains(outer: E, inner: E): boolean;
  parent(el: E): E | null;
  /** The same control after the page drew it again. */
  now(el: E): E | undefined;
  /** Of controls alike: this one can be that old one, by where each stands. */
  again?(el: E, old: E): boolean;
}

/** The page answered a click once it changed and then stayed still for this long. */
const STILL_MS = 30;
/** One that changes nothing has this long to begin, and one that never stays still this long in all. */
const SILENT_MS = 90;
const SETTLED_MS = 400;
/** How long one in the middle of its steps is waited for, longer when it only just got its place, and never more than this. */
const PATIENCE_MS = 600;
const TURN_MS = 1_000;
const PATIENCE_MOST_MS = 3_000;
/** More that come on at once are data, not where somebody is. */
const PLACES = 4;

/** The words the controls of one series share. */
export function familyOf(kind: string, label: string): string {
  const words = label.replace(/\d+/g, "#").split(" ");
  return `${kind} ${words.length > 1 ? `${words.slice(0, Math.min(2, words.length - 1)).join(" ")} …` : label}`;
}

export class Stage<E extends object> {
  private groups = new Map<string, Group<E>>();
  /** Series and shapes whose clicks change nothing but the control itself. */
  private plain = new Set<string>();
  private effect?: Effect<E>;
  /** Whose box is a menu: a click anywhere outside it closes it. */
  private menus = new Set<string>();
  readonly actors = new Set<Actor<E>>();

  constructor(private page: Page<E>) {}

  private group({ family, place = false }: Pick<Piece<E>, "family" | "place">): Group<E> {
    const known = this.groups.get(family);
    if (known) {
      known.place ||= place;
      return known;
    }
    const group = { families: new Set([family]), areas: new Set<E>(), place, one: false };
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
    a.place ||= b.place;
    for (const { choices } of this.actors) {
      const choice = choices.get(b);
      choices.delete(b);
      if (choice && !choices.has(a)) choices.set(a, choice);
    }
  }

  /** Clicks on it change only itself, as a step of a drum machine: they wait for nobody and nobody waits for them. */
  isPlain({ family, shape }: Pick<Piece<E>, "family" | "shape">) {
    return this.plain.has(family) || (!!shape && this.plain.has(shape));
  }
  /** It is one of those of which only one is on. */
  isOne(piece: Piece<E>) {
    return !this.isPlain(piece) && this.groups.get(piece.family)?.one === true;
  }

  /** Its agent has something new to do: it begins with the page as that is now. */
  begins(actor: Actor<E>) {
    actor.choices.clear();
    actor.box = undefined;
  }
  /** It is at its steps. `ms`: how long the next one may take to come. None: they are over. */
  goesOn(actor: Actor<E>, now: number, ms: number, looks = false) {
    actor.until = now + ms;
    actor.looks = looks;
    actor.since = undefined;
    if (!ms) actor.wrote.clear();
  }

  /** A click that may turn something, about to happen. `count`: how often the page changed so far. */
  clicks(by: Actor<E>, piece: Piece<E>, before: Shown<E>, now: number, count: number) {
    this.effect = { by, piece, before, at: now, count };
  }
  /** Its click brought that up. `menu`: the page calls it one. Of any other box it is learned (`clicked`). */
  opens(actor: Actor<E>, box: Box<E>, menu: boolean) {
    if (menu) this.menus.add(box.by);
    actor.box = { ...box };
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
      if (closed) this.menus.add(box.by);
      else this.menus.delete(box.by);
      box.outside = undefined;
    }
  }
  /** The last click that may have turned something is still to be looked at (`settled`). */
  get pending() {
    return !!this.effect;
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
    return effect.moved === undefined ? now - effect.at < SILENT_MS : now - effect.moved < STILL_MS;
  }

  /** What that click did: what it turned on and off, and the controls it showed or changed, which are returned. */
  settled(after: Shown<E>): { by: Actor<E>; piece: Piece<E>; before: Shown<E>; shown: E[] } | undefined {
    const { effect } = this;
    this.effect = undefined;
    if (!effect) return;
    const { by, piece, before } = effect;
    const { el } = piece;
    const again: Again<E> = (now, old) => this.page.again?.(now, old) ?? true;
    const [gained, gone] = turned(before, after, again);
    const lost = gone.filter((e) => e !== el);
    const shown = differing(before, after, again).filter((e) => e !== el && !gained.includes(e) && !lost.includes(e));
    const itself = before.on.has(el) !== after.on.has(el) || said(before, el) !== said(after, el);
    const did = { by, piece, before, shown: [...shown, ...gained.filter((e) => e !== el)] };
    // One that is on with it, as a note in the row of its whole track, is its own doing too.
    const alone = !lost.length && did.shown.every((e) => gained.includes(e) && before.controls.has(e));
    if (itself && alone && this.independent(piece, before, after)) {
      this.plain.add(piece.family);
      if (piece.shape) this.plain.add(piece.shape);
      return did;
    }
    // Where it is now: what it clicked, and what came on with it, as an item it added that comes selected.
    const came = gained.filter(
      (e) => e !== el && (after.controls.get(e)?.place || !before.controls.has(e)) && onlyOne(after, e),
    );
    const on = [...(after.on.has(el) ? [el] : []), ...(came.length < PLACES ? came : [])];
    const pieceOf = (e: E): Piece<E> => (e === el ? piece : { el: e, ...(after.controls.get(e) ?? piece) });
    const chosen = (on.length ? on : [el]).map(pieceOf);
    for (const e of lost) {
      const control = onlyOne(before, e) ? before.controls.get(e) : undefined;
      const [kind = ""] = control?.family.split(" ") ?? [];
      const instead =
        chosen.find((c) => c.family === control?.family) ?? chosen.find((c) => c.family.startsWith(`${kind} `));
      if (control && instead && after.on.has(instead.el)) this.join(this.group(instead), this.group(control));
    }
    const main = this.group(chosen[0] ?? piece);
    for (const e of did.shown) {
      const area = this.area(e, el);
      if (area) main.areas.add(area);
    }
    main.place ||= did.shown.length > 0;
    for (const actor of this.actors) {
      if (actor === by) continue;
      for (const e of lost) {
        const family = actor.saw.get(e);
        const group = family && this.groups.get(family);
        // Whoever saw on what went off goes on as if it still were.
        if (family && group && !actor.choices.has(group))
          actor.choices.set(group, { piece: { el: e, family }, marked: true, taken: true, seen: true });
      }
      for (const choice of actor.choices.values()) if (lost.includes(choice.piece.el)) choice.taken = true;
      const unsaid = actor.choices.get(main);
      if (unsaid && !unsaid.marked && unsaid.piece.el !== el) unsaid.taken = true;
    }
    if (main.holder?.actor !== by) main.holder = { actor: by, from: effect.at };
    for (const [group, choice] of by.choices) if (lost.includes(choice.piece.el)) by.choices.delete(group);
    for (const c of chosen) this.at(by, c, after.on.has(c.el));
    // It turned that off itself.
    if (before.on.has(el) && !after.on.has(el)) by.choices.delete(this.group(piece));
    return did;
  }
  /** Another of its series was on and stays on, or it is nothing that is on or off: it takes no other's place. */
  private independent(piece: Piece<E>, before: Shown<E>, after: Shown<E>) {
    const { el } = piece;
    if (!before.on.has(el) && !after.on.has(el)) return true;
    return [...before.on].some((e) => e !== el && after.on.has(e) && alike(piece, before.controls.get(e)));
  }
  private at(actor: Actor<E>, piece: Piece<E>, marked: boolean) {
    const group = this.group(piece);
    actor.choices.delete(group);
    actor.choices.set(group, { piece, marked, taken: false, seen: false });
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

  /** Whether what a control is about changes with the one of the group that is on. */
  private leans(group: Group<E>, { el, family }: Piece<E>) {
    if (group.families.has(family)) return false;
    const areas = [...group.areas].filter((area) => this.page.now(area) === area);
    return !areas.length || areas.some((area) => this.page.contains(area, el));
  }

  /**
   * What to turn on again before this agent's step on a control: the first of its choices that another agent turned
   * off and the control leans on. Without the control: any of them, since it may be what holds it. `tried`: those
   * that were turned on for this step already.
   */
  lost(actor: Actor<E>, piece: Piece<E> | undefined, tried: { has(el: E): boolean }): Piece<E> | undefined {
    for (const [group, { piece: choice, marked, taken, seen }] of actor.choices) {
      if (!marked || !taken || (seen && !group.place) || (piece && !this.leans(group, piece))) continue;
      if (this.isPlain(choice)) continue;
      const el = this.page.now(choice.el);
      if (!el) continue;
      choice.el = el;
      if (!this.page.isOn(el) && !tried.has(el)) return choice;
    }
  }

  /**
   * This agent's choice that the page never marked as on, once another agent chose another of its kind: a step on what
   * they show would land on the other's. Nobody but the agent can tell whether clicking it again selects it.
   */
  displaced(actor: Actor<E>, piece: Piece<E>): Piece<E> | undefined {
    for (const [group, { piece: choice, marked, taken }] of actor.choices) {
      if (marked || !taken || !group.areas.size || this.isPlain(choice) || !this.leans(group, piece)) continue;
      // One that left the page can't be selected again.
      const el = this.page.now(choice.el);
      if (!el) continue;
      choice.el = el;
      return choice;
    }
  }

  /** Whether clicking this takes from an agent the place it is at. Its place by now, whoever has it. */
  private takes({ el, family }: Piece<E>, { choices, saw, looks }: Actor<E>) {
    for (const [group, { piece, marked, taken, seen }] of choices)
      if (group.families.has(family) && !(looks && seen))
        return piece.el !== el && (marked ? this.page.isOn(piece.el) : !taken);
    // Another of a series of which it saw one on: it may lean on that, unless it only looks from here.
    return !looks && [...saw].some(([seen, series]) => seen !== el && series === family && this.page.isOn(seen));
  }

  /** This agent was shown the page. What it saw on is where it is, until it chooses. */
  shows(actor: Actor<E>, { on, controls }: Shown<E>) {
    actor.saw.clear();
    for (const el of on) {
      const control = controls.get(el);
      if (control) actor.saw.set(el, control.family);
    }
    for (const [group, { seen }] of actor.choices) if (seen) actor.choices.delete(group);
  }

  /**
   * Whether this agent's step waits for others in the middle of theirs, whose place it would take, whose menu it would
   * close or whose field it would write over. Nobody is waited for longer than a moment.
   */
  waits(actor: Actor<E>, piece: Piece<E>, action: "click" | "write", now: number): boolean {
    this.learnsMenus(now);
    const holder = [...this.actors].find((other) => {
      if (other === actor || other.until <= now) return false;
      const { box } = other;
      if (box && this.menus.has(box.by) && this.page.shows(box.el) && !this.page.contains(box.el, piece.el))
        return true;
      if (action === "click") return !this.isPlain(piece) && this.takes(piece, other);
      // One that lost its place writes there again only once it has it back.
      return other.wrote.has(piece.el) && ![...other.choices.values()].some((c) => c.taken && !c.seen);
    });
    if (!holder) return false;
    actor.since ??= now;
    const waited = now - actor.since;
    const turn = action === "click" ? this.groups.get(piece.family)?.holder : undefined;
    const fresh = turn?.actor === holder && now - turn.from < TURN_MS;
    return waited < (fresh ? PATIENCE_MOST_MS : PATIENCE_MS);
  }
}

const said = <E>({ controls }: Shown<E>, el: E) => {
  const control = controls.get(el);
  return control && `${control.name}${control.holds}`;
};
const alike = (a: Pick<Control, "family" | "shape">, b?: Control) =>
  a.family === b?.family || (!!a.shape && a.shape === b?.shape);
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
