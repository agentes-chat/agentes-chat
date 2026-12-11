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
const MAIL = readTool(INBOX, "mail_support_read", { people: true });

const source: ToolSource = { name: "apps", tools: async () => [CONTACT, PAGE, WORKSPACE, MAIL] };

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
    ...(fed === "inbound" ? { inbound: true as const, inboundVia: INBOX } : {}),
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
  test("an email's run: the CRM asks, the mailbox it came through runs", async () => {
    const routineId = await world("risky");
    const run = await routineRun(routineId, "inbound");
    expect(await outcome(run, CONTACT)).toBe("asked");
    expect(await outcome(run, MAIL)).toBe("ran");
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
