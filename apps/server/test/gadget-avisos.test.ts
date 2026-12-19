import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  CHARM_NOTICES_WAITING_MAX,
  confirmGadgetPairing,
  createAgentRuns,
  createCalendarEvent,
  createCharmNotifyToolSource,
  createCharmReminderToolSource,
  insertMessage,
  morningCard,
  openPersonAgentDm,
  pollGadgetPairing,
  type RoutineBrief,
  routineRoomKey,
  startGadgetPairing,
  type ToolContext,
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

const ALL = ["decisions2", "steps", "reminder", "notices", "focus", "places"];

/** Ana's paired Charm, its sockets, and the agent's tools in runs of hers (from the app unless said) or of a routine. */
async function world() {
  t = await createTestServer();
  const b = browser(t);
  await signUp(b, "ana@example.com");
  const seeded = await seedOrg(b);
  const [user] = await t.db.select().from(schema.users).where(eq(schema.users.email, "ana@example.com"));
  if (!user) throw new Error("no user");
  const deps = { db: t.db, pubsub: t.adapters.pubsub, publicUrl: t.config.PUBLIC_URL };
  const started = await startGadgetPairing(deps, { model: "Test", firmware: "0.26.0" }, "203.0.113.71");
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
      hello: () => sockets.message(ws, JSON.stringify({ type: "hello", token, firmware: "0.26.0", features })),
      say: (frame: Record<string, unknown>) => sockets.message(ws, JSON.stringify(frame)),
      hear: (type: string) => received.filter((f) => f.type === type),
      bye: () => sockets.close(ws),
    };
  };
  const contextOf = async (fromCharm: boolean): Promise<ToolContext> => {
    const dm = await openPersonAgentDm(t.db, seeded.orgId, user.id, seeded.agentId);
    const said = await insertMessage(t.db, {
      orgId: seeded.orgId,
      channelId: dm.id,
      author: { type: "person", userId: user.id },
      body: "Me avisa quando terminar",
      origin: fromCharm ? "surface" : "app",
      meta: fromCharm ? { via: gadgetVia(gadget.id), ownWords: true } : {},
    });
    const [run] = await t.db.transaction((tx) => createAgentRuns(tx, said, [seeded.agentId], "dm"));
    if (!run) throw new Error("no run");
    return {
      db: t.db,
      orgId: seeded.orgId,
      agentId: seeded.agentId,
      runId: run.id,
      channelId: dm.id,
      threadRootId: said.id,
      triggerMessageId: said.id,
    };
  };
  /** A routine Ana made, firing in its own room as `startRoutineRun` posts it. */
  const routineContext = async (): Promise<ToolContext> => {
    const [routine] = await t.db
      .insert(schema.routines)
      .values({
        orgId: seeded.orgId,
        agentId: seeded.agentId,
        name: "Fechamento do dia",
        prompt: "Resuma o dia e me avise no Charm.",
        target: { type: "channel", channelId: seeded.channelId },
        triggerType: "schedule",
        timezone: "UTC",
        createdByUserId: user.id,
      })
      .returning();
    if (!routine) throw new Error("no routine");
    const [room] = await t.db
      .insert(schema.channels)
      .values({
        orgId: seeded.orgId,
        name: `routine-${routine.id.slice(0, 8)}`,
        kind: "dm",
        visibility: "private",
        dmKey: routineRoomKey(seeded.agentId, routine.id),
      })
      .returning();
    const [current] = await t.db
      .insert(schema.routineRuns)
      .values({ orgId: seeded.orgId, routineId: routine.id, at: new Date(), trigger: "schedule", status: "started" })
      .returning();
    if (!room || !current) throw new Error("no room");
    const brief: RoutineBrief = {
      routineId: routine.id,
      routineRunId: current.id,
      name: routine.name,
      creatorUserId: user.id,
      deliverTo: { channelId: seeded.channelId, threadId: null },
      access: "read",
      report: "when_new",
      trigger: "schedule",
      dueAt: new Date().toISOString(),
    };
    const said = await insertMessage(t.db, {
      orgId: seeded.orgId,
      channelId: room.id,
      author: { type: "person", userId: user.id },
      body: routine.prompt,
      meta: {
        routineBrief: brief,
        routine: { id: routine.id, name: routine.name, runId: current.id },
        background: true,
      },
    });
    const [run] = await t.db.transaction((tx) =>
      createAgentRuns(tx, said, [seeded.agentId], "mention", { background: true }),
    );
    if (!run) throw new Error("no run");
    return {
      db: t.db,
      orgId: seeded.orgId,
      agentId: seeded.agentId,
      runId: run.id,
      channelId: room.id,
      threadRootId: said.id,
      triggerMessageId: said.id,
      background: true,
    };
  };
  const notify = async (ctx: ToolContext) => {
    const [tool] = await createCharmNotifyToolSource({ pubsub: t.adapters.pubsub }).tools(ctx);
    if (!tool) throw new Error("no tool");
    return (input: Record<string, unknown>) => tool.execute(input, ctx);
  };
  const remind = async (fromCharm = true) => {
    const ctx = await contextOf(fromCharm);
    const [tool] = await createCharmReminderToolSource({ pubsub: t.adapters.pubsub }).tools(ctx);
    if (!tool) throw new Error("no tool");
    return (input: Record<string, unknown>) => tool.execute(input, ctx);
  };
  const row = async () => (await t.db.select().from(schema.gadgets).where(eq(schema.gadgets.id, gadget.id)))[0];
  return { ...seeded, user, gadget, charm, contextOf, routineContext, notify, remind, row };
}

const settle = () => Bun.sleep(150);

test("the Charm's Ajustes reach the server, and a notice reaches the Charm only as they allow", async () => {
  const w = await world();
  const charm = w.charm(ALL);
  await charm.hello();
  expect(charm.hear("ready")[0]?.features).toEqual(expect.arrayContaining(["notices", "focus", "places"]));
  const send = await w.notify(await w.contextOf(false));

  // A Charm that never said what it takes (a firmware from before notices) takes none.
  const before = await send({ text: "Terminei o relatório" });
  expect(before).toMatchObject({ isError: true });
  expect(before.content).toContain("firmware is from before");

  await charm.say({ type: "prefs", speak: true, notices: "off", focus: false, morning: false, places: [] });
  await settle();
  expect(await w.row()).toMatchObject({ notices: "off", focus: false, morning: false, places: [] });
  expect((await send({ text: "Terminei o relatório" })).content).toContain("turned agent notices off");

  await charm.say({ type: "prefs", speak: true, notices: "urgent", focus: false, morning: true, places: ["casa"] });
  await settle();
  expect(await w.row()).toMatchObject({ notices: "urgent", morning: true, places: ["casa"] });
  const plain = await send({ text: "Terminei o relatório" });
  expect(plain).toMatchObject({ isError: true });
  expect(plain.content).toContain("only urgent notices");
  const urgent = await send({ text: "O servidor caiu", urgent: true });
  expect(urgent.isError).toBeFalsy();
  expect(urgent.content).toContain("Sent");
  await settle();
  const [shown] = charm.hear("notice");
  expect(shown).toMatchObject({ type: "notice", agentId: w.agentId, text: "O servidor caiu", urgent: true });
  expect(Math.abs(Number(shown?.at) - Date.now() / 1000)).toBeLessThan(60);

  // Taking every notice now: a plain one goes too. In focus, the agent hears it waits there.
  await charm.say({ type: "prefs", speak: true, notices: "all", focus: true, morning: true, places: ["casa"] });
  await settle();
  const quiet = await send({ text: "Terminei o relatório" });
  expect(quiet.content).toContain("focus mode");
  await settle();
  expect(charm.hear("notice").map((n) => n.text)).toEqual(["O servidor caiu", "Terminei o relatório"]);

  // Seen on the Charm: it waits no more, and a new connection doesn't bring it back.
  for (const n of charm.hear("notice")) await charm.say({ type: "notice.seen", id: n.id });
  await settle();
  expect(await t.db.select().from(schema.charmNotices)).toEqual([]);
  charm.bye();
  const again = w.charm(ALL);
  await again.hello();
  await settle();
  expect(again.hear("notice")).toEqual([]);
});

test("a notice waits for a Charm that is away, ten at most, once each, and goes when it connects", async () => {
  const w = await world();
  await t.db.update(schema.gadgets).set({ notices: "all" }).where(eq(schema.gadgets.id, w.gadget.id));
  const send = await w.notify(await w.contextOf(false));
  const out = await send({ text: "Aviso 0" });
  expect(out.content).toContain("isn't connected now");
  for (let i = 1; i <= CHARM_NOTICES_WAITING_MAX; i++) await send({ text: `Aviso ${i}` });
  expect((await send({ text: "Aviso 3" })).content).toContain("not sent again");
  expect((await send({ text: "x".repeat(201) })).content).toContain("201 characters");

  const kept = await t.db.select().from(schema.charmNotices);
  expect(kept).toHaveLength(CHARM_NOTICES_WAITING_MAX);
  expect(kept.map((n) => n.text)).not.toContain("Aviso 0");

  // A firmware without notices is sent none; one with them gets all that waited, oldest first.
  const old = w.charm(["decisions2", "steps", "reminder"]);
  await old.hello();
  await settle();
  expect(old.hear("notice")).toEqual([]);
  const charm = w.charm(ALL);
  await charm.hello();
  await settle();
  expect(charm.hear("notice").map((n) => n.text)).toEqual(
    Array.from({ length: CHARM_NOTICES_WAITING_MAX }, (_, i) => `Aviso ${i + 1}`),
  );
});

test("a routine its person made tells them on the Charm; the tool isn't there for someone without one", async () => {
  const w = await world();
  const charm = w.charm(ALL);
  await charm.hello();
  await charm.say({ type: "prefs", speak: true, notices: "all", focus: false, morning: false, places: [] });
  await settle();
  const send = await w.notify(await w.routineContext());
  const out = await send({ text: "Fechamento do dia: 3 tarefas feitas, 1 esperando você." });
  expect(out.isError).toBeFalsy();
  await settle();
  expect(charm.hear("notice")[0]).toMatchObject({ text: "Fechamento do dia: 3 tarefas feitas, 1 esperando você." });

  // No Charm (removed): the tool isn't offered.
  await t.db.update(schema.gadgets).set({ deletedAt: new Date() }).where(eq(schema.gadgets.id, w.gadget.id));
  expect(await createCharmNotifyToolSource().tools(await w.contextOf(false))).toEqual([]);
});

test("a reminder can wait for a place, on a Charm that knows places, and a snooze gives it a time", async () => {
  const w = await world();
  const old = w.charm(["decisions2", "steps", "reminder"]);
  await old.hello();
  const set = await w.remind(true);
  const early = await set({ action: "set", place: "casa", text: "Tirar o lixo" });
  expect(early).toMatchObject({ isError: true });
  expect(early.content).toContain("doesn't ring reminders by place yet");
  expect((await set({ action: "set", place: "praia", text: "x" })).content).toContain("casa or trabalho");

  const charm = w.charm(ALL);
  await charm.hello();
  await charm.say({ type: "prefs", speak: true, notices: "off", focus: false, morning: false, places: ["casa"] });
  await settle();
  const home = await set({ action: "set", place: "casa", text: "Tirar o lixo" });
  expect(home.isError).toBeFalsy();
  expect(home.content).toContain("arrive at home");
  const work = await set({ action: "set", place: "trabalho", text: "Levar o crachá" });
  expect(work.content).toContain("No network on their Charm is marked as Trabalho");
  expect((await set({ action: "set", place: "casa", in_minutes: 5, text: "x" })).content).toContain("not both");
  await settle();

  const sent = charm.hear("reminder").filter((f) => f.op === "set");
  const lixo = sent.find((f) => f.text === "Tirar o lixo");
  expect(lixo).toMatchObject({ place: "casa", agentId: w.agentId });
  expect(lixo?.at).toBeUndefined();
  // The old firmware keeps only what has a time: neither reaches it.
  expect(old.hear("reminder").filter((f) => f.op === "set")).toEqual([]);
  expect(old.hear("reminder").at(-1)).toMatchObject({ op: "sync", ids: [] });

  // Rang at home and snoozed: it rings again at a time, which the Charm is sent back.
  const later = new Date(Date.now() + 10 * 60_000).toISOString();
  await charm.say({ type: "reminder.answer", id: lixo?.id, answer: "snooze", at: later });
  await settle();
  expect(charm.hear("reminder").at(-1)).toMatchObject({ op: "set", id: lixo?.id, at: later });
  expect(
    old
      .hear("reminder")
      .filter((f) => f.op === "set")
      .map((f) => f.id),
  ).toEqual([lixo?.id]);
  expect((await set({ action: "list" })).content).toContain("on arriving at trabalho");
});

test("the Charm's events are kept, and the first screen of the day brings the morning card once", async () => {
  const w = await world();
  const charm = w.charm(["notices", "views"]);
  await charm.hello();
  await charm.say({ type: "prefs", speak: true, notices: "off", focus: false, morning: true });
  await settle();
  const now = Math.floor(Date.now() / 1000);
  await charm.say({ type: "event", kind: "place", place: "casa", arrived: true, at: now - 60 });
  await charm.say({ type: "event", kind: "place", place: "praia", arrived: true, at: now });
  await charm.say({ type: "event", kind: "wake", first: true, at: now });
  await settle();
  const events = await t.db.select().from(schema.charmEvents);
  expect(events.map((e) => [e.kind, e.place, e.arrived])).toEqual([
    ["place", "casa", true],
    ["wake", null, null],
  ]);
  const [card] = charm.hear("view");
  expect(card).toMatchObject({ type: "view", kind: "card", title: "Bom dia, ana", agentId: expect.any(String) });
  expect(String(card?.id)).toMatch(/^morning-\d{4}-\d{2}-\d{2}$/);
  expect(card?.lines).toEqual([
    { icon: "calendar", text: "Nenhum compromisso hoje" },
    { icon: "check", text: "Nada esperando você" },
  ]);

  // Once a day.
  await charm.say({ type: "event", kind: "wake", first: true, at: now + 5 });
  await settle();
  expect(charm.hear("view")).toHaveLength(1);
});

test("no morning card that came late, with the card off, or for a Charm without screens", async () => {
  const w = await world();
  const late = w.charm(["notices", "views"]);
  await late.hello();
  await late.say({ type: "prefs", speak: true, notices: "off", focus: false, morning: true });
  await settle();
  await late.say({ type: "event", kind: "wake", first: true, at: Math.floor(Date.now() / 1000) - 3 * 3600 });
  await settle();
  expect(late.hear("view")).toEqual([]);
  expect(await t.db.select().from(schema.charmEvents)).toHaveLength(1);

  await t.db.delete(schema.charmEvents);
  const plain = w.charm(["notices"]);
  await plain.hello();
  await plain.say({ type: "event", kind: "wake", first: true, at: 0 });
  await settle();
  expect(plain.hear("view")).toEqual([]);

  await t.db.delete(schema.charmEvents);
  const off = w.charm(["notices", "views"]);
  await off.hello();
  await off.say({ type: "prefs", speak: true, notices: "off", focus: false, morning: false });
  await off.say({ type: "event", kind: "wake", first: true });
  await settle();
  expect(off.hear("view")).toEqual([]);
});

test("the morning card holds today's appointments left and what the agents finished overnight", async () => {
  const w = await world();
  const now = new Date("2031-03-10T07:00:00Z");
  const at = (h: number, m = 0) => new Date(Date.UTC(2031, 2, 10, h, m)).toISOString();
  const event = (title: string, start: string, end: string) =>
    createCalendarEvent({ db: t.db }, w.user.id, w.orgId, {
      title,
      start,
      end,
      timezone: "UTC",
      participants: [{ type: "person", id: w.user.id }],
    });
  await event("Café com a equipe", at(6), at(6, 30));
  await event("Reunião de produto", at(9, 30), at(10, 30));
  await event("Dentista", at(15), at(16));
  await event("Academia", at(18), at(19));
  await event("Jantar", at(20), at(21));
  const work = (title: string, finishedAt: Date) =>
    t.db.insert(schema.agentWorks).values({
      orgId: w.orgId,
      agentId: w.agentId,
      channelId: w.channelId,
      anchorMessageId: Bun.randomUUIDv7(),
      ownThread: false,
      title,
      status: "done",
      how: "agent",
      requestedByUserId: w.user.id,
      lastUpdateAt: finishedAt,
      finishedAt,
    });
  await work("Relatório de vendas", new Date("2031-03-10T02:00:00Z"));
  await work("Coisa de ontem cedo", new Date("2031-03-09T15:00:00Z"));
  const card = await morningCard(t.db, {
    orgId: w.orgId,
    userId: w.user.id,
    agentId: w.agentId,
    agentName: "Lodi",
    name: "Ana Souza",
    zone: "UTC",
    now,
  });
  expect(card).toMatchObject({ id: "morning-2031-03-10", title: "Bom dia, Ana", footer: "Segunda-feira, 10 de março" });
  expect(card.lines).toEqual([
    { icon: "calendar", text: "09:30 Reunião de produto" },
    { icon: "calendar", text: "15:00 Dentista" },
    { icon: "calendar", text: "18:00 Academia (+1)" },
    { icon: "check", text: "Nada esperando você" },
    { icon: "check", text: "Dev terminou: Relatório de vendas" },
  ]);
});
