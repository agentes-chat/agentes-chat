import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION, type MaestriReply, type ServerFrame } from "@agenteschat/adapters";
import { and, eq, schema, sql } from "@agenteschat/db";
import { maestriSession } from "../runner/maestri-session";
import { browser, createTestServer, joinByInvitation, pairComputer, seedOrg, signUp, type TestServer } from "./harness";
import { info, uuid, wire, workspace } from "./runner/maestri-wire-fixture";

let t: TestServer;
afterEach(() => t.close());
const device = {
  hostname: "studio",
  os: "darwin",
  arch: "arm64",
  version: "0.9.0",
  workspace: "/work",
  exec: true,
};
const code = "450210";
const pairing = { port: 7434, code };
type Call = Extract<ServerFrame, { type: "request"; op: "maestri" }>;

// Real server, device channel, approvals, chat, jobs and runner session logic.
// Script the model, the one-time code exchange and Wire's HTTPS responses.
async function setup(protocol: number = MACHINE_PROTOCOL_VERSION) {
  const computer = { ...device, protocol };
  const actions: { name: string; input: Record<string, string> }[] = [];
  let listed = false;
  let lastPrompt = "";
  t = await createTestServer({
    env: { ALLOW_SIGNUP: "true" },
    reply(req) {
      lastPrompt = JSON.stringify(req.messages);
      listed = !!req.tools?.some((tool) => tool.name.startsWith("start_coding_task__maestri_"));
      const action = actions[0];
      const tool = action && req.tools?.find((t) => t.name.startsWith(`${action.name}__maestri_`));
      if (!tool) return { chunks: ["Okay."] };
      actions.shift();
      return { chunks: [], toolUses: [{ name: tool.name, input: action.input }] };
    },
  });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId, agentId } = await seedOrg(owner);
  const base = `/api/app/organizations/${orgId}`;
  const api = (path: string, init?: Parameters<typeof owner>[1]) => owner(base + path, init);
  const { machineId, token } = await pairComputer(t, api, computer, { name: "Studio" });
  expect((await api(`/agents/${agentId}/computer/target`, { method: "PUT", json: { machineId } })).status).toBe(200);
  const hub = t.engine.machineHub;
  const w = wire();
  const calls: Call[] = [];
  let pairingId: string | undefined;
  const remote = { online: true, revoked: false };
  const reply = (frame: unknown) => hub.message(conn, JSON.stringify(frame));
  const handle = async (frame: Call): Promise<MaestriReply> => {
    calls.push(frame);
    const a = frame.action;
    if (a.kind === "pair") {
      if (a.code !== code) return { ok: false, reason: "invalid_code" };
      pairingId = frame.pairingId;
      return { ok: true };
    }
    if (pairingId !== frame.pairingId) return { ok: false, reason: "revoked" };
    if (a.kind === "forget") {
      pairingId = undefined;
      return { ok: true };
    }
    if (remote.revoked) return { ok: false, reason: "revoked" };
    if (!remote.online) return { ok: false, reason: "unavailable" };
    if (frame.agent?.id !== agentId) throw new Error("Missing agent scope");
    return maestriSession(a, w.call, info);
  };
  const conn = hub.open({
    send(text: string) {
      const frame = JSON.parse(text) as ServerFrame;
      if (frame.type !== "request") return;
      setTimeout(async () => {
        const data = frame.op === "maestri" ? await handle(frame).catch(() => ({ ok: false, reason: "failed" })) : {};
        await reply({ type: "result", id: frame.id, ok: true, data });
      }, 1);
    },
    close() {},
  });
  await reply({ type: "hello", token, ...computer });
  const chat = async (body: string, threadId?: string) => {
    expect((await api(`/channels/${channelId}/messages`, { json: { body, threadId } })).status).toBe(201);
    await t.drain();
    expect(actions).toHaveLength(0);
  };
  const connect = async (peer?: { host: string; securityKey: string }) => {
    const paired = await api("/maestri", { json: { machineId, ...pairing, ...peer } });
    if (paired.status !== 204) throw new Error(`Pairing failed ${paired.status} ${await paired.text()}`);
    const result = await (await api("/maestri")).json();
    expect(result).toEqual({
      computers: [{ id: machineId, label: "Studio" }],
      links: [{ id: pairingId, machineId, label: "Studio" }],
    });
    if (!pairingId) throw new Error("Missing pairing id");
    return pairingId;
  };
  const poll = async () => {
    const jobs = schema.outbox;
    await t.db
      .update(jobs)
      .set({ nextAttemptAt: new Date(0) })
      .where(and(eq(jobs.orgId, orgId), eq(jobs.kind, "coding.poll")));
    await t.drain();
  };
  return {
    base,
    api,
    owner,
    orgId,
    channelId,
    machineId,
    actions,
    chat,
    calls,
    connect,
    remote,
    w,
    poll,
    listed: () => listed,
    lastPrompt: () => lastPrompt,
    settings: `/agents/${agentId}/coding`,
  };
}

test("Maestri Wire from chat: pair on a computer, choose a workspace, answer, reconnect, receive a PR and stop a follow-up", async () => {
  const { api, channelId, machineId, actions, connect, w, poll, chat, listed, settings, remote, calls } = await setup();
  await chat("@dev use o Maestri para conferir as opções");
  expect(listed()).toBe(false);
  const id = await connect();
  expect(id).not.toBe(machineId);
  expect(await (await api(settings)).json()).toMatchObject({
    provider: null,
    pairings: [{ provider: "maestri", id, label: "Studio" }],
  });
  const target = { provider: "maestri", connectionId: id };
  const projects = await api(`${settings}/projects`, { json: target });
  expect(await projects.json()).toEqual({ projects: [{ id: workspace, name: "Shop" }] });
  actions.push(
    { name: "coding_projects", input: { project: "Shop" } },
    {
      name: "start_coding_task",
      input: {
        title: "Fix cart",
        message: "Vou conferir o total do carrinho.",
        prompt: "Check cart totals.",
        project: "Shop",
        project_id: workspace,
      },
    },
  );
  await chat("@dev use o Maestri no projeto Shop para corrigir o carrinho.");
  expect(listed()).toBe(true);
  expect(w.prompts()).toHaveLength(1);
  const [terminal] = w.terminals.values();
  if (!terminal) throw new Error("Missing Maestri terminal");
  const listing = (await (await api(`/channels/${channelId}/coding-tasks`)).json()) as {
    tasks: { id: string; threadId: string }[];
  };
  expect(listing.tasks).toHaveLength(1);
  const task = listing.tasks[0];
  if (!task?.threadId) throw new Error("Missing thread");
  const path = `/coding-tasks/${task.id}`;
  const current = async () => (await api(path)).json();
  expect(await current()).toMatchObject({
    state: "working",
    targetLabel: "Studio",
    provider: "maestri",
    project: "Shop",
    canControl: true,
  });
  const question = "Test guest checkout too?";
  terminal.chat.entries.push({
    id: uuid(),
    role: "agent",
    kind: "final",
    text: question,
    question: { prompt: question, options: [{ label: "Yes" }, { label: "No" }] },
  });
  terminal.chat.status = "needsAttention";
  await poll();
  expect(await current()).toMatchObject({ state: "waiting", waitingFor: "answer", text: question });
  actions.push({ name: "send_coding_message", input: { task_id: task.id, prompt: "Yes, test it." } });
  await chat("@dev sim, testa também.", task.threadId);
  expect(w.prompts().map((x) => x.body?.text)).toEqual(["Check cart totals.", "Yes, test it."]);
  remote.online = false;
  await poll();
  expect(await current()).toMatchObject({ state: "disconnected" });
  remote.online = true;
  const pr = "https://github.com/example/shop/pull/15";
  terminal.chat.entries.push({ id: uuid(), role: "agent", kind: "final", text: `Fixed. ${pr}` });
  terminal.chat.status = "idle";
  await poll();
  expect(await current()).toMatchObject({ state: "completed", prUrl: pr });
  const history = await (await api(`/channels/${channelId}/messages?threadId=${task.threadId}`)).text();
  expect(history).toContain(question);
  expect(history).toContain(pr);
  expect(history).not.toContain(terminal.chat.conversationId);
  expect(history).not.toContain("/dev/shop");
  expect(history).not.toContain("unrelated terminal");
  expect(w.prompts()).toHaveLength(2);
  expect((await api(path, { json: { action: "send", prompt: "Test Safari." } })).status).toBe(200);
  expect((await api(path, { json: { action: "stop" } })).status).toBe(200);
  expect(await current()).toMatchObject({ state: "stopped" });
  expect(w.terminals.size).toBe(1);
  expect((await api(settings, { method: "PUT", json: { ...target, projectId: workspace } })).status).toBe(200);
  expect((await api(`/maestri/${id}`, { method: "DELETE" })).status).toBe(204);
  expect(calls.at(-1)?.action.kind).toBe("forget");
  expect(await (await api(settings)).json()).toMatchObject({ provider: null, projectId: null });
  const next = await connect();
  expect(next).not.toBe(id);
  const count = calls.length;
  expect(await current()).toMatchObject({ canControl: false });
  expect((await api(`${settings}/projects`, { json: target })).status).toBe(403);
  expect(calls).toHaveLength(count);
});

test("a verified Tailscale destination stays on the runner and a revoked token stops further calls", async () => {
  const { api, connect, calls, settings, remote } = await setup();
  const peer = { host: "100.67.8.90", securityKey: Array(32).fill("ab").join(":") };
  const id = await connect(peer);
  expect(calls[0]?.action).toMatchObject({ ...peer, kind: "pair" });
  const target = { provider: "maestri", connectionId: id };
  expect((await api(settings, { method: "PUT", json: { ...target, projectId: workspace } })).status).toBe(200);
  expect(calls[1]?.action).toEqual({ kind: "projects" });
  remote.revoked = true;
  expect((await api(`${settings}/projects`, { json: target })).status).toBe(400);
  expect(calls.at(-1)?.action).toEqual({ kind: "forget" });
  const count = calls.length;
  expect(await (await api("/maestri")).json()).toMatchObject({ links: [] });
  expect(await (await api(settings)).json()).toMatchObject({ provider: null });
  expect((await api(`${settings}/projects`, { json: target })).status).toBe(403);
  expect(calls).toHaveLength(count);
});

test("a saved pairing cannot launch a task when the person explicitly rules out that app", async () => {
  const { api, settings, channelId, actions, connect, calls, chat, lastPrompt } = await setup();
  const connectionId = await connect();
  const target = { provider: "maestri", connectionId, projectId: workspace };
  expect((await api(settings, { method: "PUT", json: target })).status).toBe(200);
  const count = calls.length;
  actions.push({
    name: "start_coding_task",
    input: { title: "Cart", prompt: "Fix cart totals.", project: "Shop", project_id: workspace },
  });
  await chat("@dev não use o Maestri para corrigir o carrinho.");
  expect(lastPrompt()).toContain("No task started");
  expect(calls).toHaveLength(count);
  expect(await (await api(`/channels/${channelId}/coding-tasks`)).json()).toMatchObject({ tasks: [] });
});

test("a missing coding preset gives setup guidance before opening a thread or creating a floor", async () => {
  const { api, channelId, actions, connect, w, chat, lastPrompt } = await setup();
  await connect();
  w.state.presets = [];
  actions.push({
    name: "start_coding_task",
    input: { title: "Cart", prompt: "Fix cart totals.", project: "Shop", project_id: workspace },
  });
  await chat("@dev use o Maestri no projeto Shop para corrigir o carrinho.");
  expect(lastPrompt()).toContain("default Quick Start preset");
  expect(w.calls.every((c) => c.method === "GET")).toBe(true);
  expect(await (await api(`/channels/${channelId}/coding-tasks`)).json()).toMatchObject({ tasks: [] });
});

test("a protocol 120 computer can connect but never receives a Maestri pairing code", async () => {
  const { api, calls, machineId } = await setup(120);
  const response = await api("/maestri", { json: { machineId, ...pairing } });
  expect(response.status).toBe(400);
  expect(await response.text()).toContain("maestri.unsupported");
  expect(calls).toHaveLength(0);
  expect(await (await api("/maestri")).json()).toMatchObject({ links: [] });
});

test("Maestri pairing is owner-only, single-use and scoped to the connected computer", async () => {
  const { api, settings, machineId, owner, base, orgId, calls, connect } = await setup();
  const other = await joinByInvitation(t, owner, orgId, "colleague@example.com", { role: "admin" });
  const json = { machineId, ...pairing };
  expect((await other(`${base}/maestri`, { json })).status).toBe(403);
  expect((await api("/maestri", { json: { ...json, host: "10.1.1.1", securityKey: "aa".repeat(32) } })).status).toBe(
    400,
  );
  expect((await api("/maestri", { json: { ...json, host: "100.70.0.1" } })).status).toBe(400);
  expect(
    (await api("/maestri", { json: { ...json, host: "100.100.100.200", securityKey: "aa".repeat(32) } })).status,
  ).toBe(400);
  expect(calls).toHaveLength(0);
  const bad = await api("/maestri", { json: { ...json, code: "000001" } });
  expect(bad.status).toBe(400);
  expect(await bad.text()).toContain("maestri.invalid_code");
  const id = await connect();
  expect((await api("/maestri", { json })).status).toBe(409);
  expect(await (await other(`${base}/maestri`)).json()).toEqual({ computers: [], links: [] });
  expect((await other(`${base}/maestri/${id}`, { method: "DELETE" })).status).toBe(404);
  expect((await api(`${settings}/projects`, { json: { provider: "maestri", connectionId: machineId } })).status).toBe(
    403,
  );
  expect(calls).toHaveLength(2);
  const link = await t.db.select().from(schema.codingConnections).where(eq(schema.codingConnections.orgId, orgId));
  expect(link).toMatchObject([{ id, machineId, orgId, provider: "maestri" }]);
  expect(Object.keys(link[0] ?? {}).sort()).toEqual([
    "createdAt",
    "id",
    "machineId",
    "orgId",
    "ownerUserId",
    "provider",
  ]);
});

test("a pairing for another app on the same computer cannot be used, listed or removed through Maestri", async () => {
  const { api, calls, connect, settings, machineId, orgId } = await setup();
  const [computer] = await t.db
    .select()
    .from(schema.machines)
    .where(and(eq(schema.machines.orgId, orgId), eq(schema.machines.id, machineId)));
  if (!computer?.pairedByUserId) throw new Error("Missing computer owner");
  const otherId = uuid();
  // Simulate a row for an app this build does not know. It must not become a candidate or block pairing.
  await t.db.execute(sql`insert into coding_connections (id, provider, org_id, machine_id, owner_user_id)
    values (${otherId}, 'another-app', ${orgId}, ${machineId}, ${computer.pairedByUserId})`);
  const id = await connect();
  expect(await (await api(settings)).json()).toMatchObject({
    pairings: [{ provider: "maestri", id, label: "Studio" }],
  });
  for (const target of [
    { provider: "maestri" },
    { provider: "maestri", connectionId: machineId },
    { provider: "maestri", connectionId: otherId },
    { provider: "orca", connectionId: id },
  ]) {
    expect((await api(`${settings}/projects`, { json: target })).status).toBe(target.connectionId ? 403 : 400);
  }
  expect((await api(`/maestri/${otherId}`, { method: "DELETE" })).status).toBe(404);
  expect(calls).toHaveLength(1);
  expect((await api(`/maestri/${id}`, { method: "DELETE" })).status).toBe(204);
  expect(calls.at(-1)).toMatchObject({ pairingId: id, action: { kind: "forget" } });
  const remaining = await t.db
    .select({ id: schema.codingConnections.id })
    .from(schema.codingConnections)
    .where(eq(schema.codingConnections.orgId, orgId));
  expect(remaining).toEqual([{ id: otherId }]);
});
