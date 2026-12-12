# 0294. Outside runs read other people's data only through a server that scopes them

- Status: Accepted
- Date: 2026-12-11
- Builds on: ADR 0053 (who is behind a run, the run policy table), ADR 0173 (approvals levels), ADR 0181 (the caller
  statement, and its addendum of 2026-12-11), ADR 0252 (a run an outside person feeds reads nothing unasked)
- Code: engine `authority.ts` (`fedByInbound`, `routineFedFromOutside`), `routine-brief.ts` (`inbound`),
  `routine-inbound.ts` (`ROUTINE_EVENT_TEXT`, `inboundOfRun`), `routine-hooks.ts` (`setRoutineHookTrusted`), `right-hand.ts`,
  `right-hand-seats.ts`, `context/rules.ts`, `tools/run-policy.ts` (`outsideFed`, `outsideRead`, `outsideOnce`, `outsideReadRefusal`), `tools/gateway.ts`, `approvals.ts`
  (`outsideRead` on the view, the level-change sweep), `connectors/catalog.ts` (`TEAM_DATA_CATEGORIES`,
  `keepsPeople`), `connectors/custom.ts` (`connectionKeepsPeople`), `connectors/mcp.ts` (`outsideFlags`,
  `scopesFed`), `connectors/connections.ts` (`setConnectionOpenToOutside`); web `ConnectorDialog.tsx` and
  `ApprovalItem.tsx` (`OutsideReadLine`); phone `connectors/OutsideRow.tsx`, `approvals/parts.tsx`
  (`ApprovalOutsideLine`); `personal-use.ts` (`personOfRun`), `vault/access.ts` (`vaultPersonOfRun`), `local-mcp.ts`;
  migration 0423

## Context

A chat desk relays customer messages to a routine's webhook. Its agent answers each customer and may ask a teammate
agent for help. Writes and code in such a run already wait for a person or are the routine's own actions (ADR 0252
addendum, `outsideWrite`). Reads did not: a connected app's read ran unasked. An agent whose key reaches many
customers' records (a CRM, a support desk, an operator's server) could be told by a crafted message to look up another
customer's records and put them in its reply, which leaves the workspace by itself.

Core cannot tell which record belongs to the person who wrote. It can tell which runs outside text started, and which
apps keep other people's records.

## Decision

1. **Outside text.** A run is fed by outside text (`outsideFed`) when a plain webhook's call, an app's message, or a
   routine event anyone outside could have written started it (`fedByInbound`): an email a routine's mailbox received,
   a message to the workspace's Telegram bot, a connector's event, a Sentry error, a pull request event unless people
   with write access wrote it from no fork. Every routine event takes a side in `ROUTINE_EVENT_TEXT` (the type and a
   test force it for a new one); a connector event the team's own systems write opts out where it is defined
   (`internal`). Trusted webhooks, scheduled and manual routines, a deploy, an issue a person filed, and every run a
   person started are not. Trust ("Vem de um sistema nosso", `routine_hooks.trusted`) is for a plain webhook only: a
   connector's event is outside text whatever its hook says (`inboundOfRun`), switching a routine to a connector's
   event turns its trust off, and the operator's switch refuses such a routine.
2. **Apps that keep other people's records** (`people` on a tool): by catalog group, every group but `dev`, `docs`,
   `product` and `social` (`TEAM_DATA_CATEGORIES`); a catalog entry or preset says otherwise where its group is wrong
   (chat apps that hold direct messages are people's; a design tool or public search data is not). A server by address
   with no preset, every mailbox and every database tool keep people's records. So do meeting transcripts (Fireflies,
   Granola), calendars, error monitoring and logs (Sentry, Datadog, Grafana, Cloudflare's Workers logs, Jam),
   Atlassian (Jira Service Management's customer tickets) and spreadsheets (Google Sheets, Airtable). A test fixes the
   list, so a new connector is a deliberate choice.
3. **The hold.** In an outside run, every call of such an app (`outsideRead`), whatever its kind, is a call only a
   person's yes runs, as `outsideWrite` is: a plain read, a read an admin set to ask or a tool marked destructive (both
   `sensitive`), a write (its answer carries a record), and a tool that runs any action (Composio's
   `COMPOSIO_PROXY_EXECUTE`, `COMPOSIO_REMOTE_WORKBENCH`, `COMPOSIO_REMOTE_BASH_TOOL`). It is a one-time card at "Sempre perguntar" and "Só o arriscado", no "Aprovar sempre", never a
   routine's own action, and refused with a reason at "Nunca perguntar" (`data.refusal` `outsideFed`). Its card stores
   `origin.outsideOnce`, so the sweep that frees cards when an agent moves to "never" keeps it. A routine's own
   action on such an app is held too: the routine's creator listed the tool, but outside text chose whose record it
   reaches.
4. **What reads unasked.** Built-in reads, the team's own apps, and exactly two exceptions among apps that keep other
   people's records: a connection an admin opened ("Conversas de fora podem ler", `connector_connections.open_to_outside`,
   audited as `connector.outside_opened` and `connector.outside_closed`; only a workspace admin, holding `configure`,
   who may also change that connection, sets it), and a server that scopes such calls itself
   (point 5). Nothing a call's arguments name frees it ("Considered and rejected").
5. **Server self-scoping.** A server on `MCP_CALLER_IDENTITY` that declares
   `capabilities.experimental["chat.agentes/caller"] = { "fed": "scoped" }` in `initialize` gets the caller statement
   and keeps the rule of ADR 0181: serve a fed call only what its signed claims and its own records tie to that call,
   else what you'd serve a stranger. Its reads run unasked in outside runs (`scopesOutside`), app runs included. The
   word is read from each listing (kept in `connector_connections.scopes_outside` for its screen and for a run that
   starts on pinned tools). A server that stops declaring it loses the exemption at its next listing. A server nobody
   listed can't claim it.
6. Approvals stay absolute: "Nunca perguntar" asks nothing, so a held read is refused there. Its reason tells the agent
   to answer from what the person shared or to report what it would look up.
7. **Plain words.** The connection's switch help and the card both say: "Runs started by a message from outside your
   team (email, Telegram, webhook…) ask before reading apps that hold other people's data. An admin can let this
   connection be read in those runs." The card names the app, and for an admin it carries the link that turns the
   switch on. The agent's refusal at "Nunca perguntar" says the same and tells it what to do instead.

8. **The rest of an outside run.** An email's or an event's run (`fedByInbound`) is bound as a plain webhook's is
   (`outsideFed`): a write to any connected app and code on the computer (`runsCode`, the computer brain's turn locked
   to our tools by `turnLock`, the computer's own MCP servers withheld) only with a person's yes or as the routine's
   own action; a web search or fetch only with a person's yes, since a fetched address can carry out what the run
   read; it answers for nobody (`routineFedFromOutside`), so the routine creator's personal connections and Vault
   items are out of reach (`personOfRun`, `vaultPersonOfRun`), and so are their rules (`ruleReaderOf`) and
   preferences, and on the right hand their seat on the computer (`runSeat`), their private rooms (`rightHandReader`)
   and the prompt block written for them, on the run its report wakes too. Wiki pages limited to people and another
   agent's setup (`read_agent`) are read with nobody's reach (`readsAsCreatorOf`), and sending a Drive file to an
   upload address (`send_file_to_url`) is held as a write is, since a record outside text wrote could carry that
   address. A mailbox stays usable as its grants say, since it is how such a run reads its email, and each of its
   calls is held (point 3).

No workspace toggle and no new environment variable. Everything is in core, for self-hosters too.

## Consequences

- A support agent on a desk answers from what the customer wrote, its instructions and the team's docs. A lookup in
  a CRM waits for its owner, or runs once an admin opens that connection, or always runs through a server that
  checks the customer itself.
- Inbound-email routines ask before reading the mailbox, even the email that started them, and before looking its
  sender up in a CRM, payments or a desk, until an admin opens that connection. The email's sender, subject and
  opening lines reach the run in its trigger without a read.
- Email- and event-fed routines now ask before a write to a connected app, code on the computer or a web search or
  fetch, as a webhook-fed routine does, unless it is the routine's own action on an app that keeps no one else's
  records; a computer-brain agent's turn in such a run is held to our tools. Their creator's personal connections,
  Vault items, rules, preferences and, on the right hand, seat and private rooms are out of reach.
- Existing automations that read such apps from an outside run get a card per read, and at "Nunca perguntar" those
  reads are refused until an admin opens the connection. Shipping needs the owner's sign-off, a changelog line and a
  notice to existing workspaces.

## Not done, and why

- Scanning results for other people's identifiers: an opened connection or a scoping server may still return records
  that name others. The admin who opens a connection, or the server, owns that line.
- An outbound check of the reply against what was read: a desk can keep its own (a reply refused when it names another
  conversation).
- Built-in workspace reads (`search`, `read_channel`) in outside runs still reach other conversations of the
  workspace, as they did before this decision. Next.
- The agent's browser on a model-brain agent: it is an internal tool, not code (`runsCode`), so an outside run still
  drives a signed-in browser at the agent's own level, as it did before this decision. Next: hold a browser's reads of
  signed-in apps in outside runs the same way, or keep such runs off a signed-in browser.
- The routine creator's reach still bounds where an outside run posts and which agents it reaches (`reach.ts`,
  `tell_agent`, `ask_agent`), so its means list the creator's teammates (`teammateMeans`), as they did before this
  decision; a routine has to report somewhere. `visible_to: requester` (`chosenAudience`) still limits what such a run
  writes to the creator: it only narrows who sees it.
- A widget's refresh returns before the run policy's outside checks (`widgetRunPolicy`); widgets are scheduled, so no
  outside text feeds them today.

## Considered and rejected

- **Freeing a read whose arguments name only the run's verified requester** (the sender of the email that started
  it, as the provider authenticated them, or the item itself). It was built and dropped before shipping: each tightening
  still left a way through. Matching argument values against the requester (by mention, then by whole
  value, then by a strict allowlist of keys and option values) kept meeting tools whose meaning core can't see: an id
  under an unknown key that selects another record, an option that widens a lookup, a search field that reads as an
  id, a provider whose sender verdict could be forged upstream (an unsigned connector hook). Each fix added more code
  and more inputs an attacker writes. What the arguments mean is the app's to know, so the line sits where core can
  hold it: per connection, by an admin, or inside a server that checks the caller itself. The brief records no
  requester, and no sender verdict is read for it.
