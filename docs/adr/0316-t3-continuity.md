# 0316. T3 Code delegated requests and follow-ups

Accepted. Extends [0315](0315-conversation-access.md) for personal T3 Code connections.

## Context

The first bridge response advances the worker cursor. Delegates can finish after that turn or while the owner is discussing another request. The worker cursor cannot identify which request a delegate is handling.

## Decision

The bridge keeps ownership of the first final answer. It asks the Orchestrator to pass the original message reference and the task constraints to delegates, designate one reporter per update and report progress, questions and completion in the original conversation. A delegate may report directly or hand the result back. Each thread needs the same authorized agent identity. No credential passes through chat.

Use request_message_id for task context. The server resolves the retained event for the agent and workspace. If supplied, wake_id must agree. Never infer a task from the latest event. The worker records its binding generation in the existing JSON source ledger after dispatch. Older requests require an existing matching read proof. Recheck the owner, source, settings, current identity and binding on access. A refreshed OAuth token may continue within the same verified grant family. A new link invalidates prior proofs. Expiration of the underlying request or cancellation ends follow-up authority.

For independent reads, list_channels and history use explicit current standing access and the owner's own DM. Legacy settings, a current-thread choice and one-off invitations confer no standing history. Use scoped reads for work that will be reported back. The model must keep independent work separate, as the MCP server cannot determine which thread supplied arbitrary text.

Only a verified personal connection with write scope can use reply_to_message for a retained request. While the bridge is answering, only interim updates are accepted. Subsequent replies recheck source visibility and credential validity in the posting transaction. The existing one-day deduplication window applies to each request and update key. The integration does not initiate arbitrary conversations, subscribe to private traffic or promise delivery across disconnected T3 environments. Workspace agents keep active-turn access. Dot and Grok retain their existing delivery paths.
