import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { confirmGadgetPairing, pollGadgetPairing, startGadgetPairing } from "@agenteschat/engine";
import { createLogger } from "../src/logger";
import { createGadgetSockets, type GadgetSocketData } from "../src/realtime/gadgets";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(async () => {
  const current = t;
  t = undefined as unknown as TestServer;
  await current?.close();
});

/** A Charm's socket as the server sees it: what it sends is kept, what the server sends to it is read back. */
function fakeCharm(sockets: ReturnType<typeof createGadgetSockets>) {
  const received: Record<string, unknown>[] = [];
  const ws = {
    data: { kind: "gadget", session: null } as GadgetSocketData,
    readyState: 1,
    send: (text: string) => void received.push(JSON.parse(text)),
    close: () => undefined,
  } as unknown as Parameters<typeof sockets.open>[0];
  sockets.open(ws);
  return {
    ws,
    received,
    say: (frame: Record<string, unknown>) => sockets.message(ws, JSON.stringify(frame)),
    hear: (type: string) => received.filter((f) => f.type === type),
  };
}

test("Find device: asked in the app, sent to the Charm that announced it, followed and stopped from either side", async () => {
  t = await createTestServer();
  const b = browser(t);
  await signUp(b, "ana@example.com");
  const { orgId } = await seedOrg(b);
  const [user] = await t.db.select().from(schema.users).where(eq(schema.users.email, "ana@example.com"));
  if (!user) throw new Error("no user");
  const deps = { db: t.db, pubsub: t.adapters.pubsub, publicUrl: t.config.PUBLIC_URL };
  const started = await startGadgetPairing(deps, { model: "Test", firmware: "0.21.0" }, "203.0.113.41");
  const gadget = await confirmGadgetPairing(deps, user.id, orgId, started.userCode);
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
  const path = `/api/app/organizations/${orgId}/gadgets/${gadget.id}/find`;
  const state = async () => {
    const res = await b(`/api/app/organizations/${orgId}/gadgets`);
    const { gadgets } = (await res.json()) as {
      gadgets: { canFind: boolean; find: { state: string } | null }[];
    };
    return gadgets[0];
  };
  const error = async (res: Response) => (await res.json()) as { code?: string; error?: { code?: string } };

  // Not connected: the app is told, nothing else.
  const off = await b(path, { json: {} });
  expect(off.status).toBe(400);
  expect(JSON.stringify(await error(off))).toContain("gadget.offline");

  // An older firmware says no features: the app is told to update it, and the Charm hears nothing.
  const old = fakeCharm(sockets);
  await old.say({ type: "hello", token, firmware: "0.20.2" });
  expect(await state()).toMatchObject({ canFind: false, find: null });
  const refused = await b(path, { json: {} });
  expect(refused.status).toBe(400);
  expect(JSON.stringify(await error(refused))).toContain("gadget.find_unsupported");
  expect(old.hear("find")).toEqual([]);
  sockets.close(old.ws);

  // A new one announces "find": it is sent the frame, with who asks and the limit.
  const charm = fakeCharm(sockets);
  await charm.say({ type: "hello", token, firmware: "0.21.0", features: ["find"] });
  expect(await state()).toMatchObject({ canFind: true, find: null });
  expect((await b(path, { json: {} })).status).toBe(204);
  await Bun.sleep(20);
  expect(charm.hear("find")).toEqual([{ type: "find", who: expect.any(String), seconds: 120 }]);
  expect(await state()).toMatchObject({ find: { state: "asked" } });

  // It confirms it is sounding; then its person touches it: the app leaves "ringing".
  await charm.say({ type: "find.status", state: "ringing" });
  expect(await state()).toMatchObject({ find: { state: "ringing" } });
  await charm.say({ type: "find.status", state: "stopped", by: "touch" });
  expect(await state()).toMatchObject({ find: null });

  // Asked again, stopped from the app: the Charm is told to stop.
  expect((await b(path, { json: {} })).status).toBe(204);
  await charm.say({ type: "find.status", state: "ringing" });
  expect((await b(path, { method: "DELETE" })).status).toBe(204);
  await Bun.sleep(20);
  expect(charm.hear("find.stop")).toHaveLength(1);
  expect(await state()).toMatchObject({ find: null });

  // Signed out: no session, no sound. (Someone else's Charm is not found: see the engine's test.)
  expect((await t.app.request(path, { method: "POST" })).status).not.toBe(204);

  const audit = await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.targetId, gadget.id));
  expect(audit.map((a) => a.action).filter((a) => a.startsWith("gadget.find"))).toContain("gadget.find_stopped");
  sockets.close(charm.ws);
});
