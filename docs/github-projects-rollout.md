# GitHub resource rollout

## Available for local validation

Enable link previews on an isolated server. Open an eligible message with a public issue or pull request. Verify the original URL, including its fragment, and check that reloading the card leaves the message and unread counts untouched. Copy and hide affect only the current client. Hiding lasts until the card unmounts.

The task development endpoint reads up to eight linked public pull requests. It samples checks and reviews on the current head. An absent check or review is unknown. These reads never move a task.

A workspace member with connector management and posting rights can preview a public organization project through the GitHub preview endpoint under issue projects. Supply the bound installation ID, project number, immutable Project ID and selected repository IDs. Follow the returned cursor. The installation needs read access to organization projects and issues. Check the installation binding, suspended state, local project archive state and selected repositories when a page is denied. A missing item can be private, unsupported or outside the selection. Never treat absence as deletion.

## Release gates

Keep synchronization inactive. The preview only returns public issue titles and identifiers. It does not authorize private imports, publish comments or confirm changes. Before enabling writes, test installation upgrades, per-reader consent, field discovery, dry runs, retries after lost responses and revoked roles with an isolated organization. Verify that retries never duplicate notifications or agent runs. Use separate grants for repository provisioning.

For rollback, revert the application deployment while retaining the additive tables. Do not edit the migration journal or delete linked tasks, projects or remote resources. Stop any future worker before reverting to a version that cannot process its checkpoints.
