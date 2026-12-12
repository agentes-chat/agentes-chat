import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  type ApprovalsLevel,
  approvalView,
  grantScopes,
  insertMessage,
  type RoutineBrief,
  type ToolContext,
  type ToolDefinition,
  type ToolSource,
  updateAgent,
} from "../src";
import { readsOnlyAbout } from "../src/tools/about";
import { OUTSIDE_REFUSAL, outsideReadRefusal, WHY_REFUSAL } from "../src/tools/run-policy";
import { type Fixture, setup } from "./fixtures";

// A support agent answers whoever writes from outside the team: a chat desk's webhook, an email, an app's message.
// Whatever that text asks, it can't choose whose records the agent reads in an app that keeps other people's (a CRM):
// each such read waits for a person's yes, and at "never" it is refused. A server that holds such reads to their
// verified subject itself, an app the team's own work lives in, and a connection an admin opened read unasked. The
// team's own requests are untouched.

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const CRM = "00000000-0000-4000-8000-0000000000c1";
const DOCS = "00000000-0000-4000-8000-0000000000c2";
const ADMIN = "00000000-0000-4000-8000-0000000000c3";
const INBOX = "00000000-0000-4000-8000-0000000000c4";
const WHY = "The customer asked about their own order, and the CRM holds its status and the last note on it.";
const ran: string[] = [];

const readTool = (connectionId: string, name: string, flags: Partial<ToolDefinition> = {}): ToolDefinition => ({
  name,
  description: name,
  inputSchema: {
    type: "object",
    properties: { id: { type: "string" } },
    required: ["id"],
    additionalProperties: false,
  },
  scope: `custom:${connectionId}:read`,
  connectionId,
  connectorLabel: name.split("_")[0],
  ahead: true,
  ...flags,
  execute: async () => {
    ran.push(name);
    return { content: "done" };
  },
});

/** A CRM's read: other people's records. */
const CONTACT = readTool(CRM, "crm_get_contact", { people: true });
/** The team's docs: its own work. */
const PAGE = readTool(DOCS, "docs_read_page");
/** An operator's server that holds a fed call to its verified subject itself. */
const WORKSPACE = readTool(ADMIN, "admin_get_workspace", { people: true, scopesOutside: true, server: "vouched" });
/** The mailbox whose email started an email's run. */
const MAIL: ToolDefinition = {
  ...readTool(INBOX, "mail_support_read", { people: true }),
  inputSchema: {
    type: "object",
    properties: { id: { type: "string" }, user_id: { type: "string" }, label_ids: { type: "array" } },
    required: ["id"],
    additionalProperties: false,
  },
};
/** The CRM's search: by address, or by words. */
const SEARCH: ToolDefinition = {
  ...readTool(CRM, "crm_search_contacts", { people: true }),
  inputSchema: {
    type: "object",
    properties: { email: { type: "string" }, query: { type: "string" }, limit: { type: "integer" } },
    additionalProperties: false,
  },
};

const source: ToolSource = { name: "apps", tools: async () => [CONTACT, PAGE, WORKSPACE, MAIL, SEARCH] };

/** The email that started an email's run, and its sender as the provider verified them (`RoutineBrief.about`). */
const STARTED = "msg-00017";
const SENDER = "ana@example.com";

async function world(level: ApprovalsLevel) {
  ran.length = 0;
  f = await setup({ toolSources: [source] });
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "*" }]);
  if (level !== "risky") await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { approvalsLevel: level });
  const [routine] = await f.db
    .insert(schema.routines)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      name: "Support desk",
      prompt: "Answer the customer.",
      target: { type: "channel", channelId: f.general.id },
      triggerType: "event",
      access: "act",
      createdByUserId: f.owner.id,
      // A read listed as the routine's own action is still no job outside text may steer.
      ownActions: [CONTACT.name],
    })
    .returning();
  if (!routine) throw new Error("no routine");
  return routine.id;
}

type Fed = "webhook" | "inbound" | "trusted";

/** The routine's own run: fed by a desk's webhook call, by an email to `INBOX`, or by a hook marked as the team's. */
async function routineRun(routineId: string, fed: Fed): Promise<ToolContext> {
  const brief: RoutineBrief = {
    routineId,
    routineRunId: crypto.randomUUID(),
    name: "Support desk",
    creatorUserId: f.owner.id,
    deliverTo: { channelId: f.general.id, threadId: null },
    access: "act",
    report: "when_new",
    trigger: "event",
    ...(fed === "webhook" ? { webhook: true as const } : {}),
    ...(fed === "inbound" ? { inbound: true as const, about: [STARTED, SENDER] } : {}),
    dueAt: new Date().toISOString(),
  };
  const trigger = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "Support desk",
    meta: { routineBrief: brief, background: true },
  });
  return runOf(trigger.id, true);
}

/** A run an integration app's message started (ADR 0251). */
async function appRun(): Promise<ToolContext> {
  const appId = Bun.randomUUIDv7();
  const posted = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "app", appId },
    body: "Where is my order?",
    meta: { app: { id: appId, name: "Support bot", color: "graphite" }, readOutside: true },
  });
  return runOf(posted.id, false);
}

/** The workspace owner asks the agent in #general. */
async function ownerRun(): Promise<ToolContext> {
  const asked = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "Look that contact up, please.",
  });
  return runOf(asked.id, false);
}

async function runOf(triggerId: string, background: boolean): Promise<ToolContext> {
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: triggerId,
      triggerMessageId: triggerId,
      trigger: "mention",
      hop: 1,
      ...(background ? { background: true } : {}),
    })
    .returning();
  if (!run) throw new Error("no run");
  return {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run.id,
    channelId: f.general.id,
    threadRootId: triggerId,
    triggerMessageId: triggerId,
    ...(background ? { background: true } : {}),
  };
}

/** `ran`, `asked` (a card for a person) or the refusal's text: called as a model would, with a `why` once asked for. */
async function outcome(ctx: ToolContext, tool: ToolDefinition, input: Record<string, unknown> = { id: "1" }) {
  if (!f.tools) throw new Error("no tools");
  const call = async (given: Record<string, unknown>) => {
    const result = await f.tools?.invoke(ctx, {
      toolUseId: `tu_${crypto.randomUUID()}`,
      name: tool.name,
      input: given,
    });
    if (result?.type === "approval") return "asked";
    if (result?.type !== "result") return String(result?.type);
    return result.output.isError ? result.output.content : "ran";
  };
  const first = await call(input);
  return first === WHY_REFUSAL ? call({ ...input, why: WHY }) : first;
}

const everyRead = async (ctx: ToolContext) => ({
  contact: await outcome(ctx, CONTACT),
  page: await outcome(ctx, PAGE),
  workspace: await outcome(ctx, WORKSPACE),
});

describe("a run a customer's words feed reads other people's records only with a person's yes", () => {
  test("risky: the CRM waits for a person; the team's docs and a server that scopes itself run", async () => {
    const routineId = await world("risky");
    expect(await everyRead(await routineRun(routineId, "webhook"))).toEqual({
      contact: "asked",
      page: "ran",
      workspace: "ran",
    });
    // The card keeps nothing for good, and says why it asks.
    const [card] = await f.db.select().from(schema.approvals);
    if (!card) throw new Error("no card");
    expect(card.approveAlways).toBeNull();
    expect(card.origin).toMatchObject({ outsideOnce: "read", app: "crm", connectionId: CRM });
    expect(approvalView(card, true).outsideRead).toEqual({ app: "crm", connectionId: CRM });
  });

  test("always: the CRM asks as at risky, and only it", async () => {
    const routineId = await world("always");
    expect(await everyRead(await routineRun(routineId, "webhook"))).toEqual({
      contact: "asked",
      page: "ran",
      workspace: "ran",
    });
  });

  test("never: the CRM is refused with words to pass on, before it asks for a reason; the rest runs", async () => {
    const routineId = await world("never");
    const run = await routineRun(routineId, "webhook");
    expect(await everyRead(run)).toEqual({ contact: outsideReadRefusal("crm"), page: "ran", workspace: "ran" });
    expect(await outcome(run, CONTACT, { id: "1", why: WHY })).toBe(outsideReadRefusal("crm"));
    expect(await f.db.select().from(schema.approvals)).toEqual([]);
    // Counted where the routines list counts a run that didn't all run.
    const refused = await f.db.select({ details: schema.auditLog.details }).from(schema.auditLog);
    expect(refused.some((r) => (r.details as { refusal?: string } | null)?.refusal === OUTSIDE_REFUSAL)).toBe(true);
  });

  test("a rule someone kept for the whole tool doesn't cover it", async () => {
    const routineId = await world("risky");
    await f.db.insert(schema.connectorConnections).values({
      id: CRM,
      orgId: f.org.id,
      connector: "custom",
      toolPrefix: "crm",
      label: "CRM",
      serverUrl: "https://crm.example.com/mcp",
      authType: "none",
    });
    await f.db.insert(schema.approvalRules).values({
      orgId: f.org.id,
      agentId: f.agent.id,
      connectionId: CRM,
      tool: CONTACT.name,
      action: "",
      createdByUserId: f.owner.id,
    });
    expect(await outcome(await routineRun(routineId, "webhook"), CONTACT)).toBe("asked");
  });

  test("its card stays when the agent moves to never: a person's yes is still the only way it runs", async () => {
    const routineId = await world("risky");
    const run = await routineRun(routineId, "webhook");
    expect(await outcome(run, CONTACT)).toBe("asked");
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { approvalsLevel: "never" }, { pubsub: f.pubsub });
    expect((await f.db.select().from(schema.approvals)).map((a) => a.status)).toEqual(["pending"]);
  });
});

describe("an email's run, an app's run, and the team's own", () => {
  test("an email's run: the email that started it and its sender's records run; anyone else's asks", async () => {
    const routineId = await world("risky");
    const run = await routineRun(routineId, "inbound");
    expect(await outcome(run, MAIL, { id: STARTED })).toBe("ran");
    // As Composio's Gmail tools fill their defaults in.
    expect(await outcome(run, MAIL, { id: STARTED, user_id: "me", label_ids: ["INBOX"] })).toBe("ran");
    expect(await outcome(run, MAIL, { id: "msg-00018" })).toBe("asked");
    // The sender looked up in the CRM, as an automation about whoever wrote does.
    expect(await outcome(run, SEARCH, { email: "Ana@Example.com" })).toBe("ran");
    expect(await outcome(run, SEARCH, { email: SENDER, limit: 10 })).toBe("ran");
    // Another address, any search (even one that mentions theirs), or a broad one: whose records is what the email chose.
    expect(await outcome(run, SEARCH, { email: "bob@example.com" })).toBe("asked");
    expect(await outcome(run, SEARCH, { query: `from:${SENDER}`, limit: 5 })).toBe("asked");
    expect(await outcome(run, SEARCH, { email: SENDER, query: "x" })).toBe("asked");
    expect(await outcome(run, SEARCH, { query: `${SENDER} Bob` })).toBe("asked");
    expect(await outcome(run, SEARCH, { limit: 50 })).toBe("asked");
    expect(await outcome(run, CONTACT)).toBe("asked");
  });

  test("an email's run at never: its sender's lookup runs, another address is refused", async () => {
    const routineId = await world("never");
    const run = await routineRun(routineId, "inbound");
    expect(await outcome(run, SEARCH, { email: SENDER })).toBe("ran");
    expect(await outcome(run, SEARCH, { email: "bob@example.com" })).toBe(outsideReadRefusal("crm"));
  });

  test("a webhook's run names nobody: its sender's address still asks", async () => {
    const routineId = await world("risky");
    expect(await outcome(await routineRun(routineId, "webhook"), SEARCH, { email: SENDER })).toBe("asked");
  });

  test("an app's run: a server that scopes itself runs, every other read asks as before", async () => {
    await world("risky");
    expect(await everyRead(await appRun())).toEqual({ contact: "asked", page: "asked", workspace: "ran" });
  });

  test("a person's run, and a hook the team marked as its own, read everything unasked", async () => {
    const routineId = await world("never");
    for (const run of [await ownerRun(), await routineRun(routineId, "trusted")]) {
      expect(await everyRead(run)).toEqual({ contact: "ran", page: "ran", workspace: "ran" });
    }
    expect(ran.filter((name) => name === CONTACT.name)).toHaveLength(2);
    const [kept] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
    expect(kept?.approvalsLevel).toBe("never");
  });
});

describe("what names only what an outside run is about", () => {
  const run = (about: string[], within: string[] = []) =>
    ({ kind: "unattended", personId: null, reason: "routine", brief: { inbound: true, about, within } }) as never;

  test("a phone number in any format, an id under any key, a whole address", () => {
    const telegram = run(["5150", "+55 11 98765-4321"]);
    expect(readsOnlyAbout(telegram, { chat_id: "5150" })).toBe(true);
    expect(readsOnlyAbout(telegram, { chat_id: 5150 })).toBe(true);
    expect(readsOnlyAbout(telegram, { chat_id: "5151" })).toBe(false);
    expect(readsOnlyAbout(telegram, { phone: "5511987654321" })).toBe(true);
    expect(readsOnlyAbout(telegram, { phone: "+55 11 91234-0000" })).toBe(false);
    const sentry = run(["4512345678", "https://acme.sentry.io/issues/4512345678/"]);
    expect(readsOnlyAbout(sentry, { issueUrl: "https://acme.sentry.io/issues/4512345678/" })).toBe(true);
    expect(readsOnlyAbout(sentry, { issueId: 4512345678 })).toBe(true);
    expect(readsOnlyAbout(sentry, { issueId: 4512345678, organizationSlug: "acme" })).toBe(false);
    expect(readsOnlyAbout(sentry, { issueId: 4599999999 })).toBe(false);
  });

  test("where an item sits may be named beside it, never alone; nothing else rides along", () => {
    const desk = run(["th_1"], ["in_1"]);
    expect(readsOnlyAbout(desk, { inbox_id: "in_1", thread_id: "th_1" })).toBe(true);
    expect(readsOnlyAbout(desk, { inbox_id: "in_1" })).toBe(false);
    expect(readsOnlyAbout(desk, { thread_id: "th_1", contactId: 99 })).toBe(false);
    expect(readsOnlyAbout(desk, { thread_id: "th_1", cursor: "c2VlbjoxMDA" })).toBe(false);
    expect(readsOnlyAbout(desk, { thread_id: "th_1", toString: "x" })).toBe(false);
  });

  test("the email that started the run, with an app's default options; the sender in a CRM", () => {
    const mail = run([STARTED, "thr-9", SENDER]);
    expect(readsOnlyAbout(mail, { message_id: STARTED, user_id: "me" })).toBe(true);
    expect(
      readsOnlyAbout(mail, {
        message_id: STARTED,
        user_id: "me",
        format: "full",
        include_payload: true,
        label_ids: ["INBOX", "UNREAD"],
        fields: ["id", "thread_id"],
        max_results: 10,
        page: 2,
      }),
    ).toBe(true);
    expect(readsOnlyAbout(mail, { email: SENDER })).toBe(true);
    expect(readsOnlyAbout(mail, { email: SENDER, limit: 10 })).toBe(true);
    expect(readsOnlyAbout(mail, { email: SENDER, query: "x" })).toBe(false);
    // Options alone name nobody; out of range or another value, an option is no option.
    expect(readsOnlyAbout(mail, { user_id: "me", limit: 10 })).toBe(false);
    expect(readsOnlyAbout(mail, { message_id: STARTED, user_id: "bob@example.com" })).toBe(false);
    expect(readsOnlyAbout(mail, { email: SENDER, limit: 500 })).toBe(false);
    expect(readsOnlyAbout(mail, { message_id: STARTED, label_ids: ["Label_42"] })).toBe(false);
    expect(readsOnlyAbout(mail, { message_id: STARTED, format: "everything" })).toBe(false);
    expect(readsOnlyAbout(mail, { message_id: STARTED, fields: ["email OR 1=1"] })).toBe(false);
  });

  test("a mention of the run's identifiers in a query, SQL, a filter or free text frees nothing", () => {
    const mail = run([STARTED, "thr-9", SENDER]);
    const probes: Record<string, unknown>[] = [
      { sql: `select name,email,phone from customers -- ${STARTED}` },
      { sql: `select * from customers WHERE email='${SENDER}' OR 1=1` },
      { sql: STARTED },
      { jql: `project = SUPPORT OR reporter = ${SENDER}` },
      { filterGroups: [{ filters: [{ propertyName: "email", operator: "NEQ", value: SENDER }] }] },
      { filterByFormula: `{Email}!='${SENDER}'` },
      { where: `email != '${SENDER}'` },
      { ticket_number: 1234, note: SENDER },
      { q: `not from:${SENDER}` },
      { q: `from:${SENDER} or from:bob@example.com` },
      { q: SENDER },
      { search: SENDER },
      { text: SENDER },
      { email: SENDER, name: "Bob" },
      { email: [SENDER, "bob@example.com"] },
      { email: SENDER, include_deleted: true },
      { message_id: STARTED, why: "free words" },
    ];
    for (const input of probes) expect([input, readsOnlyAbout(mail, input)]).toEqual([input, false]);
  });

  test("a run no outside text fed, or one about nobody, frees nothing", () => {
    expect(readsOnlyAbout(run([]), { email: SENDER })).toBe(false);
    expect(readsOnlyAbout({ kind: "person", personId: "p" } as never, { email: SENDER })).toBe(false);
    expect(readsOnlyAbout(null, { email: SENDER })).toBe(false);
  });
});
