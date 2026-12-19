import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  confirmGadgetPairing,
  createCharmReminderToolSource,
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

/** A paired Charm of Ana's (firmware `firmware`), its sockets, and a run of the agent that a message of hers started. */
async function world(firmware = "0.24.0") {
  t = await createTestServer();
  const b = browser(t);
  await signUp(b, "ana@example.com");
  const seeded = await seedOrg(b);
  const [user] = await t.db.select().from(schema.users).where(eq(schema.users.email, "ana@example.com"));
  if (!user) throw new Error("no user");
  const deps = { db: t.db, pubsub: t.adapters.pubsub, publicUrl: t.config.PUBLIC_URL };
  const started = await startGadgetPairing(deps, { model: "Test", firmware }, "203.0.113.70");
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
  const charm = (features: string[], version = firmware) => {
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
      hello: () => sockets.message(ws, JSON.stringify({ type: "hello", token, firmware: version, features })),
      say: (frame: Record<string, unknown>) => sockets.message(ws, JSON.stringify(frame)),
      hear: (type: string) => received.filter((f) => f.type === type),
    };
  };
  /** The agent's `charm_reminder` in a run Ana started with her own words, from the Charm or from the app. */
  const tool = async (fromCharm: boolean) => {
    const dm = await openPersonAgentDm(t.db, seeded.orgId, user.id, seeded.agentId);
    const said = await insertMessage(t.db, {
      orgId: seeded.orgId,
      channelId: dm.id,
      author: { type: "person", userId: user.id },
      body: "Me lembra de ligar pro médico",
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
    const [found] = await createCharmReminderToolSource({ pubsub: t.adapters.pubsub }).tools(ctx);
    if (!found) throw new Error("no tool");
    return { run: (input: Record<string, unknown>) => found.execute(input, ctx) };
  };
  return { ...seeded, user, gadget, charm, tool };
}

const settle = () => Bun.sleep(150);

test("a reminder asked from the Charm reaches it, rings by its clock and comes back with Ok", async () => {
  const w = await world();
  const charm = w.charm(["decisions2", "steps", "reminder"]);
  await charm.hello();
  const ready = charm.hear("ready")[0];
  // The workspace's zone (UTC by default) and its rule for the Charm's clock.
  expect(ready?.features).toEqual(expect.arrayContaining(["note", "reminder"]));
  expect(ready?.tz).toEqual({ zone: "UTC", posix: "<+00>0" });
  expect(charm.hear("reminder")).toEqual([{ type: "reminder", op: "sync", ids: [] }]);

  const { run } = await w.tool(true);
  const out = await run({ action: "set", in_minutes: 30, text: "Ligar pro médico" });
  expect(out.isError).toBeFalsy();
  await settle();
  const set = charm.hear("reminder").find((f) => f.op === "set");
  expect(set).toMatchObject({ text: "Ligar pro médico", agentId: w.agentId, agentName: "Dev" });
  const id = String(set?.id);
  expect(Date.parse(String(set?.at)) - Date.now()).toBeGreaterThan(29 * 60_000);

  // Snoozed on the Charm: rings again at the time it chose, and it is told back (its confirmation).
  const later = new Date(Date.now() + 10 * 60_000).toISOString();
  await charm.say({ type: "reminder.answer", id, answer: "snooze", at: later });
  await settle();
  const [row] = await t.db.select().from(schema.charmReminders);
  expect(row).toMatchObject({ status: "pending", snoozes: 1 });
  expect(row?.at?.toISOString()).toBe(later);
  expect(charm.hear("reminder").at(-1)).toMatchObject({ op: "set", id, at: later });

  // Ok: done, and the Charm hears it leave (it drops it then).
  await charm.say({ type: "reminder.answer", id, answer: "ok" });
  await settle();
  const [done] = await t.db.select().from(schema.charmReminders);
  expect(done?.status).toBe("done");
  expect(charm.received.filter((f) => f.type === "reminder" && f.op === "cancel").map((f) => f.id)).toContain(id);
  expect(await run({ action: "list" })).toMatchObject({ content: "No open reminders from you on their Charm." });
});

test("asked from the app, the reminder goes to the Charm only if the person asked for it there or is called there", async () => {
  const w = await world();
  const { run } = await w.tool(false);
  const refused = await run({ action: "set", in_minutes: 5, text: "Reunião" });
  expect(refused.isError).toBe(true);
  expect(refused.content).toContain("Not on the Charm's way");
  // Named in their own words.
  expect((await run({ action: "set", in_minutes: 5, text: "Reunião", asked_for_charm: true })).isError).toBeFalsy();
  // "Call me on the Charm" on.
  await setCharmReach(t.db, t.adapters.pubsub, { orgId: w.orgId, userId: w.user.id, agentId: w.agentId, on: true });
  expect((await run({ action: "set", in_minutes: 6, text: "Almoço" })).isError).toBeFalsy();
  expect(await t.db.select().from(schema.charmReminders)).toHaveLength(2);
});

test("limits: text that fits the screen, a time ahead, in the person's zone, 20 waiting at most", async () => {
  const w = await world();
  await t.db
    .update(schema.organizationMembers)
    .set({ timezone: "America/Sao_Paulo" })
    .where(eq(schema.organizationMembers.userId, w.user.id));
  const { run } = await w.tool(true);
  expect((await run({ action: "set", in_minutes: 5, text: "x".repeat(121) })).content).toContain("120");
  expect((await run({ action: "set", at: "2020-01-01T15:00", text: "Passado" })).content).toContain("has passed");
  expect((await run({ action: "set", text: "Sem hora" })).isError).toBe(true);
  const year = new Date().getUTCFullYear() + 1;
  const set = await run({ action: "set", at: `${year}-03-10T15:00`, text: "Dentista" });
  expect(set.content).toContain("America/Sao_Paulo");
  const [row] = await t.db.select().from(schema.charmReminders);
  // 15:00 in São Paulo is 18:00 UTC.
  expect(row?.at?.toISOString()).toBe(`${year}-03-10T18:00:00.000Z`);
  for (let i = 1; i < 20; i++) await run({ action: "set", in_minutes: 10 + i, text: `Lembrete ${i}` });
  expect((await run({ action: "set", in_minutes: 60, text: "Mais um" })).content).toContain("20 at most");

  // Cancel: only one of its own, and it leaves the Charm.
  expect((await run({ action: "cancel", id: row?.id })).isError).toBeFalsy();
  expect((await run({ action: "cancel", id: row?.id })).isError).toBe(true);
});

test("the Charm keeps the nearest 8, missed ones come back with why, and its zone follows the person's", async () => {
  const w = await world();
  await t.db
    .update(schema.organizationMembers)
    .set({ timezone: "America/New_York" })
    .where(eq(schema.organizationMembers.userId, w.user.id));
  const { run } = await w.tool(true);
  for (let i = 0; i < 10; i++) await run({ action: "set", in_minutes: 20 + i, text: `Lembrete ${i}` });
  const charm = w.charm(["reminder"]);
  await charm.hello();
  expect(charm.hear("ready")[0]?.tz).toMatchObject({ zone: "America/New_York" });
  const ids = (charm.hear("reminder").find((f) => f.op === "sync")?.ids ?? []) as string[];
  expect(ids).toHaveLength(8);
  const first = String(ids[0]);

  // It rang with nobody there: missed, with why, and sent back as such.
  await charm.say({ type: "reminder.answer", id: first, answer: "missed", why: "unanswered" });
  await settle();
  const [row] = await t.db.select().from(schema.charmReminders).where(eq(schema.charmReminders.id, first));
  expect(row).toMatchObject({ status: "missed", missedWhy: "unanswered" });
  expect(
    charm
      .hear("reminder")
      .filter((f) => f.id === first)
      .at(-1),
  ).toMatchObject({ op: "set", missed: "unanswered" });

  // An id the server doesn't have: the Charm is told to let it go.
  await charm.say({ type: "reminder.answer", id: "00000000-0000-0000-0000-000000000000", answer: "ok" });
  expect(charm.received.at(-1)).toMatchObject({ op: "cancel", id: "00000000-0000-0000-0000-000000000000" });
});

test("a Charm on 0.23.0 hears no reminder, and the agent is told to have it updated", async () => {
  const w = await world("0.23.0");
  const charm = w.charm(["find", "decisions2", "steps"], "0.23.0");
  await charm.hello();
  const { run } = await w.tool(true);
  const out = await run({ action: "set", in_minutes: 10, text: "Ligar pro médico" });
  expect(out.isError).toBe(true);
  expect(out.content).toContain("update");
  await settle();
  expect(charm.hear("reminder")).toEqual([]);
  // The ready it gets has the new keys, which it ignores.
  expect(charm.hear("ready")[0]).toMatchObject({ tz: { zone: "UTC" } });
});
