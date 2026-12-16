# 0315. Resolve GitHub references per reader

## Context

Messages, Tasks and Development can refer to the same issue. A URL establishes neither permission nor synchronization intent. Workspace installation, verified identity and personal Git access have different audiences (ADR 0156).

## Decision

Parse references before applying the generic preview limit. Retain original destinations and use canonical keys only for grouping. A URL never identifies a synchronized item. Join verified provider IDs within organization and connection, with Project membership separate from work item identity.

Check message provenance (ADR 0278) or task access before reading. Anonymous API reads can only return public data. Private reads require current installation scope, explicit consent, verified user identity and object access on every request. Until all checks are available return no private card. Never fall back to an installation or coding token.

Keep reads free of message and agent effects. Synchronization requires independent project configuration. Recheck authorization at every write checkpoint and reconcile ambiguous creates before retrying. Private discussion is never an input to synchronization.

## Consequences

Failures leave the original URL usable. Public API budgets can limit coverage. An installation upgrade alone cannot enable private cards or outbound synchronization.

## Operating limits

Private preview consent lasts up to one hour. A server process holds the encrypted grant in memory, loses it at restart and can revoke only its own copy. Each read checks identity, membership, installation, repository scope and resource access. A visible private card is checked again after one minute and on focus or reconnection. Private cards stay out of the shared query cache.

In the web project editor or the mobile project filter, a connector manager with posting access supplies the installation, public project number and node ID, and public repository node IDs. The first confirmation fixes the mode and destinations. Confirm each page separately. If the items change after preview, request a fresh preview. The same manager can resume with the saved cursor.

One-time import finishes on the last page. Inbound mode accepts remote titles. Two-way mode requires separate confirmation to publish changed workspace task titles. Divergent edits remain in conflict until reconciled. Restricted tasks and conversation tasks are excluded. No comments, descriptions or messages are transmitted.

Sync runs on confirmation. After interruption, the next attempt reads GitHub again. The delivery ID and one-minute write retry deadline persist in the database. GitHub can change between the last check and the mutation. The provider does not guarantee an atomic conditional write here.
