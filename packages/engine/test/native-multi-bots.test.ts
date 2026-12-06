import { afterEach, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { and, eq, isNull, schema } from "@agenteschat/db";
import {
  type ConnectorDeps,
  createApiKeyConnection,
  createNativeConnectorToolSource,
  createRoutine,
  handleSlackWebhook,
  handleTelegramWebhook,
  type ToolContext,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { runContext } from "./mail-fixtures";
import { routineDeps } from "./routine-fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

/** Two Telegram bots of one workspace: each token answers as its own bot. */
const TG_BOTS: Record<string, { id: number; is_bot: true; first_name: string; username: string }> = {
  "111:fake-sales-bot-token": { id: 111, is_bot: true, first_name: "Sales", username: "acme_sales_bot" },
  "222:fake-support-bot-token": { id: 222, is_bot: true, first_name: "Support", username: "acme_support_bot" },
};

function fakeTelegram() {
  const calls: { token: string; method: string; body: Record<string, unknown> }[] = [];
  const http = (async (url: string | URL | Request, init?: RequestInit) => {
    const [, token = "", method = ""] = /\/bot([^/]+)\/(\w+)$/.exec(String(url)) ?? [];
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ token, method, body });
    const bot = TG_BOTS[token];
    if (!bot) return Response.json({ ok: false, error_code: 401, description: "Unauthorized" }, { status: 401 });
    if (method === "getMe") return Response.json({ ok: true, result: bot });
    if (method === "sendMessage") {
      return Response.json({
        ok: true,
        result: { message_id: 7, chat: { id: body.chat_id, type: "private" }, date: 1 },
      });
    }
    return Response.json({ ok: true, result: true });
  }) as typeof fetch;
  return { http, calls };
}

/** Two Slack apps installed in the same Slack workspace: each bot token is its own bot user. */
const SLACK_APPS: Record<string, string> = { "xoxb-fake-sales-token": "sales_bot", "xoxb-fake-help-token": "help_bot" };

function fakeSlack() {
  const http = (async (url: string | URL | Request, init?: RequestInit) => {
    const method = String(url).split("/api/")[1] ?? "";
    const token = (new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", "");
    const user = SLACK_APPS[token];
    if (!user) return Response.json({ ok: false, error: "invalid_auth" });
    if (method === "auth.test") return Response.json({ ok: true, team: "Acme", team_id: "T1", user });
    return Response.json({ ok: true });
  }) as typeof fetch;
  return { http };
}

function deps(http: typeof fetch): ConnectorDeps {
  return {
    db: f.db,
    keyWrappers: [f.keyWrapper],
    publicUrl: "https://chat.example.com",
    http,
    resolveHost: async () => ["93.184.216.34"],
  };
}

async function world(http: typeof fetch) {
  f = await setup({
    toolSources: [{ name: "native", tools: (ctx) => createNativeConnectorToolSource(deps(http)).tools(ctx) }],
  });
  return runContext(f);
}

const toolNames = async (ctx: ToolContext) => (await f.tools?.list(ctx))?.map((t) => t.name) ?? [];

const live = (connector: string) =>
  f.db
    .select()
    .from(schema.connectorConnections)
    .where(
      and(
        eq(schema.connectorConnections.orgId, f.org.id),
        eq(schema.connectorConnections.connector, connector),
        isNull(schema.connectorConnections.revokedAt),
      ),
    );

const message = (updateId: number, text: string) =>
  JSON.stringify({
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 1,
      chat: { id: 5150, type: "private", first_name: "Ada" },
      from: { id: 5150, first_name: "Ada" },
      text,
    },
  });

test("two Telegram bots connect side by side, each named, and a routine listens to one and answers through it", async () => {
  const tg = fakeTelegram();
  const ctx = await world(tg.http);
  const [salesToken, supportToken] = Object.keys(TG_BOTS) as [string, string];
  const sales = await createApiKeyConnection(deps(tg.http), f.owner.id, f.org.id, {
    connector: "telegram",
    apiKey: salesToken,
    label: "Sales bot",
  });
  const support = await createApiKeyConnection(deps(tg.http), f.owner.id, f.org.id, {
    connector: "telegram",
    apiKey: supportToken,
    label: "Support bot",
  });
  // Both stay live, each with its own name and its own tools.
  expect((await live("telegram")).map((c) => c.label).sort()).toEqual(["Sales bot", "Support bot"]);
  expect(sales.toolPrefix).toBe("telegram");
  expect(support.toolPrefix).toBe("telegram_2");
  const names = await toolNames(ctx);
  expect(names).toContain("telegram_send_message");
  expect(names).toContain("telegram_2_send_message");

  const routine = (prompt: string, bot?: string) =>
    createRoutine(routineDeps(f), f.owner.id, f.org.id, {
      agentId: f.agent.id,
      prompt,
      target: { type: "channel", channelId: f.general.id },
      trigger: { type: "event", event: "telegram.message", ...(bot ? { connection: bot } : {}) },
    });
  // A routine made before (no bot picked) hears every bot; one names its bot by id or by name.
  const every = await routine("Log every Telegram message.");
  expect(every.trigger).toMatchObject({ type: "event", connection: null });
  const onlySupport = await routine("Answer support on Telegram.", support.id);
  expect(onlySupport.trigger).toMatchObject({ type: "event", connection: support.id });

  // The same bot again replaces only its own connection, keeping its name, its tools and its routines.
  const again = await createApiKeyConnection(deps(tg.http), f.owner.id, f.org.id, {
    connector: "telegram",
    apiKey: supportToken,
  });
  expect(again).toMatchObject({ label: "Support bot", toolPrefix: "telegram_2" });
  expect((await live("telegram")).map((c) => c.id).sort()).toEqual([sales.id, again.id].sort());

  // Reconnecting the bot kept it pointed at the live connection.
  const [stored] = await f.db.select().from(schema.routines).where(eq(schema.routines.id, onlySupport.id));
  expect(stored?.eventConnectionId).toBe(again.id);
  expect((await routine("Answer sales.", "sales bot")).trigger).toMatchObject({ connection: sales.id });
  await expect(routine("Nobody.", "Marketing bot")).rejects.toThrow("No such bot is connected");

  const secretOf = (token: string) =>
    String(tg.calls.filter((c) => c.method === "setWebhook" && c.token === token).at(-1)?.body.secret_token);
  // A message to the sales bot: the routine of every bot and the sales routine; never the support one.
  expect(await handleTelegramWebhook(deps(tg.http), sales.id, secretOf(salesToken), message(1, "Price?"))).toEqual({
    fired: 2,
  });
  // A message to the support bot: every bot's routine and the support one.
  expect(await handleTelegramWebhook(deps(tg.http), again.id, secretOf(supportToken), message(2, "Help"))).toEqual({
    fired: 2,
  });
  const runs = await f.db.select().from(schema.routineRuns).where(eq(schema.routineRuns.routineId, onlySupport.id));
  expect(runs).toHaveLength(1);
  // The run is told which bot heard it and which tool answers through that same bot.
  expect(runs[0]?.event).toMatchObject({
    type: "telegram.message",
    text: "Help",
    bot: "Support bot (@acme_support_bot)",
    connection_id: again.id,
    reply_with: "telegram_2_send_message",
  });
});

test("two Slack apps of one Slack workspace connect side by side, and each app's events go to its own routines", async () => {
  const slack = fakeSlack();
  await world(slack.http);
  const sales = await createApiKeyConnection(deps(slack.http), f.owner.id, f.org.id, {
    connector: "slack-app",
    apiKey: "xoxb-fake-sales-token",
    signingSecret: "fake-sales-signing",
    label: "Sales",
  });
  const help = await createApiKeyConnection(deps(slack.http), f.owner.id, f.org.id, {
    connector: "slack-app",
    apiKey: "xoxb-fake-help-token",
    signingSecret: "fake-help-signing",
    label: "Helpdesk",
  });
  expect((await live("slack-app")).map((c) => c.label).sort()).toEqual(["Helpdesk", "Sales"]);
  await createRoutine(routineDeps(f), f.owner.id, f.org.id, {
    agentId: f.agent.id,
    prompt: "Answer the helpdesk.",
    target: { type: "channel", channelId: f.general.id },
    trigger: { type: "event", event: "slack.dm", connection: help.id },
  });
  const dm = (secret: string, ts: string) => {
    const raw = JSON.stringify({
      type: "event_callback",
      team_id: "T1",
      event: { type: "message", channel_type: "im", channel: "D1", user: "U1", text: "Hi", ts },
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${raw}`).digest("hex")}`;
    return handleSlackWebhook(deps(slack.http), { timestamp, signature }, raw);
  };
  expect(await dm("fake-sales-signing", "1.1")).toEqual({ fired: 0 });
  expect(await dm("fake-help-signing", "1.2")).toEqual({ fired: 1 });
  expect(sales.id).not.toBe(help.id);
});
