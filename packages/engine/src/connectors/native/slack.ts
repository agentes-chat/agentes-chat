import { createHmac, timingSafeEqual } from "node:crypto";
import { and, type Database, desc, eq, lt, schema, sql } from "@agenteschat/db";
import type { ConnectionSecret } from "../connections";
import {
  json,
  type NativeCall,
  type NativeConnection,
  NativeError,
  type NativeService,
  type NativeTool,
  pageSize,
  str,
} from "./types";

/**
 * Slack app (ADR 0170's Telegram path, for Slack): a Slack app a workspace made, connected by its bot token (`xoxb-…`)
 * and its signing secret. Slack sends the bot's messages by the Events API, to one address of this server: a direct
 * message to the bot, or a mention in a channel. They are kept in `slack_messages` (30 days), with the bot's own
 * sends, so a channel reads as a conversation.
 */

const { slackMessages } = schema;
const API = "https://slack.com/api";
/** What Slack's signature covers is refused past this age. */
const SIGNATURE_MAX_AGE_S = 5 * 60;
export const SLACK_KEEP_DAYS = 30;
const MESSAGE_MAX = 4000;

interface SlackAnswer {
  ok: boolean;
  error?: string;
  needed?: string;
  [key: string]: unknown;
}

/** One Web API method. `writes`: a timeout may have happened on Slack's side. */
export async function slackCall<T extends SlackAnswer = SlackAnswer>(
  http: typeof fetch,
  secret: ConnectionSecret,
  method: string,
  body: Record<string, unknown> = {},
  writes = false,
): Promise<T> {
  const token = secret.apiKey;
  if (!token) throw new NativeError("connector.needs_reconnect", "The Slack app's bot token is missing: reconnect it.");
  let res: Response;
  try {
    res = await http(`${API}/${method}`, {
      method: "POST",
      signal: AbortSignal.timeout(30_000),
      headers: { "content-type": "application/json; charset=utf-8", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  } catch {
    throw writes
      ? new NativeError(
          "connector.unknown_result",
          "Slack didn't answer in time: it may have happened. Read the channel (read_messages) before sending again.",
        )
      : new NativeError("connector.failed", "Slack didn't answer. Try again in a minute.");
  }
  if (res.status === 429) {
    const seconds = Number(res.headers.get("retry-after")) || 30;
    const at = new Date(Date.now() + seconds * 1000);
    throw new NativeError(
      "connector.rate_limited",
      `Slack takes no more from this app until ${at.toISOString().slice(11, 16)} UTC (about ${seconds} s). Nothing was sent.`,
      at,
    );
  }
  if (res.status >= 500) throw new NativeError("connector.failed", "Slack is busy right now. Try again in a minute.");
  const answer = (await res.json().catch(() => ({ ok: false }))) as T;
  if (answer.ok) return answer;
  const said = String(answer.error ?? `HTTP ${res.status}`).slice(0, 100);
  if (["invalid_auth", "not_authed", "token_revoked", "token_expired", "account_inactive"].includes(said)) {
    throw new NativeError(
      "connector.needs_reconnect",
      "Slack refused the app's bot token (revoked or the app removed?): someone who manages connectors reconnects it with a new token.",
    );
  }
  if (said === "missing_scope") {
    throw new NativeError(
      "connector.refused",
      `The Slack app lacks a permission${answer.needed ? ` ("${String(answer.needed).slice(0, 60)}")` : ""}: add it under OAuth & Permissions in the app's settings and reinstall it.`,
    );
  }
  throw new NativeError("connector.refused", `Slack refused it: "${said}"`);
}

/** Whether `signature` is Slack's (`v0=` and the HMAC-SHA256 of `v0:{timestamp}:{body}`) for this signing secret. */
export function slackSignatureOk(
  signingSecret: string,
  timestamp: string,
  signature: string,
  raw: string,
  nowMs = Date.now(),
) {
  const sent = Number(timestamp);
  if (!signingSecret || !Number.isFinite(sent) || Math.abs(nowMs / 1000 - sent) > SIGNATURE_MAX_AGE_S) return false;
  const expected = `v0=${createHmac("sha256", signingSecret).update(`v0:${timestamp}:${raw}`).digest("hex")}`;
  return expected.length === signature.length && timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
}

export interface SlackEnvelope {
  type?: string;
  challenge?: string;
  team_id?: string;
  event_id?: string;
  /** Who the event was for: the first one is the app's bot user (`is_bot`). */
  authorizations?: { user_id?: string; is_bot?: boolean }[];
  event?: {
    type?: string;
    reaction?: string;
    item?: { type?: string; channel?: string; ts?: string };
    subtype?: string;
    bot_id?: string;
    channel?: string;
    channel_type?: string;
    user?: string;
    text?: string;
    ts?: string;
    thread_ts?: string;
    /** When it happened (a join has no message `ts`). */
    event_ts?: string;
  };
}

/**
 * What the app heard: a direct message, a mention, any other message of a channel it is in, a reaction, or someone
 * joining a channel it is in.
 */
export type SlackKind = "dm" | "mention" | "channel_message" | "reaction" | "member_joined";

export interface SlackHeard {
  kind: SlackKind;
  /** The reaction's name (`white_check_mark`), for a reaction: `ts` is then the reacted message's. */
  reaction?: string;
  channelId: string;
  channelType: string;
  ts: string;
  threadTs: string | null;
  sender: string | null;
  text: string;
}

/**
 * What the bot heard. A direct message to it and a mention in a channel are kept (each once, by channel and `ts`), so
 * a channel reads as a conversation. Other messages of a channel it is in, and reactions, are only passed on to the
 * routines listening: nothing is kept. The bot's own messages and edits are ignored. Returns the new one.
 */
export async function ingestSlackEvent(
  db: Database,
  connection: NativeConnection,
  envelope: SlackEnvelope,
): Promise<SlackHeard | null> {
  const e = envelope.event;
  if (envelope.type !== "event_callback" || !e) return null;
  const botId = envelope.authorizations?.find((a) => a.is_bot !== false)?.user_id;
  if (e.type === "reaction_added") {
    // Never the bot's own (its `react` tool), and only on a message.
    if (!botId || !e.user || e.user === botId || e.item?.type !== "message" || !e.item.channel || !e.item.ts)
      return null;
    if (!e.reaction) return null;
    return {
      kind: "reaction",
      reaction: e.reaction,
      channelId: e.item.channel,
      channelType: "channel",
      ts: e.item.ts,
      threadTs: null,
      sender: e.user,
      text: `:${e.reaction}:`,
    };
  }
  if (e.type === "member_joined_channel") {
    // Never the bot's own join (it was added to the channel).
    if (!botId || !e.user || e.user === botId || !e.channel) return null;
    const ts = e.event_ts ?? envelope.event_id ?? "";
    if (!ts) return null;
    return {
      kind: "member_joined",
      channelId: e.channel,
      channelType: "channel",
      ts,
      threadTs: null,
      sender: e.user,
      text: `<@${e.user}> joined <#${e.channel}>`,
    };
  }
  if (e.subtype || e.bot_id || !e.channel || !e.ts) return null;
  const direct = e.type === "message" && e.channel_type === "im";
  const inChannel = e.type === "message" && (e.channel_type === "channel" || e.channel_type === "group");
  if (!direct && !inChannel && e.type !== "app_mention") return null;
  // A mention reaches us twice (as a message and as `app_mention`): the message is left to `app_mention`.
  if (inChannel && (!botId || (e.text ?? "").includes(`<@${botId}>`))) return null;
  const heard: SlackHeard = {
    kind: direct ? "dm" : inChannel ? "channel_message" : "mention",
    channelId: e.channel,
    channelType: direct ? "im" : "channel",
    ts: e.ts,
    threadTs: e.thread_ts ?? null,
    sender: e.user ?? null,
    text: (e.text ?? "").slice(0, MESSAGE_MAX),
  };
  if (inChannel) return heard;
  const added = await db
    .insert(slackMessages)
    .values({
      orgId: connection.orgId,
      connectionId: connection.id,
      channelId: heard.channelId,
      channelType: heard.channelType,
      ts: heard.ts,
      threadTs: heard.threadTs,
      senderId: heard.sender,
      text: heard.text,
      kind: "message",
    })
    .onConflictDoNothing()
    .returning({ id: slackMessages.id });
  return added.length === 0 ? null : heard;
}

/** Drops what the app heard more than `SLACK_KEEP_DAYS` ago. */
export async function purgeSlackMessages(db: Database) {
  await db
    .delete(slackMessages)
    .where(lt(slackMessages.receivedAt, sql`now() - ${`${SLACK_KEEP_DAYS} days`}::interval`));
}

/** Where Slack sends the Events API requests on this server (one address for every Slack app connected). */
export const SLACK_WEBHOOK_PATH = "/api/webhooks/slack";

/** The bot scopes the app needs (`reactions:write` only for the agents that react; the `*:history` and `reactions:read` ones for the routines on channel messages and reactions; `assistant:write` for the "is thinking…" status). */
export const SLACK_BOT_SCOPES = [
  "app_mentions:read",
  "im:history",
  "im:read",
  "chat:write",
  "channels:read",
  "groups:read",
  "reactions:write",
  "assistant:write",
  "channels:history",
  "groups:history",
  "reactions:read",
] as const;

/**
 * The manifest a person pastes into api.slack.com/apps (Create New App › From a manifest): the bot, its Messages tab
 * as an agent (status, suggested prompts, streamed replies), the scopes and the events to this server.
 */
export function slackAppManifest(publicUrl: string, name = "Agentes") {
  const display = name.trim().slice(0, 35) || "Agentes";
  return {
    display_information: {
      name: display,
      description: "Your agents, in Slack: message the bot or mention it in a channel.",
    },
    features: {
      app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: false },
      bot_user: { display_name: display, always_online: true },
      agent_view: {
        agent_description: "Ask your agents anything: they answer here and show what they are doing.",
        suggested_prompts: [
          { title: "What can you do?", message: "What can you help me with?" },
          { title: "Summarize my day", message: "Summarize what needs my attention today." },
        ],
      },
    },
    oauth_config: { scopes: { bot: [...SLACK_BOT_SCOPES] } },
    settings: {
      event_subscriptions: {
        request_url: `${publicUrl.replace(/\/$/, "")}${SLACK_WEBHOOK_PATH}`,
        bot_events: [
          "app_mention",
          "message.im",
          "message.channels",
          "message.groups",
          "reaction_added",
          "member_joined_channel",
          "app_home_opened",
        ],
      },
      org_deploy_enabled: false,
      socket_mode_enabled: false,
      token_rotation_enabled: false,
    },
  };
}

/** What a task card of a streamed answer says (Slack's `task_update` chunk). */
const STEP_STATUS = ["pending", "in_progress", "complete", "error"] as const;

const channelInput = {
  type: "string",
  minLength: 1,
  maxLength: 32,
  description: "The channel's id from list_channels (C…, G… or D…).",
} as const;

const tools: Record<string, NativeTool> = {
  list_channels: {
    external: true,
    description:
      "The conversations your Slack app's bot is in: public and private channels it was added to, and direct messages people started with it. A bot can't start a conversation with a person: they write to it first. The app needs the channels:read, groups:read and im:read permissions.",
    input: { properties: {} },
    async run(_input, call) {
      const answer = await slackCall<SlackAnswer & { channels?: Record<string, unknown>[] }>(
        call.http,
        call.secret,
        "users.conversations",
        { types: "public_channel,private_channel,im,mpim", exclude_archived: true, limit: 100 },
      );
      const channels = (answer.channels ?? []).map((c) => ({
        channel_id: c.id,
        name: c.name ?? null,
        type: c.is_im ? "im" : c.is_private ? "private" : "public",
        ...(c.is_im && c.user ? { user_id: c.user } : {}),
      }));
      if (channels.length === 0) {
        return {
          content: `The bot (${call.connection.accountLabel ?? "this app"}) is in no channel yet. Someone adds it to a channel with /invite, or writes to it, then it shows here.`,
        };
      }
      return json(channels);
    },
  },
  read_messages: {
    description:
      "The last messages of one conversation, oldest first: what people wrote to the bot (a direct message, or a mention in a channel) and what the bot sent. Slack's history isn't open to the app: only what came since it was connected, for 30 days.",
    input: {
      properties: {
        channel: channelInput,
        limit: { type: "integer", minimum: 1, maximum: 50, description: "How many (default 10)." },
      },
      required: ["channel"],
    },
    external: true,
    async run(input, call) {
      const rows = await call.db
        .select()
        .from(slackMessages)
        .where(and(eq(slackMessages.connectionId, call.connection.id), eq(slackMessages.channelId, str(input.channel))))
        .orderBy(desc(slackMessages.receivedAt))
        .limit(pageSize(input.limit));
      return json(
        rows.reverse().map((r) => ({
          ts: r.ts,
          from: r.kind === "sent" ? "the bot" : (r.senderId ?? "someone"),
          text: r.text,
          ...(r.threadTs ? { thread_ts: r.threadTs } : {}),
          at: r.receivedAt.toISOString(),
        })),
      );
    },
  },
  send_message: {
    description:
      "Send a message as the bot to a channel or conversation it is in (list_channels). Plain text or Slack's mrkdwn, up to 4,000 characters. Answer in a thread with thread_ts (for a direct message, the reply_thread_ts of what you were told). With steps, the answer shows as Slack's agent UI: a card for each step you took (a tool you used, a search you ran) with its status, then the text.",
    input: {
      properties: {
        channel: channelInput,
        text: { type: "string", minLength: 1, maxLength: MESSAGE_MAX },
        thread_ts: { type: "string", maxLength: 32, description: "The ts of the message to answer in a thread." },
        steps: {
          type: "array",
          maxItems: 20,
          description: "What you did to answer, in order. Shown as task cards before the text; needs thread_ts.",
          items: {
            type: "object",
            properties: {
              title: { type: "string", minLength: 1, maxLength: 150 },
              status: { type: "string", enum: [...STEP_STATUS], description: "Default complete." },
              details: { type: "string", maxLength: 2000 },
              output: { type: "string", maxLength: 2000 },
            },
            required: ["title"],
          },
        },
      },
      required: ["channel", "text"],
    },
    async run(input, call) {
      const text = str(input.text);
      const channel = str(input.channel);
      const threadTs = str(input.thread_ts) || null;
      const steps = Array.isArray(input.steps) ? (input.steps as Record<string, unknown>[]) : [];
      if (steps.length > 0 && threadTs) {
        const streamed = await streamAnswer(call, channel, threadTs, text, steps);
        if (streamed) {
          await keepSent(call, channel, streamed, threadTs, text);
          return { content: `Sent with ${steps.length} steps (message ${streamed}).`, data: { ts: streamed } };
        }
      }
      const answer = await slackCall<SlackAnswer & { ts?: string; channel?: string }>(
        call.http,
        call.secret,
        "chat.postMessage",
        { channel, text, ...(threadTs ? { thread_ts: threadTs } : {}) },
        true,
      );
      await keepSent(call, answer.channel ?? channel, answer.ts, threadTs, text);
      return { content: `Sent (message ${answer.ts ?? "?"}).`, data: { ts: answer.ts ?? null } };
    },
  },
  add_reaction: {
    description:
      "React to a message with an emoji, as the bot (for example eyes, white_check_mark). Optional: only when a reaction says it better than a reply. The app needs the reactions:write permission.",
    input: {
      properties: {
        channel: channelInput,
        ts: { type: "string", minLength: 1, maxLength: 32, description: "The ts of the message to react to." },
        emoji: { type: "string", minLength: 1, maxLength: 60, description: "The emoji's name, without colons." },
      },
      required: ["channel", "ts", "emoji"],
    },
    async run(input, call) {
      const emoji = str(input.emoji).replace(/^:|:$/g, "");
      await slackCall(
        call.http,
        call.secret,
        "reactions.add",
        { channel: str(input.channel), timestamp: str(input.ts), name: emoji },
        true,
      ).catch((error) => {
        if (error instanceof NativeError && error.message.includes("already_reacted")) return;
        throw error;
      });
      return { content: `Reacted with :${emoji}:.` };
    },
  },
};

/**
 * One answer as Slack's streamed agent message: a task card per step, then the text, closed at once. The message's
 * `ts`, or null when Slack won't stream here (an app without the agent view): the caller posts it plainly.
 */
async function streamAnswer(
  call: NativeCall,
  channel: string,
  threadTs: string,
  text: string,
  steps: Record<string, unknown>[],
): Promise<string | null> {
  const [heard] = await call.db
    .select({ senderId: slackMessages.senderId })
    .from(slackMessages)
    .where(
      and(
        eq(slackMessages.connectionId, call.connection.id),
        eq(slackMessages.channelId, channel),
        eq(slackMessages.kind, "message"),
      ),
    )
    .orderBy(desc(slackMessages.receivedAt))
    .limit(1);
  const chunks = [
    ...steps.map((step, i) => {
      const status = STEP_STATUS.find((s) => s === step.status) ?? "complete";
      return {
        type: "task_update",
        id: `step-${i + 1}`,
        title: str(step.title).slice(0, 150),
        status,
        ...(str(step.details) ? { details: str(step.details) } : {}),
        ...(str(step.output) ? { output: str(step.output) } : {}),
      };
    }),
    { type: "markdown_text", text },
  ];
  try {
    const started = await slackCall<SlackAnswer & { ts?: string; channel?: string }>(
      call.http,
      call.secret,
      "chat.startStream",
      {
        channel,
        thread_ts: threadTs,
        chunks,
        ...(heard?.senderId ? { recipient_user_id: heard.senderId } : {}),
        ...(call.connection.accountId ? { recipient_team_id: call.connection.accountId } : {}),
      },
      true,
    );
    if (!started.ts) return null;
    await slackCall(
      call.http,
      call.secret,
      "chat.stopStream",
      { channel: started.channel ?? channel, ts: started.ts },
      true,
    );
    return started.ts;
  } catch (error) {
    if (error instanceof NativeError && error.code === "connector.refused") return null;
    throw error;
  }
}

/**
 * The "is thinking…" Slack shows in a direct message while an agent works (cleared by Slack when the bot answers, or
 * after two minutes). Best effort: a channel, or an app without the agent view, just doesn't show one.
 */
export async function setSlackThinking(http: typeof fetch, secret: ConnectionSecret, heard: SlackHeard) {
  if (heard.channelType !== "im") return;
  await slackCall(http, secret, "assistant.threads.setStatus", {
    channel_id: heard.channelId,
    thread_ts: heard.threadTs ?? heard.ts,
    status: "is thinking…",
  }).catch(() => {});
}

/** The text of one message (what a reaction was put on), or "" when Slack won't say. Best effort. */
export async function slackMessageText(http: typeof fetch, secret: ConnectionSecret, channel: string, ts: string) {
  const answer = await slackCall<SlackAnswer & { messages?: { text?: string }[] }>(
    http,
    secret,
    "conversations.history",
    {
      channel,
      latest: ts,
      oldest: ts,
      inclusive: true,
      limit: 1,
    },
  ).catch(() => null);
  return (answer?.messages?.[0]?.text ?? "").slice(0, MESSAGE_MAX);
}

/** A message the bot sent, kept beside what it heard. */
async function keepSent(
  call: NativeCall,
  channel: string,
  ts: string | undefined,
  threadTs: string | null,
  text: string,
) {
  if (!ts) return;
  await call.db
    .insert(slackMessages)
    .values({
      orgId: call.connection.orgId,
      connectionId: call.connection.id,
      channelId: channel,
      channelType: channel.startsWith("D") ? "im" : "channel",
      ts,
      threadTs,
      senderId: call.connection.accountLabel,
      text: text.slice(0, MESSAGE_MAX),
      kind: "sent",
    })
    .onConflictDoNothing()
    .catch(() => {});
}

export const slack: NativeService = {
  tools,
  async account(secret, http) {
    const me = await slackCall<SlackAnswer & { team?: string; team_id?: string; user?: string }>(
      http,
      secret,
      "auth.test",
    );
    if (!me.team_id) throw new NativeError("connector.refused", "That token isn't a Slack app's bot token.");
    return { label: me.user ? `${me.team ?? "Slack"} (@${me.user})` : (me.team ?? me.team_id), id: me.team_id };
  },
};
