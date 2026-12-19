import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  askGadgetPairing,
  authenticateGadget,
  cleanBoard,
  confirmGadgetPairing,
  createAgent,
  denyGadgetPairing,
  ForbiddenError,
  GADGET_CONTROL_TOPIC,
  GADGET_FIND_SECONDS,
  type GadgetRow,
  gadgetChannel,
  gadgetPeers,
  gadgetView,
  getGadgetPairing,
  listGadgets,
  NotFoundError,
  noteGadgetFeatures,
  noteGadgetFind,
  noteGadgetUpdate,
  openGadgetInvite,
  pollGadgetPairing,
  publicNetworkOf,
  removeGadget,
  requestGadgetFind,
  requestGadgetUpdate,
  sha256Hex,
  startGadgetPairing,
  stopGadgetFind,
  touchGadget,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const PUBLIC_URL = "https://agentes.example";
const deps = () => ({ db: f.db, pubsub: f.pubsub, publicUrl: PUBLIC_URL });
const GADGET = { model: "Test board", firmware: "0.3.0" };

test("pairing a gadget: a code, the person accepts it, the gadget gets its token once", async () => {
  f = await setup({ rightHand: true });
  const started = await startGadgetPairing(deps(), GADGET, "203.0.113.30");
  expect(started.verificationUrl).toBe(`${PUBLIC_URL}/conectar-charm?code=${started.userCode}`);
  const [stored] = await f.db.select().from(schema.gadgetPairCodes);
  expect(stored?.deviceCodeHash).toBe(sha256Hex(started.deviceCode));

  expect(await pollGadgetPairing(deps(), started.deviceCode)).toEqual({ ok: false, error: "authorization_pending" });
  expect(await getGadgetPairing(deps(), started.userCode.toLowerCase())).toMatchObject({
    model: "Test board",
    firmware: "0.3.0",
  });

  const gadget = await confirmGadgetPairing(deps(), f.owner.id, f.org.id, started.userCode);
  expect(gadget).toMatchObject({ name: "Charm", model: "Test board", firmware: "0.3.0" });

  const later = new Date(Date.now() + 5_000);
  const issued = await pollGadgetPairing({ ...deps(), now: () => later }, started.deviceCode);
  if (!issued.ok) throw new Error(`expected a token, got ${issued.error}`);
  expect(issued.token).toStartWith("agg_");
  expect(issued.org.id).toBe(f.org.id);
  // Once: the next poll gets nothing.
  expect(await pollGadgetPairing({ ...deps(), now: () => later }, started.deviceCode)).toEqual({
    ok: false,
    error: "expired_token",
  });

  const found = await authenticateGadget(f.db, issued.token);
  expect(found?.id).toBe(gadget.id);
  expect(await authenticateGadget(f.db, "agg_wrong")).toBeNull();
  expect(await listGadgets(f.db, f.owner.id, f.org.id)).toHaveLength(1);

  const audit = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.targetId, gadget.id));
  expect(audit.map((a) => a.action).sort()).toEqual(["gadget.connected", "gadget.paired"]);

  // Removing it: the token stops working at once.
  await removeGadget(deps(), f.owner.id, f.org.id, gadget.id);
  expect(await authenticateGadget(f.db, issued.token)).toBeNull();
  expect(await listGadgets(f.db, f.owner.id, f.org.id)).toHaveLength(0);
});

test("'it wasn't me' refuses the gadget; an unknown code is not found", async () => {
  f = await setup({ rightHand: true });
  const started = await startGadgetPairing(deps(), GADGET, "203.0.113.31");
  await denyGadgetPairing(deps(), f.owner.id, started.userCode);
  expect(await pollGadgetPairing(deps(), started.deviceCode)).toEqual({ ok: false, error: "access_denied" });
  await expect(confirmGadgetPairing(deps(), f.owner.id, f.org.id, "ZZZZZZ")).rejects.toThrow(NotFoundError);
});

test("a gadget talks to the agents its person may talk to, the right hand first, each in their own DM", async () => {
  f = await setup({ rightHand: true });
  const started = await startGadgetPairing(deps(), GADGET, "203.0.113.32");
  await confirmGadgetPairing(deps(), f.owner.id, f.org.id, started.userCode);
  const issued = await pollGadgetPairing({ ...deps(), now: () => new Date(Date.now() + 5_000) }, started.deviceCode);
  if (!issued.ok) throw new Error(issued.error);
  const gadget = await authenticateGadget(f.db, issued.token);
  if (!gadget) throw new Error("no gadget");

  const peers = await gadgetPeers(f.db, gadget);
  expect(peers[0]?.rightHand).toBe(true);
  expect(peers.map((p) => p.agentId)).toContain(f.agent.id);

  const lodi = await gadgetChannel(f.db, gadget, peers[0]?.agentId ?? "");
  const other = await gadgetChannel(f.db, gadget, f.agent.id);
  expect(lodi.channelId).not.toBe(other.channelId);
  // The same DM the app opens: asking again gives the same conversation.
  expect((await gadgetChannel(f.db, gadget, f.agent.id)).channelId).toBe(other.channelId);

  // An agent outside its list is refused.
  await expect(gadgetChannel(f.db, gadget, "00000000-0000-0000-0000-000000000000")).rejects.toThrow(NotFoundError);
});

test("Atualizar in the app: only a connected gadget of one's own, sent to its socket, followed until it is back", async () => {
  f = await setup({ rightHand: true });
  const started = await startGadgetPairing(deps(), GADGET, "203.0.113.31");
  const gadget = await confirmGadgetPairing(deps(), f.owner.id, f.org.id, started.userCode);
  const sent: unknown[] = [];
  f.pubsub.subscribe(GADGET_CONTROL_TOPIC, (event) => void sent.push(event));

  // Never heard from: not connected, nothing is sent.
  await expect(requestGadgetUpdate(deps(), f.owner.id, f.org.id, gadget.id, "0.4.0")).rejects.toMatchObject({
    code: "gadget.offline",
  });
  // Someone else's gadget is not found.
  await touchGadget(f.db, gadget.id, {});
  await expect(
    requestGadgetUpdate(deps(), (await addMember(f.db, f.org.id, "member", "bia")).id, f.org.id, gadget.id, "0.4.0"),
  ).rejects.toBeInstanceOf(NotFoundError);

  await requestGadgetUpdate(deps(), f.owner.id, f.org.id, gadget.id, "0.4.0");
  await Bun.sleep(10);
  expect(sent).toContainEqual({ type: "gadget.update", gadgetId: gadget.id, version: "0.4.0" });
  let [view] = await listGadgets(f.db, f.owner.id, f.org.id);
  expect(view).toMatchObject({ online: true, update: { state: "asked", version: "0.4.0" } });

  // The gadget's own report keeps the version asked for.
  noteGadgetUpdate(gadget.id, { state: "failed", version: "", text: "Bateria baixa" });
  [view] = await listGadgets(f.db, f.owner.id, f.org.id);
  expect(view?.update).toMatchObject({ state: "failed", version: "0.4.0", text: "Bateria baixa" });

  // Back on the new version: the update is over.
  await touchGadget(f.db, gadget.id, { firmware: "0.4.0" });
  [view] = await listGadgets(f.db, f.owner.id, f.org.id);
  expect(view?.update).toBeNull();
  const audit = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "gadget.update_requested"));
  expect(audit).toHaveLength(1);
});

test("a gadget's board: what its firmware names, the first board when it named none", async () => {
  f = await setup({ rightHand: true });
  const started = await startGadgetPairing(deps(), GADGET, "203.0.113.32");
  await confirmGadgetPairing(deps(), f.owner.id, f.org.id, started.userCode);
  await pollGadgetPairing(deps(), started.deviceCode);
  let [view] = await listGadgets(f.db, f.owner.id, f.org.id);
  // Paired before its firmware said its board: the board every gadget had then.
  expect(view?.board).toBe("waveshare-154");
  const id = view?.id ?? "";

  await touchGadget(f.db, id, { board: "spotpear-154-muma" });
  [view] = await listGadgets(f.db, f.owner.id, f.org.id);
  expect(view?.board).toBe("spotpear-154-muma");

  // A name that is no board's is not stored: the last good one stays.
  await touchGadget(f.db, id, { board: "../other" });
  [view] = await listGadgets(f.db, f.owner.id, f.org.id);
  expect(view?.board).toBe("spotpear-154-muma");
  expect(cleanBoard("Spotpear")).toBe("");
  expect(cleanBoard(42)).toBe("");
});

test("two people in one workspace: each gadget lists only the agents its own person may talk to", async () => {
  f = await setup({ rightHand: true });
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  // Dev answers only to Ana, Duda only to Bia, Suporte to everyone.
  await f.db.update(schema.agents).set({ audienceMode: "owner" }).where(eq(schema.agents.id, f.agent.id));
  const duda = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Duda", handle: "duda", role: "Água", instructions: "Answer briefly.", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  await f.db
    .update(schema.agents)
    .set({ ownerUserId: bia.id, audienceMode: "owner" })
    .where(eq(schema.agents.id, duda.id));
  const support = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    {
      name: "Suporte",
      handle: "suporte",
      role: "Help",
      instructions: "Answer briefly.",
      credentialId: f.credential.id,
    },
    { model: "claude-sonnet-5-5" },
  );
  await f.db.update(schema.agents).set({ audienceMode: "everyone" }).where(eq(schema.agents.id, support.id));

  const pair = async (userId: string, ip: string) => {
    const started = await startGadgetPairing(deps(), GADGET, ip);
    const g = await confirmGadgetPairing(deps(), userId, f.org.id, started.userCode);
    const [row] = await f.db.select().from(schema.gadgets).where(eq(schema.gadgets.id, g.id));
    return row as GadgetRow;
  };
  const anas = await pair(f.owner.id, "203.0.113.50");
  const anas2 = await pair(f.owner.id, "203.0.113.51"); // a person may have more than one
  const bias = await pair(bia.id, "203.0.113.52");

  const names = async (g: GadgetRow) => {
    const peers = await gadgetPeers(f.db, g);
    return {
      agents: peers.filter((p) => !p.rightHand).map((p) => p.name),
      rightHand: peers.filter((p) => p.rightHand),
    };
  };
  const ana = await names(anas);
  const ana2 = await names(anas2);
  const b = await names(bias);
  expect(ana.agents).toEqual(["Dev", "Suporte"]);
  expect(ana2.agents).toEqual(["Dev", "Suporte"]);
  expect(b.agents).toEqual(["Duda", "Suporte"]);
  // One right hand for the workspace (ADR 0137), each person in a conversation of their own with it.
  expect(ana.rightHand).toHaveLength(1);
  expect(b.rightHand.map((p) => p.agentId)).toEqual(ana.rightHand.map((p) => p.agentId));
  const lodi = ana.rightHand[0]?.agentId ?? "";
  expect((await gadgetChannel(f.db, bias, lodi)).channelId).not.toBe((await gadgetChannel(f.db, anas, lodi)).channelId);

  // Talking to an agent that isn't hers is refused; her own goes to her DM, never Ana's.
  await expect(gadgetChannel(f.db, bias, f.agent.id)).rejects.toBeInstanceOf(NotFoundError);
  await expect(gadgetChannel(f.db, anas, duda.id)).rejects.toBeInstanceOf(NotFoundError);
  const biaSupport = await gadgetChannel(f.db, bias, support.id);
  const anaSupport = await gadgetChannel(f.db, anas, support.id);
  expect(biaSupport.channelId).not.toBe(anaSupport.channelId);
  // Ana's two gadgets share her conversation with an agent.
  expect((await gadgetChannel(f.db, anas2, support.id)).channelId).toBe(anaSupport.channelId);
});

test("ask to connect: the person waiting on the Charm's network alone is notified, and it works once", async () => {
  f = await setup({ rightHand: true });
  const home = "203.0.113.40";
  await openGadgetInvite(deps(), f.owner.id, f.org.id, home);
  // Opening the window again moves the same wait: one per person and workspace.
  await openGadgetInvite(deps(), f.owner.id, f.org.id, home);
  expect(await f.db.select().from(schema.gadgetInvites)).toHaveLength(1);

  const started = await startGadgetPairing(deps(), GADGET, home);
  const asked = () =>
    f.db.select().from(schema.notifications).where(eq(schema.notifications.kind, "gadget_pair_request"));
  expect(await asked()).toHaveLength(0);
  expect(await askGadgetPairing(deps(), started.deviceCode, home)).toEqual({ asked: f.owner.name.split(" ")[0] ?? "" });
  // Asking again names the same person and notifies nobody new.
  expect(await askGadgetPairing(deps(), started.deviceCode, home)).toEqual({ asked: f.owner.name.split(" ")[0] ?? "" });
  const [notice] = await asked();
  if (!notice) throw new Error("no notification for the person waiting");
  expect(await asked()).toHaveLength(1);
  expect(notice).toMatchObject({ userId: f.owner.id, orgId: f.org.id, waiting: true, doneAt: null });
  expect((notice.latest as { title?: string }).title?.replace("·", "")).toBe(started.userCode);

  // The confirm window names the workspace to that person only; nobody else can accept it.
  expect((await getGadgetPairing(deps(), started.userCode, f.owner.id)).invitedOrgId).toBe(f.org.id);
  const other = await addMember(f.db, f.org.id, "member", "bia");
  expect((await getGadgetPairing(deps(), started.userCode, other.id)).invitedOrgId).toBeNull();
  await expect(confirmGadgetPairing(deps(), other.id, f.org.id, started.userCode)).rejects.toBeInstanceOf(
    ForbiddenError,
  );

  const gadget = await confirmGadgetPairing(deps(), f.owner.id, f.org.id, started.userCode, "  Charm da cozinha\n");
  expect(gadget.name).toBe("Charm da cozinha");
  expect((await asked())[0]?.doneAt).not.toBeNull();

  // Once: a second Charm on that network finds nobody waiting until the window opens again.
  const next = await startGadgetPairing(deps(), GADGET, home);
  expect(await askGadgetPairing(deps(), next.deviceCode, home)).toEqual({ asked: null });
});

test("ask to connect from another network asks nobody: the code is typed, and any name or none", async () => {
  f = await setup({ rightHand: true });
  await openGadgetInvite(deps(), f.owner.id, f.org.id, "203.0.113.41");
  const started = await startGadgetPairing(deps(), GADGET, "198.51.100.7");
  expect(await askGadgetPairing(deps(), started.deviceCode, "198.51.100.7")).toEqual({ asked: null });
  expect(await f.db.select().from(schema.notifications)).toHaveLength(0);
  // Typed in the window, like a TV's code: no name is "Charm".
  const typed = await confirmGadgetPairing(deps(), f.owner.id, f.org.id, started.userCode.toLowerCase());
  expect(typed.name).toBe("Charm");
  // An answered or unknown code asks nothing: the Charm takes a new one.
  expect(await askGadgetPairing(deps(), started.deviceCode, "198.51.100.7")).toBeNull();
  expect(await askGadgetPairing(deps(), "nope", "198.51.100.7")).toBeNull();
});

test("a request ends with its code: refused, or never answered; a wait runs out", async () => {
  f = await setup({ rightHand: true });
  const home = "203.0.113.42";
  await openGadgetInvite(deps(), f.owner.id, f.org.id, home);
  const denied = await startGadgetPairing(deps(), GADGET, home);
  await askGadgetPairing(deps(), denied.deviceCode, home);
  await denyGadgetPairing(deps(), f.owner.id, denied.userCode);
  await openGadgetInvite(deps(), f.owner.id, f.org.id, home);
  const expired = await startGadgetPairing(deps(), GADGET, home);
  await askGadgetPairing(deps(), expired.deviceCode, home);
  const later = new Date(Date.now() + 11 * 60_000);
  expect(await pollGadgetPairing({ ...deps(), now: () => later }, expired.deviceCode)).toEqual({
    ok: false,
    error: "expired_token",
  });
  const rows = await f.db
    .select()
    .from(schema.notifications)
    .where(eq(schema.notifications.kind, "gadget_pair_request"));
  expect(rows).toHaveLength(2);
  expect(rows.every((r) => r.doneAt !== null)).toBe(true);

  // A window opened over 30 minutes ago waits no more.
  await openGadgetInvite(deps(), f.owner.id, f.org.id, home);
  const late = new Date(Date.now() + 31 * 60_000);
  const old = await startGadgetPairing({ ...deps(), now: () => late }, GADGET, home);
  expect(await askGadgetPairing({ ...deps(), now: () => late }, old.deviceCode, home)).toEqual({ asked: null });
});

test("an IPv6 home is one network: the window and the Charm match by its /64, whatever address each picked", async () => {
  expect(publicNetworkOf("2001:db8:5b:81ef:9801:6899:903:971d")).toBe("2001:db8:5b:81ef::/64");
  expect(publicNetworkOf("2001:0db8:005b:81ef::1")).toBe("2001:db8:5b:81ef::/64");
  expect(publicNetworkOf("[2001:db8::1]")).toBe("2001:db8:0:0::/64");
  expect(publicNetworkOf("::ffff:203.0.113.9")).toBe("203.0.113.9");
  expect(publicNetworkOf("203.0.113.9")).toBe("203.0.113.9");

  f = await setup({ rightHand: true });
  await openGadgetInvite(deps(), f.owner.id, f.org.id, "2001:db8:5b:81ef:9801:6899:903:971d");
  const started = await startGadgetPairing(deps(), GADGET, "203.0.113.60");
  // Over IPv4 the home looks like another internet; over its own IPv6 address it is the same one.
  expect(await askGadgetPairing(deps(), started.deviceCode, "203.0.113.60")).toEqual({ asked: null });
  expect(await askGadgetPairing(deps(), started.deviceCode, "2001:db8:5b:81ef:1a2b:3c4d:5e6f:7")).toEqual({
    asked: f.owner.name.split(" ")[0] ?? "",
  });
  // Another IPv6 network reaches nobody.
  await openGadgetInvite(deps(), f.owner.id, f.org.id, "2001:db8:5b:81ef::99");
  const other = await startGadgetPairing(deps(), GADGET, "203.0.113.60");
  expect(await askGadgetPairing(deps(), other.deviceCode, "2001:db8:5b:8200::1")).toEqual({ asked: null });
});

test("a request whose Charm moved on to a newer code stops waiting when the person looks", async () => {
  f = await setup({ rightHand: true });
  const home = "203.0.113.43";
  await openGadgetInvite(deps(), f.owner.id, f.org.id, home);
  const first = await startGadgetPairing(deps(), GADGET, home);
  await askGadgetPairing(deps(), first.deviceCode, home);
  const waiting = () =>
    f.db.select().from(schema.notifications).where(eq(schema.notifications.kind, "gadget_pair_request"));
  expect((await waiting())[0]?.doneAt).toBeNull();
  // The Charm restarted and took another code: the first one never polls again. Later, its request is gone.
  const later = { ...deps(), now: () => new Date(Date.now() + 11 * 60_000) };
  await expect(getGadgetPairing(later, first.userCode, f.owner.id)).rejects.toBeInstanceOf(NotFoundError);
  expect((await waiting())[0]?.doneAt).not.toBeNull();

  // Opening Connect a Charm again does the same for any request left behind.
  await openGadgetInvite(deps(), f.owner.id, f.org.id, home);
  const second = await startGadgetPairing(deps(), GADGET, home);
  await askGadgetPairing(deps(), second.deviceCode, home);
  await openGadgetInvite(later, f.owner.id, f.org.id, home);
  expect((await waiting()).every((n) => n.doneAt !== null)).toBe(true);
});

test("Encontrar dispositivo: only one's own connected gadget whose firmware knows it, followed until it stops", async () => {
  f = await setup({ rightHand: true });
  const started = await startGadgetPairing(deps(), GADGET, "203.0.113.33");
  const gadget = await confirmGadgetPairing(deps(), f.owner.id, f.org.id, started.userCode);
  const sent: Record<string, unknown>[] = [];
  f.pubsub.subscribe(GADGET_CONTROL_TOPIC, (event) => void sent.push(event));
  const find = () => requestGadgetFind(deps(), f.owner.id, f.org.id, gadget.id);

  // Never heard from: not connected, nothing is sent.
  await expect(find()).rejects.toMatchObject({ code: "gadget.offline" });
  // Someone else's gadget is not found, and cannot be stopped either.
  await touchGadget(f.db, gadget.id, {});
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await expect(requestGadgetFind(deps(), bia.id, f.org.id, gadget.id)).rejects.toBeInstanceOf(NotFoundError);
  await expect(stopGadgetFind(deps(), bia.id, f.org.id, gadget.id)).rejects.toBeInstanceOf(NotFoundError);

  // Connected, but its firmware never said it knows the frame: the person is told to update.
  noteGadgetFeatures(gadget.id, []);
  await expect(find()).rejects.toMatchObject({ code: "gadget.find_unsupported" });
  let [view] = await listGadgets(f.db, f.owner.id, f.org.id);
  expect(view).toMatchObject({ canFind: false, find: null });
  await Bun.sleep(10);
  expect(sent).toEqual([]);

  noteGadgetFeatures(gadget.id, ["find"]);
  await find();
  await Bun.sleep(10);
  expect(sent).toEqual([
    { type: "gadget.find", gadgetId: gadget.id, who: expect.any(String), seconds: GADGET_FIND_SECONDS },
  ]);
  [view] = await listGadgets(f.db, f.owner.id, f.org.id);
  expect(view).toMatchObject({ canFind: true, find: { state: "asked" } });

  // The gadget says it is sounding, then stops by itself (a touch, a button, its time limit).
  noteGadgetFind(gadget.id, "ringing");
  [view] = await listGadgets(f.db, f.owner.id, f.org.id);
  expect(view?.find?.state).toBe("ringing");
  noteGadgetFind(gadget.id, "stopped");
  [view] = await listGadgets(f.db, f.owner.id, f.org.id);
  expect(view?.find).toBeNull();

  // "Parar" in the app: the state ends and the stop goes to the socket, even if the gadget dropped meanwhile.
  await find();
  await stopGadgetFind(deps(), f.owner.id, f.org.id, gadget.id);
  await Bun.sleep(10);
  expect(sent.at(-1)).toEqual({ type: "gadget.find.stop", gadgetId: gadget.id });
  [view] = await listGadgets(f.db, f.owner.id, f.org.id);
  expect(view?.find).toBeNull();

  // A find the gadget never reported over is not kept for ever.
  await find();
  const [row] = await f.db.select().from(schema.gadgets).where(eq(schema.gadgets.id, gadget.id));
  const late = new Date(Date.now() + (GADGET_FIND_SECONDS + 60) * 1000);
  expect(row && gadgetView(row, late).find).toBeNull();

  const audit = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.targetId, gadget.id));
  expect(
    audit
      .map((a) => a.action)
      .filter((a) => a.startsWith("gadget.find"))
      .sort(),
  ).toEqual(["gadget.find_requested", "gadget.find_requested", "gadget.find_requested", "gadget.find_stopped"]);
});
