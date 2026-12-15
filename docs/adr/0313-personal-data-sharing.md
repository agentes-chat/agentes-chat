# 0313. Sharing personal agent results

This extends ADR 0283 for text answers to an owner's explicit channel mention. Execution permissions, computer isolation and the allowed conversation context remain separate. No policy enables a tool, authorizes an external service, or grants access to a channel.

## Source and destination

The gateway records the trusted tool identity for each private read, including the connection when present. A command invoked through code execution belongs to that category regardless of its text. A failed file read is excluded only when its entire result and error have been discarded. Other errors may contain private data. Unverified providers cannot opt in by returning a source name.

The owner chooses Private (default), Ask before sharing, Trusted channels, or Anywhere I ask in Agents > Settings > Data sharing. A tool inherits from its connection, then its category, then the default. All sources must allow the specific destination. A workspace administrator can impose an additional ceiling without seeing private tool names or previews. Neither existing agents nor new agents receive implicit exceptions.

## Delivery

The run remains private for other outputs. Only the final sanitized text can go to the original destination under the sharing rules. Attachments and internal work details are excluded. The server checks the owner, invocation, current workspace and channel access, tool grants, connection, thread confidentiality, audience and policy revision. A widened audience or changed rule falls back to private delivery when permitted. The channel receives a neutral notice after private delivery. Revocation of mandatory access stops delivery.

The owner sees the exact text and audience in Inbox for up to 15 minutes. The server accepts a decision and an id, never a replacement text or destination. It serializes decisions, rechecks permissions, records an audit entry and removes resolved preview content. Expired previews cannot be shared. The pending query clears their text on the owner's next visit.

Migration 0480 follows 0479. It retains the previous procedure for normal audience narrowing. Apply it before serving new code. Older servers continue to enforce private execution bounds and cannot resolve new previews.
