import { afterEach, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import {
  type ConnectorDeps,
  createApiKeyConnection,
  createNativeConnectorToolSource,
  createRoutine,
  handleSlackWebhook,
  slackAppManifest,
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

const TOKEN = "xoxb-fake-fixture-token";
const SIGNING = "fake-signing-secret";

/** Slack's Web API, in memory: what each method was called with. */
function fakeSlack() {
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  const http = (async (url: string | URL | Request, init?: RequestInit) => {
    const method = String(url).split("/api/")[1] ?? "";
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ method, body });
    const auth = new Headers(init?.headers).get("authorization");
    if (auth !== `Bearer ${TOKEN}`) return Response.json({ ok: false, error: "invalid_auth" });
    if (method === "auth.test") return Response.json({ ok: true, team: "Acme", team_id: "T1", user: "acme_bot" });
    if (method === "chat.postMessage")
      return Response.json({ ok: true, channel: body.channel, ts: "1700000001.000100" });
    if (method === "chat.startStream")
      return Response.json({ ok: true, channel: body.channel, ts: "1700000009.000100" });
    if (method === "conversations.history") return Response.json({ ok: true, messages: [{ text: "Ship it" }] });
    if (method === "users.conversations") {
      return Response.json({ ok: true, channels: [{ id: "C1", name: "support", is_private: false }] });
    }
    return Response.json({ ok: true });
  }) as typeof fetch;
  return { http, calls };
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

async function call(ctx: ToolContext, name: string, input: Record<string, unknown>) {
  const r = await f.tools?.invoke(ctx, { toolUseId: `tu_${Math.random()}`, name, input });
  if (r?.type !== "result") throw new Error(`expected a result, got ${r?.type}`);
  return r.output;
}

/** A request as Slack signs it. */
function signed(payload: unknown, secret = SIGNING, ageSeconds = 0) {
  const raw = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000) - ageSeconds);
  const signature = `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${raw}`).digest("hex")}`;
  return { headers: { timestamp, signature }, raw };
}

const event = (ts: string, extra: Record<string, unknown> = {}) => ({
  type: "event_callback",
  team_id: "T1",
  event: {
    type: "message",
    channel_type: "im",
    channel: "D1",
    user: "U1",
    text: "Are you open on Saturday?",
    ts,
    ...extra,
  },
});

test("a Slack app connects by its bot token and signing secret, named by its workspace", async () => {
  const slack = fakeSlack();
  await world(slack.http);
  await expect(
    createApiKeyConnection(deps(slack.http), f.owner.id, f.org.id, { connector: "slack-app", apiKey: TOKEN }),
  ).rejects.toThrow("signingSecret is required");
  const row = await createApiKeyConnection(deps(slack.http), f.owner.id, f.org.id, {
    connector: "slack-app",
    apiKey: TOKEN,
    signingSecret: SIGNING,
  });
  expect(row).toMatchObject({ accountLabel: "Acme (@acme_bot)", accountId: "T1" });
  await expect(
    createApiKeyConnection(deps(slack.http), f.owner.id, f.org.id, {
      connector: "slack-app",
      apiKey: "xoxb-not-the-token",
      signingSecret: SIGNING,
    }),
  ).rejects.toThrow("Slack refused the app's bot token");
});

test("Slack's events are kept, a message to the app fires its routines once, a wrong signature is nobody", async () => {
  const slack = fakeSlack();
  await world(slack.http);
  await createApiKeyConnection(deps(slack.http), f.owner.id, f.org.id, {
    connector: "slack-app",
    apiKey: TOKEN,
    signingSecret: SIGNING,
  });
  await createRoutine(routineDeps(f), f.owner.id, f.org.id, {
    agentId: f.agent.id,
    prompt: "Answer people on Slack.",
    target: { type: "channel", channelId: f.general.id },
    trigger: { type: "event", event: "slack.message" },
  });
  const hook = (s: ReturnType<typeof signed>) => handleSlackWebhook(deps(slack.http), s.headers, s.raw);

  // Slack's one-time check of the address.
  expect(await hook(signed({ type: "url_verification", challenge: "abc123" }))).toEqual({
    fired: 0,
    challenge: "abc123",
  });
  await expect(hook(signed(event("1700000000.000100"), "someone-elses-secret"))).rejects.toThrow("No Slack app");
  await expect(hook(signed(event("1700000000.000100"), SIGNING, 3600))).rejects.toThrow("No Slack app");

  expect(await hook(signed(event("1700000000.000100")))).toEqual({ fired: 1 });
  // Slack retries a call it thinks failed: the same message fires nothing again.
  expect(await hook(signed(event("1700000000.000100")))).toEqual({ fired: 0 });
  // The bot's own messages, edits and chatter in channels it was not mentioned in are not for it.
  expect(await hook(signed(event("1700000002.000100", { bot_id: "B1" })))).toEqual({ fired: 0 });
  expect(await hook(signed(event("1700000003.000100", { subtype: "message_changed" })))).toEqual({ fired: 0 });
  expect(await hook(signed(event("1700000004.000100", { channel_type: "channel", channel: "C1" })))).toEqual({
    fired: 0,
  });
  // A mention in a channel is.
  const mention = event("1700000005.000100", { type: "app_mention", channel_type: undefined, channel: "C1" });
  expect(await hook(signed(mention))).toEqual({ fired: 1 });
});

test("a routine picks what it hears: a direct message, a mention, a channel message or a reaction", async () => {
  const slack = fakeSlack();
  await world(slack.http);
  await createApiKeyConnection(deps(slack.http), f.owner.id, f.org.id, {
    connector: "slack-app",
    apiKey: TOKEN,
    signingSecret: SIGNING,
  });
  for (const e of ["slack.dm", "slack.mention", "slack.channel_message", "slack.reaction"] as const) {
    await createRoutine(routineDeps(f), f.owner.id, f.org.id, {
      agentId: f.agent.id,
      prompt: `On ${e}`,
      target: { type: "channel", channelId: f.general.id },
      trigger: { type: "event", event: e },
    });
  }
  const hook = (payload: unknown) => {
    const s = signed(payload);
    return handleSlackWebhook(deps(slack.http), s.headers, s.raw);
  };
  const withBot = (e: Record<string, unknown>) => ({
    type: "event_callback",
    team_id: "T1",
    event_id: `Ev${Math.random()}`,
    authorizations: [{ user_id: "UBOT", is_bot: true }],
    event: e,
  });
  const message = { type: "message", channel_type: "channel", channel: "C1", user: "U1", text: "Anyone know?" };

  // Only the routine on direct messages fires for a DM; a mention only its own.
  expect(await hook(withBot({ ...message, channel_type: "im", channel: "D1", ts: "1.1" }))).toEqual({ fired: 1 });
  const mention = { type: "app_mention", channel: "C1", user: "U1", text: "<@UBOT> hi", ts: "2.1" };
  expect(await hook(withBot(mention))).toEqual({ fired: 1 });
  // Slack also sends a mention as a plain message: it is left to the mention.
  expect(await hook(withBot({ ...message, text: "<@UBOT> hi", ts: "2.1" }))).toEqual({ fired: 0 });
  // Any other message of a channel fires the channel routine, once.
  expect(await hook(withBot({ ...message, ts: "3.1" }))).toEqual({ fired: 1 });
  expect(await hook(withBot({ ...message, ts: "3.1" }))).toEqual({ fired: 0 });
  // A reaction fires its routine; the bot's own reaction does not.
  const react = {
    type: "reaction_added",
    user: "U1",
    reaction: "white_check_mark",
    item: { type: "message", channel: "C1", ts: "3.1" },
  };
  expect(await hook(withBot(react))).toEqual({ fired: 1 });
  expect(await hook(withBot({ ...react, user: "UBOT" }))).toEqual({ fired: 0 });
  expect(slack.calls.some((c) => c.method === "conversations.history")).toBe(true);
});

test("a routine can listen to one Slack channel, and someone joining a channel fires its routine once", async () => {
  const slack = fakeSlack();
  await world(slack.http);
  await createApiKeyConnection(deps(slack.http), f.owner.id, f.org.id, {
    connector: "slack-app",
    apiKey: TOKEN,
    signingSecret: SIGNING,
  });
  const routine = (event: "slack.channel_message" | "slack.member_joined", channel?: string) =>
    createRoutine(routineDeps(f), f.owner.id, f.org.id, {
      agentId: f.agent.id,
      prompt: `On ${event} in ${channel ?? "any channel"}`,
      target: { type: "channel", channelId: f.general.id },
      trigger: { type: "event", event, channel },
    });
  const sales = await routine("slack.channel_message", "#C2SALES");
  expect(sales.trigger).toEqual({
    type: "event",
    event: "slack.channel_message",
    channel: "C2SALES",
    connection: null,
  });
  await routine("slack.member_joined");
  await expect(routine("slack.channel_message", "sales")).rejects.toThrow("A Slack channel ID looks like C0123ABCD");

  const hook = (payload: unknown) => {
    const s = signed(payload);
    return handleSlackWebhook(deps(slack.http), s.headers, s.raw);
  };
  const withBot = (e: Record<string, unknown>, id = `Ev${Math.random()}`) => ({
    type: "event_callback",
    team_id: "T1",
    event_id: id,
    authorizations: [{ user_id: "UBOT", is_bot: true }],
    event: e,
  });
  const message = { type: "message", channel_type: "channel", user: "U1", text: "Price list?" };

  // The filtered routine hears its channel only.
  expect(await hook(withBot({ ...message, channel: "C2SALES", ts: "4.1" }))).toEqual({ fired: 1 });
  expect(await hook(withBot({ ...message, channel: "C1", ts: "4.2" }))).toEqual({ fired: 0 });

  // A join fires the unfiltered routine, once even when Slack retries; the bot's own join fires nothing.
  const join = { type: "member_joined_channel", user: "U7", channel: "C1", event_ts: "5.1" };
  expect(await hook(withBot(join, "EvJoin"))).toEqual({ fired: 1 });
  expect(await hook(withBot(join, "EvJoin"))).toEqual({ fired: 0 });
  expect(await hook(withBot({ ...join, user: "UBOT", event_ts: "5.2" }))).toEqual({ fired: 0 });
});

test("agents list the bot's channels, read what it heard and answer in a thread", async () => {
  const slack = fakeSlack();
  const ctx = await world(slack.http);
  const row = await createApiKeyConnection(deps(slack.http), f.owner.id, f.org.id, {
    connector: "slack-app",
    apiKey: TOKEN,
    signingSecret: SIGNING,
  });
  const s = signed(event("1700000000.000100"));
  await handleSlackWebhook(deps(slack.http), s.headers, s.raw);

  const channels = (await call(ctx, "slack_app_list_channels", {})).content;
  expect(channels).toContain('"channel_id":"C1"');
  expect(channels).toContain('"name":"support"');

  const sent = await call(ctx, "slack_app_send_message", {
    channel: "D1",
    text: "Yes, 9 to 1.",
    thread_ts: "1700000000.000100",
  });
  expect(sent.content).toContain("1700000001.000100");
  expect(slack.calls.at(-1)).toMatchObject({
    method: "chat.postMessage",
    body: { channel: "D1", text: "Yes, 9 to 1.", thread_ts: "1700000000.000100" },
  });

  const read = (await call(ctx, "slack_app_read_messages", { channel: "D1" })).content;
  expect(read.indexOf('"from":"U1","text":"Are you open on Saturday?"')).toBeGreaterThan(-1);
  expect(read.indexOf('"from":"the bot","text":"Yes, 9 to 1."')).toBeGreaterThan(
    read.indexOf("Are you open on Saturday?"),
  );
  expect(row.connector).toBe("slack-app");
});

test('a direct message shows "is thinking…", and an answer with steps streams task cards then text', async () => {
  const slack = fakeSlack();
  const ctx = await world(slack.http);
  await createApiKeyConnection(deps(slack.http), f.owner.id, f.org.id, {
    connector: "slack-app",
    apiKey: TOKEN,
    signingSecret: SIGNING,
  });
  const s = signed(event("1700000000.000100"));
  await handleSlackWebhook(deps(slack.http), s.headers, s.raw);
  await new Promise((r) => setTimeout(r, 20));
  expect(slack.calls.find((c) => c.method === "assistant.threads.setStatus")?.body).toMatchObject({
    channel_id: "D1",
    thread_ts: "1700000000.000100",
    status: "is thinking…",
  });

  await call(ctx, "slack_app_add_reaction", { channel: "D1", ts: "1700000000.000100", emoji: ":eyes:" });
  expect(slack.calls.at(-1)).toMatchObject({
    method: "reactions.add",
    body: { channel: "D1", timestamp: "1700000000.000100", name: "eyes" },
  });

  const sent = await call(ctx, "slack_app_send_message", {
    channel: "D1",
    text: "Yes, 9 to 1.",
    thread_ts: "1700000000.000100",
    steps: [{ title: "Looked up opening hours", output: "Sat 9-1" }],
  });
  expect(sent.content).toContain("1 steps");
  const start = slack.calls.find((c) => c.method === "chat.startStream");
  expect(start?.body).toMatchObject({
    channel: "D1",
    thread_ts: "1700000000.000100",
    recipient_user_id: "U1",
    recipient_team_id: "T1",
    chunks: [
      { type: "task_update", id: "step-1", title: "Looked up opening hours", status: "complete", output: "Sat 9-1" },
      { type: "markdown_text", text: "Yes, 9 to 1." },
    ],
  });
  expect(slack.calls.at(-1)).toMatchObject({ method: "chat.stopStream", body: { ts: "1700000009.000100" } });
});

test("the manifest points Slack at this server's events address with the scopes the app needs", () => {
  const m = slackAppManifest("https://chat.example.com/", "Acme agents");
  expect(m.settings.event_subscriptions).toEqual({
    request_url: "https://chat.example.com/api/webhooks/slack",
    bot_events: [
      "app_mention",
      "message.im",
      "message.channels",
      "message.groups",
      "reaction_added",
      "member_joined_channel",
      "app_home_opened",
    ],
  });
  expect(m.display_information.name).toBe("Acme agents");
  expect(m.oauth_config.scopes.bot).toContain("chat:write");
  expect(m.oauth_config.scopes.bot).toContain("reactions:write");
  expect(m.oauth_config.scopes.bot).toContain("assistant:write");
  expect(m.oauth_config.scopes.bot).toContain("channels:history");
  expect(m.oauth_config.scopes.bot).toContain("reactions:read");
  expect(m.oauth_config.scopes.bot).toContain("channels:read");
  expect(m.features.agent_view.suggested_prompts.length).toBeLessThanOrEqual(4);
});
