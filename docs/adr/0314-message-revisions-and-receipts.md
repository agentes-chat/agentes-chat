# 0314. Message revisions and device acknowledgements

## Versions and access

A message keeps its ID, position, creation date and thread. Its first version uses its creation time and later versions use strictly increasing edit times, all at millisecond precision. The database captures the channel membership when each version is first written, including messages inserted directly by a worker. There is no inference from historical read cursors. The first edit of a message predating snapshots preserves the previous text for the author only.

Only a human author who can still post may change text or file references. The server locks the message and checks the expected version before editing it. An edit replaces the current attachment set after the normal upload permission checks. Earlier revisions retain the previous text and file identifiers. The history endpoint checks current message visibility, channel access, membership at the time of each version and current reader membership. Restricted messages receive no public history. A tombstone or physical deletion removes versions and their acknowledgements together.

## Delivery and reading

Each signed-in device batches acknowledgement of the versions it actually received. A subsequent read requires the foreground view, the bottom of the message and at least 800 ms of exposure. A short preview of a forum post does not qualify as reading its full text. Repeated device acknowledgements use the first server timestamps for each reader and version. A batch carries the original account ID to prevent a session switch from attributing it to another account. Acknowledgements do not advance unread cursors. Bulk read and unread commands do not write or erase acknowledgements.

An administrator may disable collection and display for the workspace. Activity from an agent continues to use its separate run events. Realtime invalidations carry only the channel ID. Readers reload authorized summaries and an open history panel through normal access checks.

## Corrections

An edit leaves the message in place. Updating the search index, automatic reply excerpts and notifications does not dispatch a new agent invocation. A person can opt into a notification. The original agent mentions can be removed, but adding an agent name to an edit cannot grant an invocation. A running native turn receives its correction through the existing inbox with a reminder to avoid repeating effects. A withdrawn mention or a turn awaiting approval or input triggers cancellation. Outstanding source-bound approvals and unclaimed operations expire. Finished operations keep their evidence. External integrations retain their existing checks on edited invocations. They require a fresh explicit request when the original request can no longer be authorized.
