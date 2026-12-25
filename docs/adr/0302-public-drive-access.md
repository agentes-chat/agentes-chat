# 0302. Public Drive access

- Status: Amended by [0309](0309-file-only-public-links.md) for file selection, and 2026-12-25 (the operator ends one link, below)
- Date: 2026-12-13
- Supersedes [0300](0300-temporary-drive-links.md)

## Context

People need a page they can open without a workspace session. A publishing tool may need the bytes
of a JPEG at a URL ending in `.jpg`. Some workspaces run on a private network. A public handout
may need to stay available beyond a single review.

## Decision

Keep the selection, saved versions, permission checks, agent approval, token derivation, response
headers and logging rules in 0300. A single revocable credential controls all addresses for that
selection. The sharing control copies `/api/public-drive/<code>/view`, a standalone read-only
viewer. For a single file, `request_public_link` also returns `/api/public-drive/<code>/file.jpg`
or the corresponding suffix from the pinned media type. Other files download as attachments at
`/api/public-drive/<code>/file`. Collections have no direct file alias. Existing `/s/<code>` addresses
continue to serve media directly and open the viewer for other content.

An operator can configure `DRIVE_PUBLIC_URL` to point these addresses at a separate origin that
serves the public reads and static assets. It grants no sign-in or write permissions. The workspace
and the agent use the same configured origin.

The default is 24 hours from creation or renewal. Explicit durations from one minute to seven days
remain valid. Only an explicit choice of no expiration stores a null deadline. Changing the deadline
keeps the address and the selection. Expired links cannot be renewed. Revocation deletes the link,
including its saved item references. Each read still checks the publisher's authority and the
availability of the saved files.

The agent must obtain one-time approval even for a link that never expires. The reviewed snapshot
records the lifetime. Requests already pending when this change ships retain their original duration.

## Consequences

An unexpired URL can be forwarded. A link without a deadline may remain readable indefinitely.
Revocation stops future reads at all its addresses. Recipients can keep copies they already saved.
Reachability from outside a private network requires a publicly accessible host and routing.

## Amendment (2026-12-25): the operator ends one link

Whoever runs the server can end one link through the operator API (ADR 0056 §9) with a reason, and undo it.

- An ended link answers at every address as one that doesn't exist. The row stays, with when and why, because it is what
  refuses its file another link: publishing, changing the lifetime and revoking all answer `drive.link_ended` (403) with
  the reason. So revocation deletes a link only while the operator hasn't ended it.
- The row also outlives its own expiry and the cleanup. Deleting the file expires it instead of removing it: a restored
  file is still refused, and undoing the end never brings its access back.
- The sharing control shows whoever may share the file one line with the reason, and nothing to press. An agent that asks
  for a link hears the same, also when its approval was already waiting. The recipient learns nothing.
- A copy of the file, or the same file uploaded again, is another file. That is what a workspace's hold is for. The link
  still goes with the account that made it: once that account is deleted for good, so is the end.
