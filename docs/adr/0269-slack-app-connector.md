# 0269. A Slack app of the workspace's own, on the Telegram path

- Status: Proposed
- Date: 2026-11-30
- Extends: ADR 0170 (connectors of our own: Telegram's bot token, updates kept and routines fired), ADR 0016
  (connectors), ADR 0053 (routines fired by events)
- Code: engine `connectors/native/slack.ts` (the tools, the signature check, `ingestSlackEvent`), `native/index.ts`
  (`handleSlackWebhook`), `catalog.ts` (`slack-app`), `routines.ts` (`slack.message`); db `schema/connectors.ts`
  (`slack_messages`) and migration `0375_slack_messages`; server `routes/webhooks.ts` (`POST /api/webhooks/slack`)

## Context
Slack is already offered through Composio, as a person's own account. People also want to talk to an agent from Slack
as one talks to it on Telegram: a bot a workspace made, which people message and which answers.

## Decision
1. **A `native` catalog entry, `slack-app`, beside Composio's `slack`.** The Composio one acts as a person; this one is
   a bot. The workspace brings its own Slack app: no Slack app of the server's, nothing from the server's owner.
2. **Connected by two values**: the bot token (`xoxb-…`, `auth.test` names the workspace and checks it) and the app's
   signing secret, both sealed as any secret (`ConnectionSecret.signingSecret`). The account is the Slack workspace
   (`account_id` = its `team_id`).
3. **Events by one address.** Slack's Events API calls `POST /api/webhooks/slack` for every Slack app on the server.
   A call is Slack's when `X-Slack-Signature` matches a connected app's signing secret (HMAC-SHA256 of
   `v0:{timestamp}:{body}`, constant time, no older than five minutes); an event goes to the app of its `team_id`.
   Slack's `url_verification` is answered with its challenge. Rate-limited like the other webhooks.
4. **What is kept and what fires.** Only what is for the bot: a direct message to it (`message.im`) or a mention
   (`app_mention`). Each is kept once in `slack_messages` (`org_id`, connection, channel, `ts`, 30 days), with the
   bot's own sends, so a conversation reads back. The bot's messages and edits are dropped. A new message fires the
   routines whose trigger is `slack.message` (dedupe `slack:{connection}:{channel}:{ts}`), so an agent answers
   through a routine its creator set up, as on Telegram.
5. **Tools**: `list_channels` (`users.conversations`), `read_messages` (what was kept) and, with the write scope,
   `send_message` (`chat.postMessage`, in a thread with `thread_ts`). Nothing deletes or moderates, so nothing asks.
6. **Not built**: channel history beyond what mentions the bot, files, reactions, editing, Socket Mode, a Slack app
   installed through OAuth by the server (one-tap), the name of a sender (events carry only the user id).
