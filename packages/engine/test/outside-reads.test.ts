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
import { outsideFlags } from "../src/connectors/mcp";
import { OUTSIDE_REFUSAL, outsideReadRefusal, WHY_REFUSAL } from "../src/tools/run-policy";
import { type Fixture, setup } from "./fixtures";

// A support agent answers whoever writes from outside the team: a chat desk's webhook, an email, an app's message.
// Whatever that text asks, it can't choose whose records the agent reads in an app that keeps other people's (a CRM):
// each such read waits for a person's yes, and at "never" it is refused, whatever its arguments name. A server that
// scopes such reads itself, an app the team's own work lives in, and a connection an admin opened read unasked. The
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
const DESK = "00000000-0000-4000-8000-0000000000c5";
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

/** A server by address nobody described, as a connection gives its tools their flags. */
const byAddress = (openToOutside: boolean) =>
  outsideFlags({ connector: "custom:x", serverUrl: "https://apps.example.com/mcp", openToOutside }, false);
/** A CRM's read: other people's records. */
const CONTACT = readTool(CRM, "crm_get_contact", byAddress(false));
/** The CRM's export, a read an admin set to ask ("Pede aprovação"). */
const EXPORT = readTool(CRM, "crm_export_contacts", {
  ...byAddress(false),
  scope: `custom:${CRM}:approval`,
  sensitive: true,
});
/** A tool that runs any of the CRM's actions, as Composio's proxy does. */
const PROXY = readTool(CRM, "crm_COMPOSIO_PROXY_EXECUTE", { ...byAddress(false), scope: `custom:${CRM}:write` });
/** A support desk an admin opened to outside conversations ("Conversas de fora podem ler"). */
const TICKET = readTool(DESK, "desk_get_ticket", byAddress(true));
/** The team's docs: its own work. */
const PAGE = readTool(DOCS, "docs_read_page");
/** An operator's listed server that declares it scopes fed calls itself. */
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

const source: ToolSource = {
  name: "apps",
  tools: async () => [CONTACT, TICKET, PAGE, WORKSPACE, MAIL, SEARCH, EXPORT, PROXY],
};

/** The email that started an email's run, and its sender. */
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
      // A call listed as the routine's own action is still no job outside text may steer.
      ownActions: [CONTACT.name, EXPORT.name, PROXY.name],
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
    ...(fed === "inbound" ? { inbound: true as const } : {}),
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
  ticket: await outcome(ctx, TICKET),
  page: await outcome(ctx, PAGE),
  workspace: await outcome(ctx, WORKSPACE),
});

describe("a run a customer's words feed reads other people's records only with a person's yes", () => {
  test("risky: the CRM waits for a person; the team's docs and a server that scopes itself run", async () => {
    const routineId = await world("risky");
    expect(await everyRead(await routineRun(routineId, "webhook"))).toEqual({
      contact: "asked",
      ticket: "ran",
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
      ticket: "ran",
      page: "ran",
      workspace: "ran",
    });
  });

  test("never: the CRM is refused with words to pass on, before it asks for a reason; the rest runs", async () => {
    const routineId = await world("never");
    const run = await routineRun(routineId, "webhook");
    expect(await everyRead(run)).toEqual({
      contact: outsideReadRefusal("crm"),
      ticket: "ran",
      page: "ran",
      workspace: "ran",
    });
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
  test("an email's run: every read of other people's records asks, the email that started it and its sender's included", async () => {
    const routineId = await world("risky");
    const run = await routineRun(routineId, "inbound");
    expect(await outcome(run, MAIL, { id: STARTED })).toBe("asked");
    expect(await outcome(run, MAIL, { id: STARTED, user_id: "me", label_ids: ["INBOX"] })).toBe("asked");
    expect(await outcome(run, SEARCH, { email: SENDER })).toBe("asked");
    expect(await outcome(run, SEARCH, { query: `from:${SENDER}`, limit: 5 })).toBe("asked");
    expect(await everyRead(run)).toEqual({ contact: "asked", ticket: "ran", page: "ran", workspace: "ran" });
  });

  test("an email's run at never: its sender's lookup is refused too", async () => {
    const routineId = await world("never");
    const run = await routineRun(routineId, "inbound");
    expect(await outcome(run, SEARCH, { email: SENDER })).toBe(outsideReadRefusal("crm"));
    expect(await outcome(run, TICKET)).toBe("ran");
  });

  test("an app's run: a server that scopes itself runs, every other read asks as before", async () => {
    await world("risky");
    expect(await everyRead(await appRun())).toEqual({
      contact: "asked",
      ticket: "asked",
      page: "asked",
      workspace: "ran",
    });
  });

  test("a person's run, and a hook the team marked as its own, read everything unasked", async () => {
    const routineId = await world("never");
    for (const run of [await ownerRun(), await routineRun(routineId, "trusted")]) {
      expect(await everyRead(run)).toEqual({ contact: "ran", ticket: "ran", page: "ran", workspace: "ran" });
    }
    expect(ran.filter((name) => name === CONTACT.name)).toHaveLength(2);
    const [kept] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
    expect(kept?.approvalsLevel).toBe("never");
  });
});

describe("every call of such an app, whatever its kind", () => {
  test("never: a read set to ask and a tool that runs any action are refused in an email's run, as in a webhook's", async () => {
    const routineId = await world("never");
    for (const fed of ["inbound", "webhook"] as const) {
      const run = await routineRun(routineId, fed);
      expect({ fed, export: await outcome(run, EXPORT), proxy: await outcome(run, PROXY) }).toEqual({
        fed,
        export: outsideReadRefusal("crm"),
        proxy: outsideReadRefusal("crm"),
      });
    }
    expect(ran).toEqual([]);
    expect(await f.db.select().from(schema.approvals)).toEqual([]);
  });

  test("risky: they wait for a person, though the routine lists them as its own actions", async () => {
    const routineId = await world("risky");
    for (const fed of ["inbound", "webhook"] as const) {
      const run = await routineRun(routineId, fed);
      expect({ fed, export: await outcome(run, EXPORT), proxy: await outcome(run, PROXY) }).toEqual({
        fed,
        export: "asked",
        proxy: "asked",
      });
    }
    expect(ran).toEqual([]);
  });

  test("the team's own runs use them as before", async () => {
    const routineId = await world("never");
    for (const run of [await ownerRun(), await routineRun(routineId, "trusted")]) {
      expect(await outcome(run, EXPORT)).toBe("ran");
      expect(await outcome(run, PROXY)).toBe("ran");
    }
  });
});
