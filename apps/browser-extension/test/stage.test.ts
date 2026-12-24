import { expect, test } from "bun:test";
import { type Actor, type Control, familyOf, newActor, type Piece, type Shown, Stage } from "../src/stage";

/** A page of named controls in boxes. Clicking one runs its `click`, as the page's own code would. */
type El = Pick<Piece<object>, "place" | "part" | "menu" | "acts"> & {
  name: string;
  box?: El;
  on?: boolean;
  holds?: string;
  gone?: boolean;
  click?: () => void;
};
function page(...els: El[]) {
  const all = els;
  const inside = (outer: El, inner: El | undefined): boolean =>
    !!inner && (outer === inner || inside(outer, inner.box));
  const stage = new Stage<El>({
    isOn: (el) => !!el.on,
    shows: (el) => !el.gone,
    contains: inside,
    parent: (el) => el.box ?? null,
    now: (el) => (el.gone ? all.find((e) => !e.gone && e.name === el.name) : el),
    name: (el) => el.name,
    again: (el, old) => el.box === old.box,
  });
  const control = ({ name, holds = "", on, ...own }: El): Control => {
    const [kind = "", ...label] = name.split(" ");
    const shape = /(\S+) \d+$/.exec(name)?.[1];
    const { place, part, menu, acts } = own;
    return {
      family: familyOf(kind, label.join(" ")),
      name,
      place,
      part,
      menu,
      acts,
      holds: holds + (on ? " on" : ""),
      shape,
    };
  };
  const shown = (): Shown<El> => {
    const there = all.filter((el) => !el.gone);
    return { on: new Set(there.filter((el) => el.on)), controls: new Map(there.map((el) => [el, control(el)])) };
  };
  const piece = (el: El): Piece<El> => ({ el, ...control(el) });
  let now = 0;
  const agent = () => {
    const actor = newActor<El>();
    stage.actors.add(actor);
    stage.shows(actor, shown());
    return actor;
  };
  const click = (actor: Actor<El>, el: El, rest = 400) => {
    if (!stage.isPlain(piece(el))) stage.clicks(actor, piece(el), shown(), now, 0);
    el.click?.();
    const did = stage.settled(shown());
    stage.goesOn(actor, now, rest);
    return did;
  };
  return {
    stage,
    piece,
    agent,
    click,
    /** A step of its own on this one, which turns nothing. */
    uses: (actor: Actor<El>, el: El) => stage.goesOn(actor, now, 400, false, piece(el)),
    lost: (actor: Actor<El>, el: El) => stage.lost(actor, piece(el))?.el.name,
    waits: (actor: Actor<El>, el: El, action: "click" | "write" = "click") =>
      stage.waits(actor, piece(el), action, now),
    pass: (ms: number) => {
      now += ms;
    },
  };
}
/** Of these one is on at a time. */
const tabs = (all: El[], then?: (on: El) => void) => {
  for (const el of all)
    el.click = () => {
      for (const other of all) other.on = other === el;
      then?.(el);
    };
  return all;
};

function editor() {
  const [left, right, top]: El[] = [{ name: "left" }, { name: "right" }, { name: "top" }];
  const title: El = { name: "text Título", box: right, holds: "" };
  const project: El = { name: "text Projeto", box: top, holds: "Maré" };
  const texts: Record<string, string> = {};
  const clips = tabs(
    ["beach.mp4", "waves.mp4"].map((n) => ({ name: `button Select clip ${n}`, box: left, on: false })),
    (on) => {
      title.holds = texts[on.name] ?? on.name;
    },
  ) as [El, El];
  return { ...page(...clips, title, project), beach: clips[0], waves: clips[1], title, project };
}

test("words an agent read are looked for in the tab they were in, once a colleague has turned it", () => {
  const [transcript, effects, captions] = tabs(
    ["Transcript", "Effects", "Captions"].map((name, i) => ({ name: `tab ${name}`, place: true, on: !i })),
  ) as [El, El, El];
  const { stage, agent, click } = page(transcript, effects, captions);
  const [otto, bia] = [agent(), agent()];
  const showed = () => stage.showed(otto, ({ place }) => !!place).map(({ name }) => name);
  expect(showed()).toEqual([]);
  click(bia, effects);
  expect(showed()).toEqual([transcript.name]);
  // The one it went to itself comes first.
  click(otto, captions);
  click(bia, effects);
  expect(showed()).toEqual([captions.name, transcript.name]);
});

test("what another agent selected is turned back for a step that leans on it, and only for one that does", () => {
  const { agent, click, lost, pass, beach, waves, title, project } = editor();
  const [bia, theo] = [agent(), agent()];
  click(bia, beach);
  expect(lost(bia, title)).toBeUndefined();
  pass(1_000);
  click(theo, waves);
  expect(lost(bia, title)).toBe(beach.name);
  expect(lost(bia, project)).toBeUndefined();
  click(bia, beach);
  expect([lost(bia, title), lost(theo, title)]).toEqual([undefined, waves.name]);
  // Her next choice is her own: the first one doesn't come back.
  click(bia, waves);
  pass(1_000);
  click(theo, beach);
  expect(lost(bia, title)).toBe(waves.name);
});

test("a click that takes a place waits while its owner is at its steps, and not for ever", () => {
  const { agent, click, waits, pass, stage, beach, waves } = editor();
  const [bia, theo] = [agent(), agent()];
  click(bia, beach);
  click(theo, waves);
  click(bia, beach, 5_000);
  expect(waits(theo, waves)).toBe(true);
  expect(waits(theo, beach)).toBe(false);
  pass(1_100);
  expect(waits(theo, waves)).toBe(false);
  stage.goesOn(theo, 1_100, 400);
  stage.goesOn(bia, 1_100, 0);
  pass(500);
  expect(waits(bia, beach)).toBe(false);
});

test("two at work for long in one place have it by turns, not a step each", () => {
  const { agent, click, waits, pass, stage, beach, waves } = editor();
  const [bia, theo] = [agent(), agent()];
  const works = [
    [bia, beach],
    [theo, waves],
  ] as const;
  // Learned: one takes the place of the other.
  for (const [actor, clip] of works) click(actor, clip);
  const turns = [0];
  let on: Actor<El> = theo;
  for (let at = 0; at < 60; at++, pass(100)) {
    const next = works.find(([actor, clip]) => actor !== on && !waits(actor, clip));
    if (next) {
      click(...next);
      on = next[0];
      turns.push(0);
    } else stage.goesOn(on, at * 100, 400);
    turns[turns.length - 1] = (turns.at(-1) ?? 0) + 1;
  }
  // Each has it for about a second: ten steps, not one.
  expect(turns.length).toBeGreaterThan(4);
  for (const steps of turns.slice(1, -1)) expect([6, 7, 8, 9, 10, 11]).toContain(steps);
});

test("one that goes on using what it selected keeps it until it is done, and what it does elsewhere keeps nothing", () => {
  // How long another one waits for the place, with this one at its steps on that.
  const waited = (on: "title" | "project") => {
    const { agent, click, uses, waits, pass, beach, waves, ...more } = editor();
    const [bia, theo] = [agent(), agent()];
    click(theo, waves);
    click(bia, beach);
    let ms = 0;
    for (; waits(theo, waves); ms += 100) {
      uses(bia, more[on]);
      pass(100);
    }
    return ms;
  };
  expect([waited("project"), waited("title")]).toEqual([1_000, 3_000]);
});

test("a line of a list that the page never marks has the place of what was selected before", () => {
  const { beach, waves, title } = editor();
  const list: El = { name: "list" };
  const captions = [1, 2, 3].map((n): El => ({ name: `button Edit caption ${n}`, box: list }));
  for (const el of captions)
    el.click = () => {
      beach.on = waves.on = false;
      title.holds = el.name;
    };
  const [first] = captions as [El];
  const { agent, click, lost, waits, stage, piece } = page(beach, waves, title, ...captions);
  const [nina, bia] = [agent(), agent()];
  click(bia, beach);
  click(nina, first);
  expect([lost(bia, title), waits(bia, beach)]).toEqual([beach.name, true]);
  click(bia, beach);
  expect([stage.displaced(nina, piece(title))?.el, waits(nina, first)]).toEqual([first, true]);
});

test("where the page says nothing of what is selected, a step on another's selection is stopped", () => {
  const field: El = { name: "text Nome", box: { name: "top" }, holds: "" };
  const clips = ["Cena 1", "Cena 2"].map((n): El => ({ name: `button ${n}`, box: { name: "left" } }));
  for (const clip of clips)
    clip.click = () => {
      field.holds = clip.name;
    };
  const { agent, click, stage, piece } = page(...clips, field);
  const [bia, theo] = [agent(), agent()];
  const [one, two] = clips as [El, El];
  click(bia, one);
  expect(stage.displaced(bia, piece(field))).toBeUndefined();
  click(theo, two);
  expect(stage.displaced(bia, piece(field))?.el).toBe(one);
  expect(stage.displaced(theo, piece(field))).toBeUndefined();
  click(bia, one);
  expect(stage.displaced(bia, piece(field))).toBeUndefined();
  // What it had selected left the page: nobody can select it again.
  click(theo, two);
  one.gone = true;
  expect(stage.displaced(bia, piece(field))).toBeUndefined();
});

test("drawn again after another of its name, a control is still the one it was, and the other what the click showed", () => {
  const [bass, melody]: El[] = [{ name: "bass" }, { name: "melody" }];
  const was: El = { name: "select Escala", box: melody };
  const [low, high]: El[] = [
    { ...was, box: bass, gone: true },
    { ...was, gone: true },
  ];
  const notes: El = { name: "button Notas", box: { name: "top" } };
  notes.click = () => {
    [was.gone, (low as El).gone, (high as El).gone] = [true, false, false];
  };
  const { agent, click } = page(notes, was, low as El, high as El);
  expect(click(agent(), notes)?.shown).toEqual([low as El]);
});

test("steps of a grid wait for nobody once two of them were seen on together", () => {
  const steps = ["Kick", "Snare"].flatMap((row) =>
    [1, 2, 3].map((n): El => ({ name: `button ${row}, step ${n}`, on: false })),
  );
  for (const el of steps)
    el.click = () => {
      el.on = !el.on;
    };
  const { agent, click, lost, waits, stage, piece } = page(...steps);
  const [otto, nina] = [agent(), agent()];
  click(otto, steps[0] as El);
  expect(waits(nina, steps[1] as El)).toBe(true);
  click(nina, steps[4] as El);
  expect(waits(nina, steps[1] as El)).toBe(false);
  expect(stage.isPlain(piece(steps[5] as El))).toBe(true);
  // One of them turned off again is nobody's place to go back to.
  click(nina, steps[0] as El);
  expect(lost(otto, steps[2] as El)).toBeUndefined();
});

test("a note that also lights its own row's is a step of the grid all the same", () => {
  const note = (n: number): El => ({ name: `checkbox C4, step ${n}`, on: false });
  const row = (n: number): El => ({ name: `checkbox Melody, step ${n}`, on: false });
  const [first, second, row1, row2] = [note(1), note(2), row(1), row(2)];
  for (const [el, all] of [
    [first, row1],
    [second, row2],
  ] as const)
    el.click = () => {
      el.on = all.on = !el.on;
    };
  const { agent, click, stage, piece } = page(first, second, row1, row2);
  const [nina, bia] = [agent(), agent()];
  click(nina, first);
  click(bia, second);
  expect(stage.isPlain(piece(note(3)))).toBe(true);
});

test("whoever only saw a tab on goes on in it, and a setting another agent chose stays", () => {
  const grid: El = { name: "grid" };
  const kick: El = { name: "button Kick, step 1", box: grid, on: false };
  const patterns = tabs([
    { name: "button Pattern A", on: true, place: true },
    { name: "button Pattern B", on: false, place: true },
  ]);
  const kits = tabs([
    { name: "button Acoustic", on: true },
    { name: "button 808", on: false },
  ]);
  const { agent, click, lost } = page(...patterns, ...kits, kick);
  const [otto, theo] = [agent(), agent()];
  click(theo, kits[1] as El);
  expect(lost(otto, kick)).toBeUndefined();
  click(theo, patterns[1] as El);
  expect(lost(otto, kick)).toBe("button Pattern A");
  expect(lost(theo, kick)).toBeUndefined();
});

test("a pattern that a button of the page brings on is a place, and the notes that go with it are none", () => {
  const grid: El = { name: "grid" };
  // Each says that it is pressed and ends in a number, as a page of a list would.
  const steps = [1, 2, 3, 4, 5, 6].map(
    (n): El => ({ name: `button Snare, step ${n}`, box: grid, on: n < 3, place: true }),
  );
  const [, , third, fourth] = steps as [El, El, El, El];
  const [a, b] = tabs(
    [
      { name: "button Pattern A", on: true, place: true },
      { name: "button Pattern B", on: false, place: true, gone: true },
    ],
    // The other pattern has a fill, and this one its two steps.
    (on) => {
      for (const [i, el] of steps.entries()) el.on = i < 2 || on === b;
    },
  ) as [El, El];
  const fill: El = { name: "button Fill" };
  fill.click = () => {
    b.gone = false;
    b.click?.();
  };
  const { agent, click, lost, stage, piece } = page(a, b, fill, ...steps);
  const [otto, nina] = [agent(), agent()];
  click(otto, fill);
  // Nina saw the first one on: her next step is in there, and Otto's in his.
  expect([lost(nina, third), lost(otto, third)]).toEqual(["button Pattern A", undefined]);
  click(nina, a);
  expect([lost(nina, third), lost(otto, third)]).toEqual([undefined, "button Pattern B"]);
  // Something new to do begins with the page as it is.
  stage.begins(otto);
  expect(lost(otto, third)).toBeUndefined();
  // Four went off with it, which says nothing of what a click on one does.
  expect(stage.isOne(piece(fourth))).toBe(false);
  expect(stage.isOne(piece(b))).toBe(true);
});

test("an item that comes selected is where its maker is, and a field just written is left alone", () => {
  const { agent, click, lost, waits, stage, title, beach, ...more } = editor();
  const [lia, bia] = [agent(), agent()];
  click(bia, beach);
  const add: El = { name: "button Add text" };
  const text: El = { name: "button Select clip Text", box: beach.box, gone: true };
  const playhead: El = { name: "text Playhead", box: more.project.box, holds: "0" };
  const all = page(beach, title, add, text, playhead);
  const [nina, otto] = [all.agent(), all.agent()];
  all.click(otto, beach);
  add.click = () => {
    text.gone = false;
    text.on = true;
    beach.on = false;
    title.holds = "Text";
  };
  all.click(nina, add);
  expect(all.lost(otto, title)).toBe(beach.name);
  beach.click = () => {
    beach.on = true;
    text.on = false;
  };
  all.pass(1_000);
  all.click(otto, beach);
  expect(all.lost(nina, title)).toBe("button Select clip Text");
  otto.wrote.set(playhead, 0);
  expect(all.waits(nina, playhead, "write")).toBe(true);
  all.stage.goesOn(otto, 1_000, 0);
  expect(all.waits(nina, playhead, "write")).toBe(false);
  expect([lost(lia, title), waits(lia, title), stage.pending]).toEqual([undefined, false, false]);
});

test("a part an agent only saw open is kept for it while it works, not once all it has left is to look", () => {
  const tune: El = { name: "button Notes melody", on: true };
  const bass: El = { name: "button Notes bass" };
  const { agent, stage, waits } = page(tune, bass);
  const [nina, theo] = [agent(), agent()];
  stage.goesOn(nina, 0, 900);
  expect(waits(theo, bass)).toBe(true);
  stage.goesOn(nina, 0, 900, true);
  expect(waits(theo, bass)).toBe(false);
});

test("a menu is open for whoever opened it until its steps are over", () => {
  const menu: El = { name: "menu" };
  const copy: El = { name: "menuitem Copy", box: menu };
  const save: El = { name: "button Save" };
  const more: El = { name: "button More" };
  const { agent, stage, waits, pass } = page(copy, save, more);
  const [bia, theo] = [agent(), agent()];
  stage.opens(bia, { el: menu, one: copy, from: more, by: more.name }, true);
  stage.goesOn(bia, 0, 400);
  expect([waits(theo, save), waits(theo, copy)]).toEqual([true, false]);
  pass(500);
  expect(waits(theo, save)).toBe(false);
});

test("a menu is no place of whoever saw it open, and what was chosen in one is nobody's selection", () => {
  const [bar, layer, panel]: El[] = [{ name: "bar" }, { name: "layer" }, { name: "panel" }];
  const menu: El = { name: "button Clip", box: bar, menu: true };
  const field: El = { name: "text Length", box: panel, holds: "5" };
  const show = (on: boolean) => {
    menu.on = on;
    for (const item of items) item.gone = !on;
  };
  const items: El[] = ["Split", "Trim end"].map((n) => ({ name: `menuitem ${n}`, box: layer, acts: true, gone: true }));
  const [split, trim] = items as [El, El];
  for (const item of items)
    item.click = () => {
      show(false);
      field.holds = String(item.name.length);
    };
  menu.click = () => show(!menu.on);
  const { agent, stage, click, lost, piece, pass } = page(menu, ...items, field);
  const lia = agent();
  click(lia, menu);
  const otto = agent();
  click(lia, trim);
  // It saw it open, and another one's choice closed it.
  expect(lost(otto, field)).toBeUndefined();
  pass(1_000);
  click(otto, menu);
  click(otto, split);
  // Its own choice there is done with, whatever another one chooses.
  expect([lost(lia, field), stage.displaced(lia, piece(field))]).toEqual([undefined, undefined]);
  // Closed by somebody else before its choice, it is opened again for what is in there and for nothing else.
  click(lia, menu);
  const shut: El = { name: "button Help", box: bar, click: () => show(false) };
  click(otto, shut);
  expect([lost(lia, field), stage.held(lia)]).toEqual([undefined, undefined]);
  expect(stage.held(lia, piece(menu))?.el.name).toBe("button Clip");
});

test("what a button added is what its agent goes back to, and the button that added it is left alone", () => {
  const [left, line, panel]: El[] = [{ name: "left" }, { name: "line" }, { name: "panel" }];
  const text: El = { name: "text Words", box: panel, gone: true };
  const [clip, title]: El[] = ["beach.mp4", "New title"].map((n) => ({ name: `button Select ${n}`, box: line }));
  const [preset, intro]: El[] = [
    { name: "button Big title", box: left },
    { name: "tab Intro", box: left, gone: true },
  ];
  const add: El = { name: "button Titles", box: line };
  if (!clip || !title || !preset || !intro) throw new Error("no page");
  const select = (one: El) => {
    for (const el of [clip, title]) el.on = el === one;
    // The page marks the preset too, for as long as a title of its kind is selected.
    preset.on = one === title;
    text.gone = one !== title;
  };
  Object.assign(title, { gone: true, click: () => select(title) });
  clip.click = () => select(clip);
  preset.click = () => {
    title.gone = false;
    select(title);
  };
  const show = (on: boolean) => {
    add.on = on;
    intro.on = on;
    intro.gone = !on;
  };
  add.click = () => show(true);
  const help: El = { name: "button Help", box: line, click: () => show(false) };
  const { agent, stage, click, lost, piece } = page(clip, title, preset, intro, text, add, help);
  const [nina, otto] = [agent(), agent()];
  click(nina, preset);
  click(otto, clip);
  expect([lost(nina, help), stage.held(nina, piece(preset))]).toEqual([title.name, undefined]);
  expect(stage.own(nina)?.name).toBe(title.name);
  // What a panel begins with goes and comes with it: that one is opened again.
  click(nina, add);
  click(otto, help);
  expect(stage.held(nina)?.el.name).toBe(add.name);
});

test("of all that comes on with what a button added, its agent goes back to the thing and to none of its settings", () => {
  const root: El = { name: "root" };
  const [line, panel, preview]: El[] = [
    { name: "line", box: root },
    { name: "panel", box: root },
    { name: "preview", box: root },
  ];
  const setting = (name: string, box?: El): El => ({ name, box, gone: true });
  const [center, left] = [setting("button Align center", panel), setting("button Align left", panel)];
  const settings = [center, left, setting("button Lock ratio", preview), setting("tab Text", panel)];
  const words = setting("text Words", panel);
  const items: El[] = ["clip beach.mp4", "title Hello", "title Bye"].map((n) => ({
    name: `button Select ${n}`,
    box: line,
    gone: n.startsWith("title"),
  }));
  const [clip, hello, bye] = items as [El, El, El];
  const select = (one: El) => {
    for (const el of items) el.on = el === one;
    for (const el of [...settings, words]) el.gone = one === clip;
    for (const el of settings) el.on = one !== clip && el !== (one === bye ? center : left);
  };
  for (const el of items) el.click = () => select(el);
  const adds = (item: El, name: string): El => ({
    name,
    box: root,
    click: () => {
      item.gone = false;
      select(item);
    },
  });
  const [add, other] = [adds(hello, "button Big title"), adds(bye, "button Small title")];
  for (const next of [clip, other]) {
    for (const item of [hello, bye]) item.gone = true;
    select(clip);
    const { agent, stage, click, lost } = page(...items, ...settings, words, add, other);
    const [nina, lia] = [agent(), agent()];
    click(nina, add);
    // The panel is gone, or it is there with somebody else's title, which is aligned in another way.
    click(lia, next);
    expect([lost(nina, words), stage.held(nina)?.el.name]).toEqual([hello.name, hello.name]);
    hello.gone = true;
    expect(stage.held(nina)).toBeUndefined();
  }
});

test("a place taken again right after it was had back is had again, with a turn of its own", () => {
  const { agent, stage, click, waits, pass, beach, waves } = editor();
  const [bia, theo] = [agent(), agent()];
  const both = [
    [bia, beach],
    [theo, waves],
  ] as const;
  pass(100);
  for (const [actor, clip] of both) click(actor, clip);
  pass(2_000);
  click(bia, beach);
  expect(stage.lostSince(bia, beach, 2_100)).toBe(false);
  pass(300);
  click(theo, waves);
  expect(stage.lostSince(bia, beach, 2_100)).toBe(true);
  // It had the place long ago too, which is no reason to wait less for it now.
  click(bia, beach, 5_000);
  expect(waits(theo, waves)).toBe(true);
  pass(900);
  expect(waits(theo, waves)).toBe(true);
  pass(200);
  expect(waits(theo, waves)).toBe(false);
});

test("of several that open the same, each agent goes back to the one it clicked", () => {
  const [line, panel]: El[] = [{ name: "line" }, { name: "panel" }];
  const words: El = { name: "text Words", box: panel, gone: true };
  const titles = tabs(
    [1, 2].map((): El => ({ name: "button Select title", box: line, on: false })),
    () => {
      words.gone = false;
    },
  ) as [El, El];
  const cuts = [1, 2].map((n): El => ({ name: `button Cut ${n}`, box: line, menu: true })) as [El, El];
  const { agent, stage, click, piece } = page(...titles, ...cuts, words);
  const [nina, lia] = [agent(), agent()];
  click(nina, titles[0]);
  click(lia, titles[1]);
  expect(stage.held(nina, piece(titles[1]))?.el).toBe(titles[0]);
  expect(stage.held(lia, piece(titles[0]))).toBeUndefined();
  // The page never says that a cut is on. A click on it only shows its menu.
  for (const cut of cuts) click(nina, cut);
  expect(stage.held(nina, piece(cuts[0]))?.el).toBe(cuts[1]);
  expect(stage.held(lia, piece(cuts[0]))).toBeUndefined();
});

test("what leaves nothing selected, or covers the page, waits for whoever is at a place", () => {
  const { beach, waves, title } = editor();
  const [bar, layer]: El[] = [{ name: "bar" }, { name: "layer" }];
  const fade: El = { name: "menuitem Fade", box: layer, acts: true, gone: true };
  const [cut, close, other]: El[] = ["button Cut 1", "button Close", "button Cut 2"].map((name) => ({
    name,
    box: bar,
  }));
  if (!cut || !close || !other) throw new Error("no page");
  const clear = () => {
    beach.on = false;
    fade.gone = true;
  };
  [fade.click, close.click] = [clear, clear];
  cut.click = () => {
    fade.gone = false;
  };
  const all = page(beach, waves, title, fade, cut, close, other);
  const [dev, otto] = [all.agent(), all.agent()];
  all.click(dev, beach);
  expect([all.waits(otto, close), all.waits(otto, cut)]).toEqual([false, false]);
  all.click(otto, close);
  all.pass(1_000);
  all.click(dev, beach, 5_000);
  all.click(otto, cut);
  all.stage.opens(otto, { el: layer as El, one: fade, from: cut, by: cut.name, covers: all.piece(cut).family }, true);
  // Nobody goes on until its menu closes, so it waits for nobody in there.
  expect([all.waits(otto, close), all.waits(otto, fade)]).toEqual([true, false]);
  fade.gone = (layer as El).gone = true;
  expect(all.waits(otto, other)).toBe(true);
});

test("the tab a panel begins with is had back with the thing it is about, and never by another tab", () => {
  const [line, panel]: El[] = [{ name: "line" }, { name: "panel" }];
  const [clip, title]: El[] = ["clip beach.mp4", "title Hello"].map((n) => ({ name: `button Select ${n}`, box: line }));
  if (!clip || !title) throw new Error("no page");
  // The page has one element for the first tab, whatever is selected.
  const [first, second]: El[] = [
    { name: "tab Video", box: panel, place: true, part: true, gone: true },
    { name: "tab Text", box: panel, place: true, part: true, gone: true },
  ];
  const field: El = { name: "text Saturation", box: panel, gone: true };
  const select = (one: El) => {
    [clip.on, title.on] = [one === clip, one === title];
    Object.assign(first as El, { gone: false, on: one === clip, name: one === clip ? "tab Video" : "tab Transform" });
    Object.assign(second as El, { gone: one === clip, on: one === title });
    field.gone = one !== clip;
  };
  clip.click = () => select(clip);
  title.click = () => select(title);
  const { agent, stage, click, lost } = page(clip, title, first as El, second as El, field);
  const [bia, nina] = [agent(), agent()];
  click(bia, clip);
  click(nina, title);
  // To select something else she needs none of it back.
  expect(lost(bia, clip)).toBeUndefined();
  expect(lost(bia, field)).toBe(clip.name);
  expect(stage.held(bia)?.el).toBe(clip);
});

test("a field a colleague wrote in is guarded only when something it changes with was chosen since", () => {
  const { agent, stage, click, pass, piece, beach, waves, title, project } = editor();
  const [bia, theo] = [agent(), agent()];
  const turned = (el: El) => stage.turned(bia, piece(el), 500);
  click(theo, beach);
  pass(1_000);
  expect([turned(title), turned(project)]).toEqual([false, false]);
  click(theo, waves);
  // Which clip is selected says whose title that is, and nothing of the project's name.
  expect([turned(title), turned(project)]).toEqual([true, false]);
  expect(stage.turned(theo, piece(title), 500)).toBe(false);
});

test("a box that a click outside closes is waited for from then on, and one that stays never is", () => {
  const box: El = { name: "box" };
  const tom: El = { name: "button Tom", box };
  const step: El = { name: "checkbox Step" };
  const from: El = { name: "button Add" };
  const { agent, stage, waits, pass } = page(box, tom, step, from);
  const [lia, otto] = [agent(), agent()];
  const opens = (by: string) => {
    box.gone = tom.gone = false;
    stage.opens(lia, { el: box, one: tom, from, by }, false);
    pass(200);
    stage.goesOn(lia, 0, 2_000);
  };
  opens("button Add track");
  expect(waits(otto, step)).toBe(false);
  stage.clicked(otto, step, 200);
  box.gone = tom.gone = true;
  expect(waits(otto, step)).toBe(false);
  opens("button Add track");
  expect([waits(otto, step), waits(otto, tom)]).toEqual([true, false]);
  opens("button Notes");
  stage.clicked(otto, step, 600);
  pass(200);
  expect(waits(otto, step)).toBe(false);
  // The one who opened it closed it: that says nothing of a click outside it.
  stage.clicked(otto, step, 800);
  stage.clicked(lia, tom, 810);
  box.gone = tom.gone = true;
  waits(otto, step);
  opens("button Notes");
  expect(waits(otto, step)).toBe(false);
  // Nor does a page that only drew it again.
  stage.clicked(otto, step, 1_000);
  box.gone = true;
  pass(200);
  waits(otto, step);
  opens("button Notes");
  expect(waits(otto, step)).toBe(false);
});

test("the page has answered a click once it changed and stayed still, and a silent one soon", () => {
  const { stage, agent, piece, beach } = editor();
  const bia = agent();
  const none = { on: new Set<El>(), controls: new Map() };
  stage.clicks(bia, piece(beach), none, 0, 7);
  expect([10, 89, 90].map((at) => stage.settling(at, 7))).toEqual([true, true, false]);
  stage.clicks(bia, piece(beach), none, 0, 7);
  expect([stage.settling(10, 8), stage.settling(35, 9), stage.settling(50, 9)]).toEqual([true, true, true]);
  expect(stage.settling(66, 9)).toBe(false);
  stage.clicks(bia, piece(beach), none, 0, 7);
  expect(Array.from({ length: 41 }, (_, i) => stage.settling(i * 10, i)).lastIndexOf(true)).toBe(39);
});
