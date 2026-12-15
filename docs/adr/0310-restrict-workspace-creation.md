# 0310. Restricting who creates workspaces on a self-hosted server

- Status: Proposed
- Date: 2026-12-15
- Builds on [0078](0078-early-access.md) and [0004](0004-configuration.md)

## Context

Sign-up (`ALLOW_SIGNUP`) decides who gets an account, but any account may then make workspaces through
`POST /api/app/organizations`. On a self-hosted server that serves one team, an operator who lets people
sign up, or who invites them to a workspace, has no way to stop those people from starting workspaces of
their own. The only check on creation is early access (ADR 0078 §4), and it applies on agentes.chat Cloud
alone.

## Decision

A new variable, `ALLOW_WORKSPACE_CREATION` (default `true`, so nothing changes for anyone who leaves it
unset). When it is off, only the installation's owner, the pinned first account (`pinnedOwner`), may make a
workspace. The first workspace of a new installation is still made by that account. Everyone else joins
workspaces through invitations, which do not go through creation.

The rule is one function, `workspaceCreationClosed` in `packages/engine/src/organizations.ts`, read from
`WorkspacePolicy.creationOpen`:

- `newWorkspace` refuses with 403 `org.create_disabled` before `createOrganization` runs, so every path that
  makes a workspace for a person is covered, and the day's rate limit is released as for other refusals.
- `canCreateWorkspace` returns false, so `GET /me` carries `canCreateWorkspace: false`. The web, desktop
  (which loads the site) and phone apps already hide "New workspace" on that value, so no screen changes.

The variable is read at boot with the rest of the configuration. It is separate from early access, which
keeps its meaning on Cloud, and it is checked first, so it wins when both apply.

## Consequences

An operator can keep a self-hosted server to the workspaces it invites people into. The installation's owner
is the one account that can still add workspaces, and it stays so after a workspace is deleted. A member who
belongs to no workspace and is not the owner sees the same "can't create" state the apps already show for
invitation-only sign-up, whose wording mentions early access. Operators who need a different message can
follow up; the server answer is a distinct code, `org.create_disabled`.
