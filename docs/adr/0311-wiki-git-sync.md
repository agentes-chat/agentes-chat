# 0311. Synchronize wiki pages with a Git repository

- Status: Proposed
- Date: 2026-12-18
- Amends: ADR 0023 (wiki pages and versions), ADR 0227 (Git hosts)

## Context

The wiki can import Markdown from a GitHub link, but that import is a one-time copy. Teams need to keep Markdown pages
usable in the wiki while editing and reviewing them with their existing Git tools. A two-way sync must preserve both
histories and must not silently publish a page to people who cannot read it in the workspace.

The workspace already connects to GitHub, GitLab, Bitbucket and Git servers (ADR 0227). A sync built around one host's
API would unnecessarily limit that model. The repository credential must stay server-side, and Git writes must use the
same host connection and permissions the workspace already has.

## Decision

### Repository and file mapping

- A workspace can connect one repository, branch and directory to its wiki. The directory defaults to `wiki/`; the
  branch defaults to the repository's default branch. The connection is explicit and can be paused or removed.
- A Markdown file maps to one wiki page. Its relative path maps to the page's folder and its filename maps to its
  title. A stable mapping row stores the page id, repository path, last observed Git object id and the last common
  content. Renames update that mapping instead of creating a second page.
- Frontmatter may carry only wiki metadata already represented by the page model (title, tags and aliases). Unknown
  frontmatter is kept as Markdown content or left byte-for-byte intact where the format permits; sync must never
  discard someone else's frontmatter.
- Only Markdown is synchronized in the first version. Attachments, binary files, wiki access rules and Git submodules
  are out of scope.

### Two-way sync and conflicts

- A sync first fetches the configured branch, then compares each file with its saved common base and the current wiki
  page. Unchanged sides take the changed side. Changes on both sides are merged only when their edited line ranges do
  not overlap.
- An overlapping change is a conflict. Keep the wiki page unchanged, save the remote version and common base as
  conflict data, and stop syncing that file until a member resolves it. The member can keep the wiki version, keep the
  repository version, or edit a merged version. Other files in the same sync continue.
- A Git push uses the fetched branch head as its expected parent. If the head moved before the push, fetch and retry
  once; a second race becomes a conflict. Never force-push or overwrite a newer branch head.
- Multiple page changes in one run are one commit with a generated, plain commit message. The commit author is the
  workspace connection, not an individual member. Wiki saves remain versioned and audited as they are now.
- A deleted or moved Git file is not automatically trashed or moved in the wiki. Report it as a pending removal for a
  member to confirm. A wiki deletion is similarly proposed to Git and requires confirmation before removing a file.

### Scheduling, access and safety

- Members with `edit_wiki` and permission to write to the selected repository can run sync now. An optional schedule
  checks for remote changes and publishes local changes at a modest interval; it can be paused independently of the
  connection.
- The server stores only repository identity, branch, path and sync metadata. Existing connector credentials are used
  for Git operations and are never returned to an app.
- A page with a restricted audience, agent-only visibility, or a limited editor list cannot be synchronized. Git
  repository permissions are outside the wiki's audience model, so exporting those pages could disclose them.
- A repository disconnect leaves wiki pages and their history intact. Removing sync metadata never deletes Git files.
- Sync status reports last successful sync, pending changes, conflicts and connection errors without including page
  content in logs.

## Consequences

- The implementation needs a per-workspace sync configuration and per-file base metadata, plus a conflict state that
  survives restarts. It should use the existing host abstraction rather than hard-code GitHub API calls.
- The first connection must make clear which branch and folder are selected and show the initial file/page mapping
  before enabling writes. Existing one-time imports remain independent of this sync.
- Non-overlapping three-way merges reduce routine conflicts. Conflicts remain visible and block only their own files;
  no side is silently discarded.
- Automatic deletion is deliberately excluded because a transiently incomplete remote tree must not trash wiki data.

## References

- [GitHub REST API: repository contents and optimistic updates](https://docs.github.com/en/rest/repos/contents)
- [Git: merging changes](https://git-scm.com/docs/git-merge)
