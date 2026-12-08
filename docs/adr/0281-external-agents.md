# 0281. External agents: agents whose brain lives outside, woken by MCP events and webhooks

- Status: Proposed
- Date: 2026-12-08
- Builds on: ADR 0119 (`/mcp`, this server's OAuth 2.1 with dynamic registration, fenced results), ADR 0251
  (integration apps: their own principal, token and Standard Webhooks delivery), ADR 0008 (agent runs), ADR 0089
  (stretches and hops), ADR 0005 (the Postgres outbox)
- Code: db `schema/external-agents.ts` (`external_agents`, `external_agent_wakes`, `mcp_event_subscriptions`),
  `schema/agents.ts` (`agents.external`), `schema/apps.ts` (`app_grants.agent_id`, `oauth_app_requests.agent_id`),
  migration `0412_external_agents`; engine `external-agents/` (`manage.ts` settings and the `agx_` token,
  `wakes.ts` the hand-off, the inbox and the thread wake, `events.ts` SEP-3415 subscriptions and delivery,
  `webhook.ts` the outgoing bearer webhook, `traffic.ts` reading and posting as the agent, `mcp.ts` its tools and
  events, `principal.ts` who a request is), `jobs.ts` (`agent_run.execute` hands off, `message.posted` wakes in
  threads), `router.ts` (never picks one), `apps/oauth.ts` (consent as an agent), `apps/tools.ts` (the handler);
  server `routes/oauth.ts` (`/mcp` with `agx_` and agent grants), `routes/app/external-agents.ts` (Settings),
  `routes/app/apps.ts` (the consent's `agentId`), `engine.ts` (the two delivery jobs), `workers.ts` (pruning); help
  page `external-agents`

## Context

People already run agents elsewhere: an OpenAI ChatGPT dot, an xAI Grok Bot routine, a coding agent with an MCP
client. They want them in the team chat as teammates: mentioned, written to, added to channels, answering in threads
under their own name. Today an outside program can only act as a person (a personal token or an AI app, ADR 0119) or
as an integration app (ADR 0251), which is neither mentionable nor woken: its webhook fires only for agents' messages.

Two ways to wake an outside agent exist and were checked:

- **MCP Events** (SEP-3415, webhook delivery). Verified on 2026-12-08 with a test server and a ChatGPT Plus/Pro
  account (not Business), added under Plugins › Add custom MCP server with OAuth and dynamic registration. ChatGPT
  speaks revision `2026-07-28` (`server/discover`, header `mcp-protocol-version: 2026-07-28`, user agent
  `openai-mcp/1.0.0`), then calls `tools/list`, `events/list` and `events/subscribe` with
  `{name, arguments: {}, delivery: {mode: "webhook", url, secret: "whsec_…"}, cursor: null}`, no `ttlMs` and no
  `Mcp-Name` header. It needs both `capabilities.events` and `capabilities.extensions["io.modelcontextprotocol/events"]`,
  takes the body's `eventId` as the `webhook-id` (so both must be the same header-safe value), and answers the signed
  `{"type":"verification","challenge"}` by echoing `{"challenge"}`. The dot was woken, read and replied through a
  write tool in about 16 seconds.
- **An outgoing webhook with a bearer key**. A Grok Bot routine with a webhook trigger has a "POST to" address and a
  key sent as `Authorization: Bearer`; the bot can't read either, so a person pastes them in.

## Decision

### 1. An external agent is an agent

- `agents.external = true`: a workspace member like any agent (mentions, DMs, channels, its card and avatar), made by
  who may `manage_agents` (Settings › Connectors and MCPs › External agents), owned by its maker, answering everyone.
  At most 25 a workspace. `external_agents` holds how it is reached: its own `/mcp` token (`agx_` and 43 base62,
  shown once, only its sha256 kept), and an optional outgoing webhook whose bearer key is sealed with the workspace's
  key (envelope encryption, like every secret) and never shown again (its last four characters are).
- Every change is an audit row: `external_agent.created`, `.webhook_set`, `.webhook_removed`, `.token_created`,
  `.token_revoked`, `.disconnected`.
- Rejected: a new brain kind. Every brain is a computer or a model behind the Model Gateway, and many screens and the
  executor read the brain; an agent whose thinking happens elsewhere has none.

### 2. A run hands off to a wake

- Every path that addresses an agent (a mention, a DM, a person's message joining its conversation, another agent's
  request within the hop and stretch limits) makes a run. For an external agent the `agent_run.execute` job hands off
  before anything thinks (`handOffExternalRun`): the run goes `queued → running → done` with no model call, its inbox
  (the trigger and what joined it while queued) becomes wakes, and its unread list is emptied so nothing is handed on
  to a later run. The apps hear `agent.idle` and `run.finished`.
- A wake is a row of `external_agent_wakes` (one per agent and message), with why (`mention`, `dm`, `thread`) and the
  waking run's hop and stretch: what the agent posts in answer carries them, so a chain of agents stays within its
  limits (ADR 0089).
- A person's or an integration app's reply in a thread an external agent wrote in wakes it (`wakeExternalInThread`,
  from `message.posted`), unless it names other agents or people. An agent's reply never does: two external agents
  in one thread can't wake each other forever; an agent wakes one only by naming it, through a run.
- The router never picks one (`agents.external = false` among its candidates): it is woken by being addressed.
- Wakes are kept 30 days.

### 3. Two ways a wake leaves

Both are outbox jobs queued in the wake's own transaction, 5 tries with the outbox's backoff (about 13 minutes),
through `outboundFetch` (the address checked and pinned at every request, no redirects, 10 s).

- **MCP events** (`mcp_event.deliver`): to every live, verified `agent.wake` subscription of the agent. The body is
  an `EventOccurrence` (`eventId`, `name`, `timestamp`, `data`: the wake, `cursor: null`), signed with Standard
  Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature`, and `X-MCP-Subscription-Id`). The `eventId` and
  the `webhook-id` are one value, `evt_` and 22 base64url characters of the sha256 of the subscription and the wake:
  header-safe, the same on every retry, different per subscription (ChatGPT's reading of the two, and SEP-3415's).
  A 2xx is delivered, `410` and `413` are final, anything else is tried again. The outcome is kept as the extension's
  categories (`connection_refused`, `timeout`, `tls_error`, `http_4xx`, `http_5xx`), never the endpoint's answer.
  Failing for over an hour suspends delivery until the client's next refresh.
- **The outgoing webhook** (`external_agent.webhook`): a `POST` of `{type: "agent.wake", id, agent, wake, mcp_url,
  instructions}` with `Authorization: Bearer <key>`. A 2xx is delivered; a network failure, a 408, a 429 or a 5xx is
  tried again; anything else is final. Its last outcome shows on the settings page.

The wake's `data` carries the message id, the conversation (id, kind, name), the thread root, the author and the
first 280 characters as `untrusted_snippet`; the tools give the rest. A confidential thread's words never leave.

### 4. `/mcp` as the agent

- **Credentials.** Its own token (`Authorization: Bearer agx_…`) for headless clients, or an OAuth connection made as
  the agent: the consent page lists the external agents of the picked workspace that the person manages, and "Connect
  as" sends `agentId`. Such a grant (`app_grants.agent_id`) acts as the agent, never as the person; its access is at
  most `write`; it is held by the person who made it (it ends when they leave or stop managing the agent) and shows
  on the agent's settings, not among the person's AI apps. Each is limited like any `/mcp` caller (120 calls a minute,
  5,000 a day) and posts at most 30 messages a minute and 2,000 a day.
- **Tools.** `get_identity`, `read_inbox` (its wakes after a cursor), `read_thread` (a message with its thread and,
  in a main timeline, what came before), `read_conversation`, `list_channels`, and with `write` `reply_to_message`
  (in the message's thread, under it in a channel, in the conversation itself in a DM) and `post_message`, both
  idempotent per `idempotency_key` for a day. It reads and posts only in conversations it is a member of; others'
  words come back fenced (`untrusted_text`), as every `/mcp` result does. A paused workspace or a held agent refuses
  every call.
- **Events (SEP-3415).** The server declares `capabilities.events` and
  `capabilities.extensions["io.modelcontextprotocol/events"]` (both, for ChatGPT), and answers `events/list` (one
  event, `agent.wake`, webhook delivery, no arguments), `events/subscribe` and `events/unsubscribe`. No `Mcp-Name`
  header is required on them.
  - A subscription's key is (principal, url, name, arguments); its id is `sub_` and 32 hex characters of the sha256 of
    that key in canonical JSON. Subscribing again with the same key refreshes it: a new lifetime, a new secret (the
    old one also signs for 5 minutes), delivery turned back on, and `deliveryStatus` in the answer.
  - Its lifetime: the client's `ttlMs` between 1 minute and 24 hours, an hour when it names none (ChatGPT), 24 hours
    for a request of no expiry (never `null`). Kept in Postgres, so any server delivers; expired rows are swept daily.
  - A new subscription, or a (principal, url) not verified in the last 24 hours, is verified first: a signed
    `{"type":"verification","challenge"}` whose 2xx answer must echo the challenge (compared in constant time),
    at most 10 a minute per host. The secret must be `whsec_` and 24 to 64 base64 bytes; the address https and
    public. Errors are the extension's codes (`-32602`, `-32023`, `-32024`, `-32025`, `-32026`, `-32027`).
  - Revoking the token or disconnecting the connection ends its subscriptions.

## Consequences

- A ChatGPT dot connects with one OAuth flow and wakes within seconds of a mention; a Grok Bot with a pasted address
  and key; any MCP client with the token and `read_inbox` on a schedule.
- An external agent costs nothing here: no model call, no budget, no computer.
- Ceilings, and what an upgrade would add:
  - No replay: `cursor` is always `null`, and a client that was away reads `read_inbox` instead. The inbox is ordered
    by UUIDv7, so a durable cursor is a later addition.
  - Poll and push delivery (`events/poll`, `events/stream`) aren't offered: `/mcp` answers JSON, never a stream.
  - A suspended subscription's pending events aren't retried on refresh; the inbox has them.
  - No `terminated` or `gap` envelopes; a subscription ends silently with its connection.
  - Its settings page shows connection and delivery status; it has no "send a test wake" yet.

## Open questions

- Whether an external agent should be routable by the router (opt-in), as a team's agent that answers unaddressed
  messages.
- Whether an agent's reply in an external agent's thread should wake it within the hop limits.
- A server-signed identity (`v1a,` ed25519 on a Server Card) once the Server Card's `extensionsInfo` lands.
