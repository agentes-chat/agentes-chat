# 0294. Outside runs read other people's data only through a server that scopes them

- Status: Accepted
- Date: 2026-12-11
- Builds on: ADR 0053 (who is behind a run, the run policy table), ADR 0173 (approvals levels), ADR 0181 (the caller
  statement, and its addendum of 2026-12-11), ADR 0252 (a run an outside person feeds reads nothing unasked)
- Code: engine `authority.ts` (`fedByInbound`), `routine-brief.ts` (`inbound`, `inboundVia`), `tools/run-policy.ts`
  (`outsideText`, `outsideRead`, `outsideOnce`, `outsideReadRefusal`), `tools/gateway.ts`, `approvals.ts`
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

1. **Outside text.** A run is fed by outside text (`outsideText`) when a plain webhook's call, an app's message, an
   email a routine's mailbox received (`email.received`) or a connector's event started it (`fedByInbound`). A
   connector event the team's own systems write opts out where it is defined (`internal`). Trusted webhooks,
   scheduled and manual routines, and every run a person started are not.
2. **Apps that keep other people's records** (`people` on a tool): by catalog group, every group but `dev`, `docs`,
   `product` and `social` (`TEAM_DATA_CATEGORIES`); a catalog entry or preset says otherwise where its group is wrong
   (chat apps that hold direct messages are people's; a design tool or public search data is not). A server by address
   with no preset, every mailbox and every database tool keep people's records. A test fixes the list, so a new
   connector is a deliberate choice.
3. **The hold.** In an outside run, a read of such an app (`outsideRead`) is a call only a person's yes runs, as
   `outsideWrite` is: a one-time card at "Sempre perguntar" and "Só o arriscado", no "Aprovar sempre", never a
   routine's own action, and refused with a reason at "Nunca perguntar" (`data.refusal` `outsideFed`). Its card stores
   `origin.outsideOnce`, so the sweep that frees cards when an agent moves to "never" keeps it.
4. **What reads unasked.** Built-in reads, the team's own apps, a connection an admin opened ("Conversas de fora podem
   ler", `connector_connections.open_to_outside`, audited as `connector.outside_opened` and `connector.outside_closed`),
   the mailbox or connection whose email or event started the run (`RoutineBrief.inboundVia`: that source is what its
   routine was set up to read), and a server that scopes such calls itself.
5. **Server self-scoping.** A server on `MCP_CALLER_IDENTITY` that declares
   `capabilities.experimental["chat.agentes/caller"] = { "fed": "scoped" }` in `initialize` gets the caller statement
   and keeps the rule of ADR 0181: serve a fed call only what belongs to its verified subject, else what you'd serve a
   stranger. Its reads run unasked in outside runs (`scopesOutside`), app runs included. The word is read from each
   listing (kept in `connector_connections.scopes_outside` for its screen and for a run that starts on pinned tools).
   A server that stops declaring it loses the exemption at its next listing. A server nobody listed can't claim it.
6. Approvals stay absolute: "Nunca perguntar" asks nothing, so a held read is refused there. Its reason tells the agent
   to answer from what the person shared or to report what it would look up.

No workspace toggle and no new environment variable. Everything is in core, for self-hosters too.

## Consequences

- A support agent on a desk answers from what the customer wrote, its instructions and the team's docs. A lookup in
  a CRM waits for its owner, or runs once an admin opens that connection, or always runs through a server that
  checks the customer itself.
- Inbound-email routines read their own mailbox as before, and ask before reading a CRM.
- An agent set to "Nunca perguntar" stops reading people-data apps in outside runs until an admin opens them. The
  changelog says so.

## Not done, and why

- Binding a run to the verified sender, and scanning arguments and results for other people's identifiers: heuristic,
  with false holds at "never", and core records no verified sender identity yet. Add binding when held reads on
  closed connections are common.
- An outbound check of the reply against what was read: a desk can keep its own (a reply refused when it names another
  conversation).
- Built-in workspace reads (`search`, `read_channel`) in outside runs still reach other conversations of the
  workspace. Next.
- Writes in email- and event-fed runs keep a routine's bounds (`outsideFed` unchanged). Widening it changes existing
  routines and needs its own decision.
- A computer's own MCP servers (`local-mcp.ts`) still go by `outsideFed`.
