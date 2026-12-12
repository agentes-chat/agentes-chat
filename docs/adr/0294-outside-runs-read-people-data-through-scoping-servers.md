# 0294. Outside runs read other people's data only through a server that scopes them

- Status: Accepted
- Date: 2026-12-11
- Builds on: ADR 0053 (who is behind a run, the run policy table), ADR 0173 (approvals levels), ADR 0181 (the caller
  statement, and its addendum of 2026-12-11), ADR 0252 (a run an outside person feeds reads nothing unasked)
- Code: engine `authority.ts` (`fedByInbound`), `routine-brief.ts` (`inbound`, `about`, `within`),
  `routine-inbound.ts` (`ROUTINE_EVENT_TEXT`, `inboundOfRun`), `tools/about.ts` (`readsOnlyAbout`),
  `tools/run-policy.ts` (`outsideText`, `outsideRead`, `outsideOnce`, `outsideReadRefusal`), `tools/gateway.ts`, `approvals.ts`
  (`outsideRead` on the view, the level-change sweep), `connectors/catalog.ts` (`TEAM_DATA_CATEGORIES`,
  `keepsPeople`), `connectors/custom.ts` (`connectionKeepsPeople`), `connectors/mcp.ts` (`outsideFlags`,
  `scopesFed`), `connectors/connections.ts` (`setConnectionOpenToOutside`); web `ConnectorDialog.tsx` and
  `ApprovalItem.tsx` (`OutsideReadLine`); phone `connectors/OutsideRow.tsx`, `approvals/parts.tsx`
  (`ApprovalOutsideLine`); migration 0423

## Context

A chat desk relays customer messages to a routine's webhook. Its agent answers each customer and may ask a teammate
agent for help. Writes and code in such a run already wait for a person or are the routine's own actions (ADR 0252
addendum, `outsideWrite`). Reads did not: a connected app's read ran unasked. An agent whose key reaches many
customers' records (a CRM, a support desk, an operator's server) could be told by a crafted message to look up another
customer's records and put them in its reply, which leaves the workspace by itself.

Core cannot tell which record belongs to the person who wrote. It can tell which runs outside text started, and which
apps keep other people's records.

## Decision

1. **Outside text.** A run is fed by outside text (`outsideText`) when a plain webhook's call, an app's message, or a
   routine event anyone outside could have written started it (`fedByInbound`): an email a routine's mailbox received,
   a message to the workspace's Telegram bot, a connector's event, a Sentry error, a pull request event unless people
   with write access wrote it from no fork. Every routine event takes a side in `ROUTINE_EVENT_TEXT` (the type and a
   test force it for a new one); a connector event the team's own systems write opts out where it is defined
   (`internal`). Trusted webhooks, scheduled and manual routines, a deploy, an issue a person filed, and every run a
   person started are not.
2. **Apps that keep other people's records** (`people` on a tool): by catalog group, every group but `dev`, `docs`,
   `product` and `social` (`TEAM_DATA_CATEGORIES`); a catalog entry or preset says otherwise where its group is wrong
   (chat apps that hold direct messages are people's; a design tool or public search data is not). A server by address
   with no preset, every mailbox and every database tool keep people's records. So do meeting transcripts (Fireflies,
   Granola), calendars, error monitoring and logs (Sentry, Datadog, Grafana, Cloudflare's Workers logs, Jam),
   Atlassian (Jira Service Management's customer tickets) and spreadsheets (Google Sheets, Airtable). A test fixes the
   list, so a new connector is a deliberate choice.
3. **The hold.** In an outside run, a read of such an app (`outsideRead`) is a call only a person's yes runs, as
   `outsideWrite` is: a one-time card at "Sempre perguntar" and "Só o arriscado", no "Aprovar sempre", never a
   routine's own action, and refused with a reason at "Nunca perguntar" (`data.refusal` `outsideFed`). Its card stores
   `origin.outsideOnce`, so the sweep that frees cards when an agent moves to "never" keeps it.
4. **What reads unasked.** Built-in reads, the team's own apps, a connection an admin opened ("Conversas de fora podem
   ler", `connector_connections.open_to_outside`, audited as `connector.outside_opened` and `connector.outside_closed`),
   a server that scopes such calls itself, and a read about the requester (point 7).
5. **Server self-scoping.** A server on `MCP_CALLER_IDENTITY` that declares
   `capabilities.experimental["chat.agentes/caller"] = { "fed": "scoped" }` in `initialize` gets the caller statement
   and keeps the rule of ADR 0181: serve a fed call only what belongs to its verified subject, else what you'd serve a
   stranger. Its reads run unasked in outside runs (`scopesOutside`), app runs included. The word is read from each
   listing (kept in `connector_connections.scopes_outside` for its screen and for a run that starts on pinned tools).
   A server that stops declaring it loses the exemption at its next listing. A server nobody listed can't claim it.
6. Approvals stay absolute: "Nunca perguntar" asks nothing, so a held read is refused there. Its reason tells the agent
   to answer from what the person shared or to report what it would look up.
7. **Work about whoever wrote stays autonomous.** An outside run's brief names what it is about, only as a server or
   provider verified it (`RoutineBrief.about`, ADR 0181 addendum of 2026-12-11): the items that started it (the emails,
   their threads, a Sentry issue) and the one person who wrote them (a sender Gmail's DMARC verdict authenticated,
   Telegram's user id; a MillionSend event's sender never, as its webhook call is unsigned). A read of a people-data app
   runs unasked only when every argument, at any depth, is on a strict allowlist (`readsOnlyAbout`, applied by the
   gateway before the policy): one of these identifiers whole (a phone number in any format), where the item sits (an
   inbox's id, `within`, never alone), or a benign option with a safe value (`user_id: "me"`, a page size up to 100, a
   page or offset up to 1000, a format from a fixed list, a standard mailbox label, a list of field names), and at least
   one identifier is there. An email routine looking its sender up in a CRM (`{email: <sender>, limit: 10}`) and a desk
   reading the email that started it with Composio's defaults (`{message_id, user_id: "me"}`) run. Any other key or
   value is held as in point 3: another address or id, a search, a query, SQL, JQL, a filter or formula, free text, even
   when it mentions the run's identifiers (`not from:<sender>`, `... OR 1=1`, `-- <message id>`). An unverified From
   line, several senders in one run, a plain webhook's caller and an app's message name nobody, so those runs' reads all
   ask. The source a run came through is not freed whole: a support inbox's routine reads the email that started it, not
   the other customers' mail.

No workspace toggle and no new environment variable. Everything is in core, for self-hosters too.

## Consequences

- A support agent on a desk answers from what the customer wrote, its instructions and the team's docs. A lookup in
  a CRM waits for its owner, or runs once an admin opens that connection, or always runs through a server that
  checks the customer itself.
- Inbound-email routines read the email that started them and look up its verified sender (a CRM, payments, a desk)
  with no card. Reading other mail of the same inbox, or anyone else's records, asks.
- Existing automations whose lookups name someone other than the verified requester, or whose mailbox gives no
  verdict (IMAP, Outlook), get a card per read, and at "Nunca perguntar" those reads are refused until an admin opens
  the connection. Shipping needs the owner's sign-off, a changelog line and a notice to existing workspaces.

## Not done, and why

- Scanning results for other people's identifiers: a read about the requester may still return records that name
  others (a CRM contact's company). Arguments are matched exactly against an allowlist, never read for meaning: a tool
  that needs any other option (an attachment's id, a cursor, an organization's slug) asks, never freed by mistake.
- MillionSend's connector events name no sender: its MCP's `create_webhook` neither takes nor returns a signing
  secret, so the hook's call is unsigned. Registering the hook with a secret core keeps (MillionSend's REST API takes
  one) and checking its Standard Webhooks signature would let a DMARC-aligned `sender_trust` count.
- IMAP and Outlook give no sender verdict in what core reads (`MailSummary.fromVerified`), so their senders are
  never named. Reading `Authentication-Results` from IMAP headers would add them.
- An outbound check of the reply against what was read: a desk can keep its own (a reply refused when it names another
  conversation).
- Built-in workspace reads (`search`, `read_channel`) in outside runs still reach other conversations of the
  workspace. Next.
- Writes in email- and event-fed runs keep a routine's bounds (`outsideFed` unchanged). Widening it changes existing
  routines and needs its own decision.
- The agent's computer is the ceiling of this decision: code, commands, the signed-in browser, CLIs and the
  computer's own MCP servers (`local-mcp.ts`) still go by `outsideFed`, so an email- or event-fed run can read a CRM
  through the browser or `curl` at the agent's own level. Next: hold a computer's reads of signed-in apps in
  `outsideText` runs the same way, or keep such runs off a signed-in computer.
- A widget's refresh returns before the run policy's outside checks (`widgetRunPolicy`); widgets are scheduled, so no
  outside text feeds them today.
