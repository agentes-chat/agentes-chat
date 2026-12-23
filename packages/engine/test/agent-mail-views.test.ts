import { afterEach, describe, expect, test } from "bun:test";
import { createFakeMillionSend } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import {
  type Agent,
  addressForNewAgent,
  createAgent,
  currentAddress,
  EMAIL_THREADS_PAGE,
  getAgentEmail,
  getWorkspaceEmail,
  listAgentEmail,
  listMemberships,
  operatorOrg,
  readAgentEmailThread,
  setAgentEditors,
  setAgentMailServer,
  updateAgentEmail,
  updateWorkspaceEmail,
} from "../src";
import { addMember, addUser, type Fixture, setup } from "./fixtures";

/** What people see and set of the agents' own email (ADR 0333), and who may. */

let f: Fixture;
afterEach(async () => {
  setAgentMailServer(null);
  await f?.close();
});

const { agentAddresses, agentMailItems, agentMailThreads, agentRuns, approvals, auditLog } = schema;
type Item = Partial<typeof agentMailItems.$inferInsert> & Pick<typeof agentMailItems.$inferInsert, "direction">;

async function world() {
  f = await setup();
  setAgentMailServer(createFakeMillionSend({ domain: "agents.example.com" }).mail);
  await addressForNewAgent(f.db, f.agent);
}
const make = (name: string, more: { ownerUserId?: string; email?: boolean } = {}) =>
  createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name, handle: name.toLowerCase(), ...more },
    { model: "claude-sonnet-5-5" },
  );

let minute = 0;
/** One conversation of the agent's: its emails a minute apart, the last one its newest. */
async function thread(agent: Pick<Agent, "id">, subject: string, items: Item[], who = "rui@example.com") {
  const own = await currentAddress(f.db, agent.id);
  if (!own) throw new Error("no address");
  const of = { orgId: f.org.id, agentId: agent.id, addressId: own.id };
  const at = () => new Date(Date.UTC(2026, 0, 5) + ++minute * 60_000);
  const rows = items.map((i) => ({ at: at(), subject, text: "Hello", ...i }));
  const [row] = await f.db
    .insert(agentMailThreads)
    .values({
      ...of,
      providerThreadId: crypto.randomUUID(),
      subject,
      counterpart: who,
      counterpartName: "Rui",
      participants: [who],
      outsider: true,
      lastAt: rows.at(-1)?.at ?? at(),
    })
    .returning();
  if (!row) throw new Error("no thread");
  await f.db
    .insert(agentMailItems)
    .values(
      rows.map((r) => ({ ...of, state: r.direction === "in" ? "received" : "sent", ...r, threadId: row.id }) as never),
    );
  return row.id;
}

async function run(agentId: string, status: "waiting_approval" | "failed") {
  const [row] = await f.db
    .insert(agentRuns)
    .values({
      orgId: f.org.id,
      agentId,
      channelId: f.general.id,
      threadRootId: crypto.randomUUID(),
      triggerMessageId: crypto.randomUUID(),
      trigger: "mention",
      hop: 0,
      status,
    })
    .returning();
  if (!row) throw new Error("no run");
  return row;
}
const asking = async (r: Awaited<ReturnType<typeof run>>, status: "pending" | "approved" = "pending") => {
  const [row] = await f.db
    .insert(approvals)
    .values({
      orgId: r.orgId,
      agentId: r.agentId,
      runId: r.id,
      channelId: r.channelId,
      threadRootId: r.threadRootId,
      toolUseId: crypto.randomUUID(),
      tool: "send_email",
      scope: "email",
      params: {},
      actionHash: "hash",
      title: "Send an email",
      expiresAt: new Date(Date.now() + 3_600_000),
      status,
      ...(status === "approved" ? { decidedByUserId: f.owner.id } : {}),
    } as never)
    .returning();
  if (!row) throw new Error("no approval");
  return row;
};
const states = (page: Awaited<ReturnType<typeof listAgentEmail>>) =>
  Object.fromEntries(page.threads.map((t) => [t.subject, [t.state, t.reason]]));

describe("an agent's email", () => {
  test("its conversations, the newest first, each with what it needs from a person", async () => {
    await world();
    const agent = f.agent;
    await thread(agent, "Answered", [{ direction: "in" }, { direction: "out", text: "Sure,\n\nhere it is." }]);
    await thread(agent, "Nobody allowed", [{ direction: "in", reason: "not_allowed" }]);
    await thread(agent, "Run failed", [{ direction: "in", runId: (await run(agent.id, "failed")).id }]);
    await thread(agent, "Bounced", [{ direction: "in" }, { direction: "out", state: "bounced" }]);
    await thread(agent, "Spam", [{ direction: "in", state: "held", reason: "spam", text: "Buy now" }]);
    const parked = await run(agent.id, "waiting_approval");
    await asking(parked);
    await thread(agent, "Needs a yes", [
      { direction: "in", runId: parked.id, attachments: [{ id: "a", name: "plan.pdf", size: 10 }] as never },
    ]);

    const page = await listAgentEmail(f.db, f.owner.id, f.org.id, agent.id);
    expect(states(page)).toEqual({
      "Needs a yes": ["waiting", null],
      Spam: ["held", "spam"],
      Bounced: ["failed", "bounced"],
      "Run failed": ["not_answered", "run_failed"],
      "Nobody allowed": ["not_answered", "not_allowed"],
      Answered: [null, null],
    });
    expect(page.threads.map((t) => t.subject)[0]).toBe("Needs a yes");
    expect(page.threads[0]).toMatchObject({ name: "Rui", address: "rui@example.com", files: 1, lastIsOurs: false });
    // The last email's start, on one line; nothing of one set aside.
    expect(page.threads.find((t) => t.subject === "Answered")).toMatchObject({
      snippet: "Sure, here it is.",
      lastIsOurs: true,
    });
    expect(page.threads.find((t) => t.subject === "Spam")?.snippet).toBe("");
    expect(page.counts).toEqual({ waiting: 1, held: 1 });

    const waiting = await listAgentEmail(f.db, f.owner.id, f.org.id, agent.id, { filter: "waiting" });
    expect(waiting.threads.map((t) => t.subject)).toEqual(["Needs a yes"]);
    const held = await listAgentEmail(f.db, f.owner.id, f.org.id, agent.id, { filter: "held" });
    expect(held.threads.map((t) => t.subject)).toEqual(["Spam"]);
    expect(held.counts).toEqual({ waiting: 1, held: 1 });
  });

  test("a page at a time, and a search in names, addresses, subjects and texts, its wildcards plain", async () => {
    await world();
    for (let n = 0; n <= EMAIL_THREADS_PAGE; n++) await thread(f.agent, `Note ${n}`, [{ direction: "in" }]);
    await thread(f.agent, "Invoice", [{ direction: "in", text: "The 50% discount" }], "bia@shop.example");
    const list = (query: Parameters<typeof listAgentEmail>[4]) =>
      listAgentEmail(f.db, f.owner.id, f.org.id, f.agent.id, query);
    const first = await list({});
    expect(first.threads).toHaveLength(EMAIL_THREADS_PAGE);
    const second = await list({ cursor: first.nextCursor ?? "" });
    expect(second.threads.map((t) => t.subject)).toEqual(["Note 1", "Note 0"]);
    expect(second.nextCursor).toBeNull();
    for (const q of ["invoice", "50%", "bia@shop"])
      expect((await list({ q })).threads.map((t) => t.subject)).toEqual(["Invoice"]);
    expect((await list({ q: "5_%" })).threads).toEqual([]);
  });

  test("one conversation: the oldest first, a held email's text left out, and who let each one go", async () => {
    await world();
    const yes = await asking(await run(f.agent.id, "waiting_approval"), "approved");
    const id = await thread(f.agent, "Order", [
      { direction: "in", fromAddress: "rui@example.com", toAddresses: ["dev@acme.agents.example.com"] },
      { direction: "out", state: "delivered", text: "On its way" },
      { direction: "out", state: "sent", approvalId: yes.id },
      {
        direction: "in",
        state: "held",
        reason: "malware",
        text: "Open this",
        attachments: [{ name: "x", size: 1 }] as never,
      },
    ]);
    const { subject, items } = await readAgentEmailThread(f.db, f.owner.id, f.org.id, f.agent.id, id);
    expect(subject).toBe("Order");
    expect(items.map((i) => [i.state, i.text, i.sentBy])).toEqual([
      ["received", "Hello", null],
      ["delivered", "On its way", "itself"],
      ["sent", "Hello", { userId: f.owner.id }],
      ["held", null, null],
    ]);
    expect(items[3]).toMatchObject({ reason: "malware", attachments: [] });
    // Another agent's conversation is not this one's.
    const other = await make("Ada");
    await expect(readAgentEmailThread(f.db, f.owner.id, f.org.id, other.id, id)).rejects.toMatchObject({
      code: "agent_mail.thread_not_found",
    });
  });

  test("only who edits the agent reads or sets it: its owner, its editors, who manages it", async () => {
    await world();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const id = await thread(f.agent, "Order", [{ direction: "in" }]);
    const reads = (who: string) => [
      () => listAgentEmail(f.db, who, f.org.id, f.agent.id),
      () => readAgentEmailThread(f.db, who, f.org.id, f.agent.id, id),
      () => getAgentEmail(f.db, who, f.org.id, f.agent.id),
      () => updateAgentEmail(f.db, who, f.org.id, f.agent.id, { writers: "team" }),
    ];
    for (const read of reads(bia.id)) await expect(read()).rejects.toMatchObject({ code: "agent_mail.not_allowed" });
    await expect(getWorkspaceEmail(f.db, bia.id, f.org.id)).rejects.toThrow();
    await expect(updateWorkspaceEmail(f.db, bia.id, f.org.id, { newAgents: false })).rejects.toThrow();
    // Someone of another workspace learns nothing, not even that the agent is there.
    const stranger = await addUser(f.db, "stranger");
    for (const read of reads(stranger.id))
      await expect(read()).rejects.not.toMatchObject({ code: "agent_mail.not_allowed" });

    await setAgentEditors(f.db, f.owner.id, f.org.id, f.agent.id, { userIds: [bia.id], roleIds: [] });
    for (const read of reads(bia.id)) await read();
    const mine = await make("Ada", { ownerUserId: bia.id });
    expect((await getAgentEmail(f.db, bia.id, f.org.id, mine.id)).address).toBe("ada@acme.agents.example.com");
  });
});

describe("its settings", () => {
  test("the switch and who may write hold for every address it has, and what is left out stays", async () => {
    await world();
    const agent = await make("Ada");
    // One it no longer writes from, and still receives at.
    await f.db.insert(agentAddresses).values({
      orgId: f.org.id,
      agentId: agent.id,
      address: "nina@acme.agents.example.com",
      isCurrent: false,
      state: "ready",
      inboxId: "inbox-old",
    });
    const rows = () => f.db.select().from(agentAddresses).where(eq(agentAddresses.agentId, agent.id));
    expect((await rows()).map((r) => r.address).sort()).toEqual([
      "ada@acme.agents.example.com",
      "nina@acme.agents.example.com",
    ]);
    const saved = await updateAgentEmail(f.db, f.owner.id, f.org.id, agent.id, {
      writers: "list",
      writerRules: ["Rui@Example.com ", "@shop.example", "rui@example.com"],
    });
    expect(saved).toMatchObject({
      address: "ada@acme.agents.example.com",
      enabled: true,
      writers: "list",
      writerRules: ["rui@example.com", "@shop.example"],
    });
    const off = await updateAgentEmail(f.db, f.owner.id, f.org.id, agent.id, { enabled: false });
    expect(off).toMatchObject({ state: "off", writers: "list" });
    for (const r of await rows())
      expect(r).toMatchObject({ enabled: false, writers: "list", writerRules: ["rui@example.com", "@shop.example"] });
    const from = Date.now();
    await updateAgentEmail(f.db, f.owner.id, f.org.id, agent.id, { enabled: true });
    // On again from now: what came while it was off stays out, at the old address too.
    for (const r of await rows()) {
      expect(r.enabled).toBe(true);
      expect(r.receivesFrom?.getTime()).toBeGreaterThanOrEqual(from - 1_000);
    }
    const audits = await f.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.orgId, f.org.id), eq(auditLog.action, "agent.email_changed")));
    expect(audits).toHaveLength(3);
  });

  test("an agent the sweep has not reached yet reads as on its way, or off where new agents get none", async () => {
    await world();
    await f.db.delete(agentAddresses);
    const read = () => getAgentEmail(f.db, f.owner.id, f.org.id, f.agent.id);
    expect(await read()).toMatchObject({ address: null, enabled: true, state: "creating" });
    await updateWorkspaceEmail(f.db, f.owner.id, f.org.id, { newAgents: false });
    expect(await read()).toMatchObject({ address: null, enabled: false, state: "off" });
    // Who may write is kept on the address it would have got.
    const saved = await updateAgentEmail(f.db, f.owner.id, f.org.id, f.agent.id, { writers: "team" });
    expect(saved).toMatchObject({ enabled: false, writers: "team" });
    expect(saved.address).toEndWith("@acme.agents.example.com");
  });

  test("an entry that is neither an address nor a domain saves nothing", async () => {
    await world();
    await expect(
      updateAgentEmail(f.db, f.owner.id, f.org.id, f.agent.id, {
        enabled: false,
        writers: "list",
        writerRules: ["rui@example.com", "everyone"],
      }),
    ).rejects.toMatchObject({ code: "agent_mail.rule", params: { entry: "everyone" } });
    expect(await getAgentEmail(f.db, f.owner.id, f.org.id, f.agent.id)).toMatchObject({
      enabled: true,
      writers: "anyone",
      writerRules: [],
    });
  });

  test("the workspace: whether new agents get one, and many switches at once", async () => {
    await world();
    const ada = await make("Ada");
    const bob = await make("Bob", { email: false });
    const start = await getWorkspaceEmail(f.db, f.owner.id, f.org.id);
    expect(start).toMatchObject({
      domain: "agents.example.com",
      suffix: "@acme.agents.example.com",
      newAgents: true,
    });
    expect(start.agents.find((a) => a.agentId === bob.id)).toMatchObject({ enabled: false, state: "off" });
    // Only what moved is what Undo puts back.
    const off = await updateWorkspaceEmail(f.db, f.owner.id, f.org.id, {
      newAgents: false,
      agentIds: [ada.id, bob.id],
      enabled: false,
    });
    expect(off.changed).toEqual([ada.id]);
    expect(off.newAgents).toBe(false);
    expect((await getAgentEmail(f.db, f.owner.id, f.org.id, (await make("Cida")).id)).enabled).toBe(false);
    const on = await updateWorkspaceEmail(f.db, f.owner.id, f.org.id, { agentIds: "all", enabled: true });
    expect(on.agents.every((a) => a.enabled)).toBe(true);
    await expect(updateWorkspaceEmail(f.db, f.owner.id, f.org.id, { enabled: true })).rejects.toThrow("go together");
    await expect(
      updateWorkspaceEmail(f.db, f.owner.id, f.org.id, { agentIds: [crypto.randomUUID()], enabled: true }),
    ).rejects.toThrow("Agent not found");
  });
});

test("where agents have no email, every read refuses with one code and nothing names it", async () => {
  f = await setup();
  const [who, org, agent] = [f.owner.id, f.org.id, f.agent.id];
  for (const read of [
    () => listAgentEmail(f.db, who, org, agent),
    () => readAgentEmailThread(f.db, who, org, agent, crypto.randomUUID()),
    () => getAgentEmail(f.db, who, org, agent),
    () => updateAgentEmail(f.db, who, org, agent, { enabled: true }),
    () => getWorkspaceEmail(f.db, who, org),
    () => updateWorkspaceEmail(f.db, who, org, { newAgents: false }),
  ])
    await expect(read()).rejects.toMatchObject({ code: "agent_mail.off" });
  expect((await listMemberships(f.db, who))[0]).not.toHaveProperty("agentMail");
  expect((await operatorOrg(f.db, org))?.agentMail).toBeNull();
});

test("the operator reads counts by state, of the last days, and no address", async () => {
  await world();
  await make("Bob", { email: false });
  const now = { at: new Date() };
  await thread(f.agent, "Order", [
    { direction: "in", ...now },
    { direction: "in", state: "held", ...now },
    { direction: "out", state: "delivered", ...now },
    { direction: "out", state: "bounced", ...now },
    { direction: "out", state: "complained", ...now },
    { direction: "out", state: "failed", ...now },
  ]);
  await thread(f.agent, "Long ago", [{ direction: "out", state: "bounced", at: new Date("2020-01-01") }]);
  const read = (await operatorOrg(f.db, f.org.id))?.agentMail;
  expect(read?.addresses).toEqual({ on: 0, off: 1, creating: 1, failed: 0 });
  expect(read?.emails).toEqual({ received: 2, held: 1, sent: 3, bounced: 1, complained: 1 });
  expect(JSON.stringify(read)).not.toContain("@");
});
