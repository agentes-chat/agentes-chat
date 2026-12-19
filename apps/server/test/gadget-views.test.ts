import { afterEach, expect, test } from "bun:test";
import { and, desc, eq, schema } from "@agenteschat/db";
import {
  confirmGadgetPairing,
  createCharmShowToolSource,
  insertMessage,
  openPersonAgentDm,
  pollGadgetPairing,
  setCharmReach,
  startGadgetPairing,
} from "@agenteschat/engine";
import { createLogger } from "../src/logger";
import { gadgetVia } from "../src/realtime/gadget-decisions";
import { createGadgetSockets, type GadgetSocketData } from "../src/realtime/gadgets";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(async () => {
  const current = t;
  t = undefined as unknown as TestServer;
  await current?.close();
});

/** A paired Charm of Ana's, its sockets, and the agent's `charm_show` in a run a message of hers started. */
async function world() {
  t = await createTestServer();
  const b = browser(t);
  await signUp(b, "ana@example.com");
  const seeded = await seedOrg(b);
  const [user] = await t.db.select().from(schema.users).where(eq(schema.users.email, "ana@example.com"));
  if (!user) throw new Error("no user");
  const deps = { db: t.db, pubsub: t.adapters.pubsub, publicUrl: t.config.PUBLIC_URL };
  const started = await startGadgetPairing(deps, { model: "Test", firmware: "0.30.0" }, "203.0.113.71");
  await confirmGadgetPairing(deps, user.id, seeded.orgId, started.userCode);
  const [gadget] = await t.db.select().from(schema.gadgets);
  if (!gadget) throw new Error("no gadget");
  const { token } = (await pollGadgetPairing(
    { ...deps, now: () => new Date(Date.now() + 5_000) },
    started.deviceCode,
  )) as { token: string };
  const sockets = createGadgetSockets({
    db: t.db,
    pubsub: t.adapters.pubsub,
    voice: () => undefined,
    voiceOut: () => null,
    log: createLogger("error"),
  });
  const charm = (features: string[]) => {
    const received: Record<string, unknown>[] = [];
    const ws = {
      data: { kind: "gadget", session: null } as GadgetSocketData,
      readyState: 1,
      send: (text: string) => void received.push(JSON.parse(text)),
      close: () => undefined,
    } as unknown as Parameters<typeof sockets.open>[0];
    sockets.open(ws);
    return {
      received,
      hello: () => sockets.message(ws, JSON.stringify({ type: "hello", token, firmware: "0.30.0", features })),
      say: (frame: Record<string, unknown>) => sockets.message(ws, JSON.stringify(frame)),
      hear: (type: string) => received.filter((f) => f.type === type),
      gone: () => sockets.close(ws),
    };
  };
  const dm = await openPersonAgentDm(t.db, seeded.orgId, user.id, seeded.agentId);
  /** The agent's `charm_show` in a run Ana started with her words, from the Charm or from the app. */
  const tool = async (fromCharm: boolean) => {
    const said = await insertMessage(t.db, {
      orgId: seeded.orgId,
      channelId: dm.id,
      author: { type: "person", userId: user.id },
      body: "Me mostra a lista do mercado",
      origin: fromCharm ? "surface" : "app",
      meta: fromCharm ? { via: gadgetVia(gadget.id), ownWords: true } : {},
    });
    const [run] = await t.db
      .insert(schema.agentRuns)
      .values({
        orgId: seeded.orgId,
        agentId: seeded.agentId,
        channelId: dm.id,
        threadRootId: said.id,
        triggerMessageId: said.id,
        trigger: "dm",
        hop: 0,
        status: "running",
      })
      .returning();
    const ctx = {
      db: t.db,
      orgId: seeded.orgId,
      agentId: seeded.agentId,
      runId: run?.id ?? "",
      channelId: dm.id,
      threadRootId: said.id,
      triggerMessageId: said.id,
    };
    const [found] = await createCharmShowToolSource({ pubsub: t.adapters.pubsub, waitMs: 400 }).tools(ctx);
    if (!found) throw new Error("no tool");
    return { run: (input: Record<string, unknown>) => found.execute(input, ctx) };
  };
  /** Ana's messages in her DM with the agent, newest first. */
  const said = () =>
    t.db
      .select({ body: schema.messages.body, meta: schema.messages.meta })
      .from(schema.messages)
      .where(and(eq(schema.messages.channelId, dm.id), eq(schema.messages.authorUserId, user.id)))
      .orderBy(desc(schema.messages.createdAt));
  return { ...seeded, user, gadget, charm, tool, said };
}

const settle = () => Bun.sleep(150);
const MERCADO = { kind: "list", title: "Mercado", items: [{ text: "café" }, { text: "leite" }, { text: "ovos" }] };

test("a list asked on the Charm reaches it, and what Ana checks comes back once, as her note", async () => {
  const w = await world();
  const charm = w.charm(["decisions2", "reminder", "views"]);
  await charm.hello();
  expect(charm.hear("ready")[0]?.features).toEqual(expect.arrayContaining(["note", "reminder", "views"]));

  const { run } = await w.tool(true);
  const out = await run(MERCADO);
  expect(out.isError).toBeFalsy();
  expect(out.content).toContain("Shown on their Charm: «Mercado» (list, 3 items (0 checked))");
  const [view] = charm.hear("view");
  expect(view).toMatchObject({ kind: "list", title: "Mercado", agentId: w.agentId, agentName: "Dev", check: true });
  const items = view?.items as { id: string; text: string; done: boolean }[];
  expect(items.map((i) => [i.text, i.done])).toEqual([
    ["café", false],
    ["leite", false],
    ["ovos", false],
  ]);
  const id = String(view?.id);
  const [cafe, leite] = items;

  // She leaves the list after checking two: one note, from this Charm, in the Mural app; the screen comes back as
  // the server has it now (the Charm's confirmation), and the agent is at work.
  const before = (await w.said()).length;
  const done = {
    type: "view.done",
    id,
    changes: [
      { item: cafe?.id, done: true },
      { item: leite?.id, done: true },
    ],
  };
  await charm.say(done);
  await settle();
  const [note] = await w.said();
  expect(note?.body).toBe("Marquei no Charm, em «Mercado»: café ✓, leite ✓.");
  expect(note?.meta).toMatchObject({ via: { gadgetId: w.gadget.id, app: "mural" } });
  const echo = charm.hear("view").at(-1);
  expect(((echo?.items ?? []) as { done: boolean }[]).map((i) => i.done)).toEqual([true, true, false]);
  expect(charm.hear("sent").at(-1)).toEqual({ type: "sent", agentId: w.agentId });

  // The same again (the confirmation was lost): no second note.
  await charm.say(done);
  await settle();
  expect((await w.said()).length).toBe(before + 1);

  // The agent adds bread: the same screen, what she checked kept.
  const again = await (await w.tool(true)).run({ ...MERCADO, items: [...MERCADO.items, { text: "pão" }] });
  expect(again.content).toContain(`Updated on their Charm: «Mercado» (list, 4 items (2 checked)), id ${id}`);
  const updated = charm.hear("view").at(-1);
  expect(updated?.id).toBe(id);
  expect(((updated?.items ?? []) as { text: string; done: boolean }[]).map((i) => [i.text, i.done])).toEqual([
    ["café", true],
    ["leite", true],
    ["ovos", false],
    ["pão", false],
  ]);
});

test("a step-by-step says where she stopped; timers and a card go as they are", async () => {
  const w = await world();
  const charm = w.charm(["views"]);
  await charm.hello();
  const { run } = await w.tool(true);
  const steps = await run({
    kind: "steps",
    title: "Bolo de cenoura",
    steps: [{ text: "Bata os ovos" }, { text: "Asse", timer_s: 2400 }, { text: "Desenforme" }],
  });
  expect(steps.content).toContain("step-by-step, 3 steps, at step 1");
  const view = charm.hear("view").at(-1);
  expect(view).toMatchObject({
    kind: "steps",
    current: 0,
    steps: [{ text: "Bata os ovos" }, { text: "Asse", timer_s: 2400 }, {}],
  });
  await charm.say({ type: "view.done", id: view?.id, step: 3 });
  await settle();
  expect((await w.said())[0]?.body).toBe("Terminei no Charm: «Bolo de cenoura» (3 passos).");
  expect(charm.hear("view").at(-1)).toMatchObject({ id: view?.id, current: 3 });

  const timers = await run({ kind: "timers", title: "Fogão", timers: [{ label: "Arroz", seconds: 240 }] });
  expect(timers.content).toContain("each rings on the Charm with its name");
  expect(charm.hear("view").at(-1)).toMatchObject({ kind: "timers", timers: [{ label: "Arroz", seconds: 240 }] });
  const card = await run({
    kind: "card",
    title: "Bom dia",
    lines: [
      { icon: "calendar", text: "09:00 1:1 com Ana" },
      { icon: "alert", text: "2 pedidos esperando você" },
    ],
  });
  expect(card.isError).toBeFalsy();
  expect(charm.hear("view").at(-1)).toMatchObject({ kind: "card", lines: [{ icon: "calendar" }, { icon: "alert" }] });
});

test("refused off the Charm's way; an old firmware or no Charm connected is said, and nothing is kept", async () => {
  const w = await world();
  // Asked from the app: not on the Charm, whatever is connected.
  const app = await (await w.tool(false)).run(MERCADO);
  expect(app.isError).toBe(true);
  expect(app.content).toContain("Not on the Charm's way");

  // On the Charm's way, but no Charm connected now.
  const off = await (await w.tool(true)).run(MERCADO);
  expect(off).toMatchObject({ isError: true });
  expect(off.content).toContain("no Charm of theirs answered");

  // A Charm without screens: the agent is told to suggest the update.
  const old = w.charm(["decisions2", "reminder"]);
  await old.hello();
  const outdated = await (await w.tool(true)).run(MERCADO);
  expect(outdated.content).toContain("runs a firmware without screens");
  expect(old.hear("view")).toEqual([]);
  expect(await t.db.select().from(schema.charmViews)).toEqual([]);

  // While she asked the agent to call her on the Charm, a request from the app goes to it too.
  old.gone();
  const charm = w.charm(["views"]);
  await charm.hello();
  await setCharmReach(t.db, t.adapters.pubsub, { orgId: w.orgId, userId: w.user.id, agentId: w.agentId, on: true });
  const reached = await (await w.tool(true)).run({
    kind: "card",
    title: "Agenda",
    lines: [{ text: "10:00 Dentista" }],
  });
  expect(reached.isError).toBeFalsy();
  expect(charm.hear("view")).toHaveLength(1);
});

test("a closed screen leaves the Charm now, and a Charm that was off when it connects", async () => {
  const w = await world();
  const charm = w.charm(["views"]);
  await charm.hello();
  const { run } = await w.tool(true);
  await run(MERCADO);
  const id = String(charm.hear("view")[0]?.id);
  const closed = await run({ id, close: true });
  expect(closed.content).toBe("Closed: «Mercado» leaves their Charm (now, or when it connects again).");
  await settle();
  expect(charm.hear("view.close")).toEqual([{ type: "view.close", id }]);
  expect((await run({ id, close: true })).isError).toBe(true);

  charm.gone();
  const later = w.charm(["views"]);
  await later.hello();
  expect(later.hear("view.close")).toEqual([{ type: "view.close", id }]);
  // A firmware without screens is told nothing of them.
  const old = w.charm(["reminder"]);
  await old.hello();
  expect(old.hear("view.close")).toEqual([]);
});
