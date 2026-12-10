# 0294. A tool its server marks as changing things is never approved for good

- Status: Accepted
- Date: 2026-12-09
- Amends: ADR 0015 (approvals), ADR 0173 (approvals level)
- Code: engine `packages/engine/src/connectors/mcp.ts` (the custom server's tool definition: `asksAlways`),
  `packages/engine/src/tools/types.ts` (`ToolDefinition.asksAlways`), `packages/engine/src/tools/gateway.ts`
  (`asksByChoice`); test `packages/engine/test/approve-always.test.ts`

## Context

A server connected by address marks its tools with MCP's standard annotations
(https://modelcontextprotocol.io/specification/2025-06-18/server/tools#tool-annotations). A tool marked
`destructiveHint: true` opens an approval card, and every card can be lifted. "Aprovar sempre" keeps the kind of call
for good, an agent set to "Nunca perguntar" asks for nothing, a routine's creator lets its own actions run, and a call
can be approved ahead.

Some servers mark a tool so that a person decides it. One example is a tool that records a person's standing
permission for something done later in their name. If a person may lift the card once, every later call is the
agent's, and the server cannot tell those calls from the person's own. The server also cannot fix this on its side:
it never sees the card. It has only the standard hints to say what it needs, and it should not have to name a client.

## Decision

1. **The standard hints decide it, both said.** A server's own tool whose listing says `destructiveHint: true` and
   `readOnlyHint: false` is one a person decides every time. A tool that leaves `readOnlyHint` unsaid keeps the
   ordinary rules. So do Composio's actions, which follow their own rules.
2. **Every call opens a card, and nothing lifts it.** Such a tool is sensitive whatever its stored level. It asks the
   way our own asking tools do (`asksByChoice`):
   - its card offers no "Aprovar sempre", and a rule kept for the whole tool before the server marked it covers nothing;
   - an agent set to "Nunca perguntar" still asks;
   - a routine's own actions and approval ahead never cover it.
3. **Only the listing decides.** The hints are read each time the tools are listed. A server that changes them gets
   the ordinary rules back at its next listing.

## Consequences

- Calls of such a tool are always a person's decision on that exact call. That costs a card on every call.
- A server that wants the old behaviour for a destructive tool leaves `readOnlyHint` unsaid.
- When an agent is set to "Nunca perguntar", its waiting cards are canceled (`releaseUnasked`). The run is told to call
  again, and the new call opens a new card. A card of such a tool can therefore be canceled, but it never runs without
  a person.
- Nothing is stored, and no setting or protocol extension is added.
