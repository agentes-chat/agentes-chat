import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  applyCharmViewDone,
  buildRunContext,
  CHARM_VIEWS_KEPT,
  type CharmView,
  charmAppNote,
  charmViewDoneOf,
  charmViewFrame,
  charmViewTarget,
  findCharmView,
  insertMessage,
  listNote,
  normalizeCharmView,
  openPersonAgentDm,
  saveCharmView,
  setCharmReach,
  stepsNote,
  viewOf,
} from "../src";
import { confidentialLockAllows } from "../src/tools/confidential-lock";
import { toolKind } from "../src/tools/run-policy";
import type { ToolDefinition } from "../src/tools/types";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

/** The screen, or the test fails with the reason it was refused. */
function viewOk(input: Record<string, unknown>, before?: CharmView | null): CharmView {
  const out = normalizeCharmView(input, before);
  if ("error" in out) throw new Error(out.error);
  return out.view;
}

/** Why a screen was refused, or the test fails. */
function refused(input: Record<string, unknown>): string {
  const out = normalizeCharmView(input);
  if (!("error" in out)) throw new Error("accepted");
  return out.error;
}

const items = (n: number, text = (i: number) => `item ${i}`) =>
  Array.from({ length: n }, (_, i) => ({ text: text(i) }));

describe("what a screen may hold", () => {
  test("a list's items get ids from their text: sent again, an item keeps its id and what was checked", () => {
    const first = viewOk({
      kind: "list",
      title: "  Mercado ",
      items: [{ text: "café" }, { text: "leite", done: true }, { text: " café  " }],
    });
    if (first.kind !== "list") throw new Error("not a list");
    expect(first.title).toBe("Mercado");
    expect(first.check).toBe(true);
    const [cafe, leite, again] = first.items;
    expect(cafe).toMatchObject({ text: "café", done: false });
    expect(leite?.done).toBe(true);
    expect(again).toMatchObject({ id: `${cafe?.id}-2`, text: "café" });
    expect(new Set(first.items.map((i) => i.id)).size).toBe(3);

    const next = viewOk(
      { kind: "list", title: "Mercado", items: [{ text: "Café", done: true }, { text: "leite" }, { text: "pão" }] },
      first,
    );
    if (next.kind !== "list") throw new Error("not a list");
    // The id doesn't care for case; left out, done stays as the person left it; said, the agent's word counts.
    expect(next.items.map((i) => ({ id: i.id, done: i.done }))).toEqual([
      { id: cafe?.id ?? "", done: true },
      { id: leite?.id ?? "", done: true },
      { id: next.items[2]?.id ?? "", done: false },
    ]);
    expect(viewOk({ kind: "list", title: "Treino", items: items(2), check: false })).toMatchObject({ check: false });
  });

  test("a card, a step-by-step and timers, as the Charm draws them", () => {
    expect(
      viewOk({
        kind: "card",
        title: "Bom dia",
        lines: [{ icon: "calendar", text: "09:00 1:1 com Ana" }, { text: "2 pedidos esperando você" }],
        footer: "Toque para ver",
      }),
    ).toEqual({
      kind: "card",
      title: "Bom dia",
      lines: [{ icon: "calendar", text: "09:00 1:1 com Ana" }, { text: "2 pedidos esperando você" }],
      footer: "Toque para ver",
    });
    const steps = viewOk({
      kind: "steps",
      title: "Bolo",
      steps: [{ text: "Bata os ovos" }, { text: "Asse", timer_s: 2400 }],
      current: 1,
    });
    expect(steps).toMatchObject({ steps: [{ text: "Bata os ovos" }, { text: "Asse", timer_s: 2400 }], current: 1 });
    // Sent again without `current`: where the person was stays (finished stays finished).
    const finished = { ...steps, current: 2 } as CharmView;
    expect(viewOk({ kind: "steps", title: "Bolo", steps: [{ text: "a" }, { text: "b" }] }, finished)).toMatchObject({
      current: 2,
    });
    const timers = viewOk({
      kind: "timers",
      title: "Fogão",
      timers: [
        { label: "Arroz", seconds: 240 },
        { label: "Feijão", seconds: 1500 },
      ],
    });
    if (timers.kind !== "timers") throw new Error("not timers");
    expect(timers.timers.map((t) => [t.label, t.seconds])).toEqual([
      ["Arroz", 240],
      ["Feijão", 1500],
    ]);
    expect(timers.timers[0]?.id).not.toBe(timers.timers[1]?.id);
  });

  test("what does not fit the Charm is refused in words the agent can act on", () => {
    expect(refused({ kind: "chart", title: "x" })).toContain("kind is one of list, card, steps, timers");
    expect(refused({ kind: "list", title: " ", items: items(1) })).toBe("title needs its text.");
    expect(refused({ kind: "list", title: "x".repeat(41), items: items(1) })).toContain("up to 40");
    expect(refused({ kind: "list", title: "x", items: [] })).toContain("needs items");
    expect(refused({ kind: "list", title: "x", items: items(31) })).toContain("up to 30 items");
    expect(refused({ kind: "list", title: "x", items: [{ text: "y".repeat(61) }] })).toBe(
      "items[0] has 61 characters: up to 60 fit the Charm's screen.",
    );
    expect(refused({ kind: "card", title: "x", lines: items(7) })).toContain("up to 6 lines");
    expect(refused({ kind: "card", title: "x", lines: [{ icon: "pizza", text: "y" }] })).toContain(
      "lines[0].icon is one of calendar, clock",
    );
    expect(refused({ kind: "card", title: "x", lines: items(1), footer: "z".repeat(61) })).toContain("footer has 61");
    expect(refused({ kind: "steps", title: "x", steps: items(21) })).toContain("up to 20 steps");
    expect(refused({ kind: "steps", title: "x", steps: [{ text: "a", timer_s: 0 }] })).toContain("timer_s");
    expect(refused({ kind: "steps", title: "x", steps: items(2), current: 2 })).toContain("current is from 0 to 1");
    expect(refused({ kind: "timers", title: "x", timers: [] })).toBe("Timers need timers: [{label, seconds}].");
    expect(
      refused({
        kind: "timers",
        title: "x",
        timers: Array.from({ length: 5 }, (_, i) => ({ label: `t${i}`, seconds: 1 })),
      }),
    ).toContain("up to 4 timers");
    expect(refused({ kind: "timers", title: "x", timers: [{ label: "Arroz", seconds: 86_401 }] })).toContain(
      "seconds is whole seconds",
    );
    // Within the characters but past what the Charm keeps: accented text takes two bytes a letter.
    const long = items(20, () => "ã".repeat(150));
    expect(refused({ kind: "steps", title: "x", steps: long })).toContain("the Charm keeps up to 5000 per screen");
  });
});

describe("what comes back to the agent", () => {
  test("one note for a list: checked, unchecked, all of it; long ones cut to what a note holds", () => {
    expect(listNote("Mercado", ["café", "leite"], [], false)).toBe("Marquei no Charm, em «Mercado»: café ✓, leite ✓.");
    expect(listNote("Mercado", ["café"], ["ovos"], false)).toBe(
      "Marquei no Charm, em «Mercado»: café ✓. Desmarquei: ovos.",
    );
    expect(listNote("Mercado", [], ["ovos"], false)).toBe("Desmarquei no Charm, em «Mercado»: ovos.");
    expect(listNote("Mercado", ["pão"], [], true)).toBe("Marquei no Charm, em «Mercado»: pão ✓. Tudo marcado.");
    const many = Array.from({ length: 30 }, (_, i) => `${"item comprido demais ".repeat(2)}${i}`);
    const cut = listNote("Mercado", many, [], true);
    expect([...cut].length).toBeLessThanOrEqual(500);
    expect(cut).toMatch(/ e mais \d+\. Tudo marcado\.$/);
  });

  test("a step-by-step says where they stopped, or that they finished", () => {
    const steps = [{ text: "Bata os ovos" }, { text: "Asse por 40 minutos", timer_s: 2400 }];
    expect(stepsNote("Bolo", steps, 1)).toBe("Parei no passo 2 de 2 de «Bolo», no Charm: Asse por 40 minutos");
    expect(stepsNote("Bolo", steps, 2)).toBe("Terminei no Charm: «Bolo» (2 passos).");
  });

  test("a view.done holds changes and a step, nothing else", () => {
    expect(
      charmViewDoneOf({
        changes: [{ item: "a", done: true }, { item: 3, done: true }, { item: "b", done: "yes" }, "c"],
        step: 2,
      }),
    ).toEqual({ changes: [{ item: "a", done: true }], step: 2 });
    expect(charmViewDoneOf({ step: -1 })).toEqual({ changes: [], step: null });
    expect(charmViewDoneOf({ step: 1.5, changes: "x" })).toEqual({ changes: [], step: null });
  });
});

describe("kept screens", () => {
  test("replaced by kind and title, the oldest past the newest 20 let go, and what the person did applied once", async () => {
    f = await setup();
    const who = { orgId: f.org.id, userId: f.owner.id, agentId: f.agent.id };
    const list = viewOk({ kind: "list", title: "Mercado", items: [{ text: "café" }, { text: "leite" }] });
    const row = await saveCharmView(f.db, { ...who, view: list });
    expect(await findCharmView(f.db, { ...who, kind: "list", title: "MERCADO" })).toMatchObject({ id: row.id });
    expect(await findCharmView(f.db, { ...who, kind: "steps", title: "Mercado" })).toBeNull();
    expect(charmViewFrame(row, "Dev")).toEqual({
      type: "view",
      id: row.id,
      kind: "list",
      agentId: f.agent.id,
      agentName: "Dev",
      title: "Mercado",
      items: list.kind === "list" ? list.items : [],
      check: true,
    });

    const [cafe, leite] = list.kind === "list" ? list.items : [];
    const done = { changes: [{ item: cafe?.id ?? "", done: true }], step: null };
    const first = await applyCharmViewDone(f.db, { ...who, id: row.id, done });
    expect(first?.note).toBe("Marquei no Charm, em «Mercado»: café ✓.");
    expect(first?.agentName).toBe(f.agent.name);
    // The same again (the Charm sends it until the server's screen says the same): nothing new.
    expect((await applyCharmViewDone(f.db, { ...who, id: row.id, done }))?.note).toBeNull();
    const all = await applyCharmViewDone(f.db, {
      ...who,
      id: row.id,
      done: {
        changes: [
          { item: leite?.id ?? "", done: true },
          { item: "gone", done: true },
        ],
        step: null,
      },
    });
    expect(all?.note).toBe("Marquei no Charm, em «Mercado»: leite ✓. Tudo marcado.");
    const kept = all?.row ? viewOf(all.row) : null;
    expect(kept?.kind === "list" && kept.items.every((i) => i.done)).toBe(true);
    // Someone else's screen is not this person's to change.
    expect(await applyCharmViewDone(f.db, { ...who, userId: "someone-else", id: row.id, done })).toBeNull();

    const steps = await saveCharmView(f.db, {
      ...who,
      view: viewOk({ kind: "steps", title: "Bolo", steps: [{ text: "a" }, { text: "b" }] }),
    });
    const stopped = await applyCharmViewDone(f.db, { ...who, id: steps.id, done: { changes: [], step: 9 } });
    expect(stopped?.note).toBe("Terminei no Charm: «Bolo» (2 passos).");
    expect((await applyCharmViewDone(f.db, { ...who, id: steps.id, done: { changes: [], step: 2 } }))?.note).toBeNull();

    for (let i = 0; i < CHARM_VIEWS_KEPT; i++)
      await saveCharmView(f.db, {
        ...who,
        view: viewOk({ kind: "card", title: `Cartão ${i}`, lines: [{ text: "x" }] }),
        now: new Date(Date.now() + (i + 1) * 1000),
      });
    const left = await f.db.select({ id: schema.charmViews.id }).from(schema.charmViews);
    expect(left.length).toBe(CHARM_VIEWS_KEPT);
    expect(left.map((r) => r.id)).not.toContain(row.id);
  });

  test("goes to the Charm the DM is held from, to all their Charms while called there, else nowhere", async () => {
    f = await setup();
    const who = { orgId: f.org.id, userId: f.owner.id, agentId: f.agent.id };
    expect(await charmViewTarget(f.db, f.pubsub, who)).toBeNull();
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    const say = (via: Record<string, unknown> | null) =>
      insertMessage(f.db, {
        orgId: f.org.id,
        channelId: dm.id,
        author: { type: "person", userId: f.owner.id },
        body: "me mostra a lista",
        origin: via ? "surface" : "app",
        meta: via ? { via, ownWords: true } : {},
      });
    const gadgetId = "00000000-0000-4000-8000-0000000000c1";
    await say({ kind: "app", name: "Charm", brand: null, gadgetId });
    expect(await charmViewTarget(f.db, f.pubsub, who)).toEqual({ gadgetId });
    await Bun.sleep(5);
    await say(null);
    expect(await charmViewTarget(f.db, f.pubsub, who)).toBeNull();
    await setCharmReach(f.db, f.pubsub, { ...who, on: true });
    expect(await charmViewTarget(f.db, f.pubsub, who)).toEqual({ gadgetId: null });
  });

  test("speaks in the conversation's own way, never in a confidential thread; the agent reads what the Mural is", async () => {
    const tool: ToolDefinition = {
      name: "charm_show",
      scope: "",
      description: "",
      inputSchema: { type: "object" },
      execute: async () => ({ content: "" }),
    };
    expect(toolKind(tool)).toEqual({ kind: "here" });
    expect(confidentialLockAllows(tool, { own: false, marking: [], asksOutside: false })).toBe(false);
    expect(charmAppNote("mural")).toContain("`charm_show`");

    f = await setup();
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    const said = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "person", userId: f.owner.id },
      body: "Marquei no Charm, em «Mercado»: café ✓.",
      origin: "surface",
      meta: {
        via: {
          kind: "app",
          name: "Charm",
          brand: null,
          gadgetId: "00000000-0000-4000-8000-0000000000c1",
          app: "mural",
        },
        ownWords: true,
      },
    });
    const [run] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: dm.id,
        threadRootId: said.id,
        triggerMessageId: said.id,
        trigger: "dm",
        hop: 1,
        status: "running",
      })
      .returning();
    if (!run) throw new Error("no run");
    const prompt = JSON.stringify((await buildRunContext(f.db, run, f.agent, { maxMessages: 10 })).messages);
    expect(prompt).toContain("Charm's Mural");
    expect(prompt).toContain("`charm_show` (");
    const [row] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, said.id));
    expect(row?.body).toContain("café ✓");
  });
});
