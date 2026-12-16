# 0315. Resolve GitHub references per reader

## Context

Messages, Tasks and Development can refer to the same issue. A URL establishes neither permission nor synchronization intent. Workspace installation, verified identity and personal Git access have different audiences (ADR 0156).

## Decision

Parse references before applying the generic preview limit. Retain original destinations and use canonical keys only for grouping. A URL never identifies a synchronized item. Join verified provider IDs within organization and connection, with Project membership separate from work item identity.

Check message provenance (ADR 0278) or task access before reading. Anonymous API reads can only return public data. Private reads require current installation scope, explicit consent, verified user identity and object access on every request. Until all checks are available return no private card. Never fall back to an installation or coding token.

Keep reads free of message and agent effects. Synchronization requires independent project configuration. Recheck authorization at every write checkpoint and reconcile ambiguous creates before retrying. Private discussion is never an input to synchronization.

## Consequences

Failures leave the original URL usable. Public API budgets can limit coverage. An installation upgrade alone cannot enable private cards or outbound synchronization.
