# 0303. A browser profile as a personal device

- Status: Proposed (addendum 2026-12-22: the code carries the owner's agents, see the last section)
- Date: 2026-12-12
- Builds on ADR 0025 (connected computers), ADR 0040 (the agent's browser), ADR 0110 (shared profiles) and ADR 0250 (who wrote a message)
- Amended by: ADR 0304, addendum of 2026-12-14 (§5: every site is the installation's own, and local origin approval
  only asks for a site the person keeps from the extension in the browser)

## Context

A person wants help with a tab in the browser where they already signed in. Copying the profile would expose
unrelated accounts. Giving the extension a computer token would also give a browser access to operations designed
for a runner. The person may have several browser profiles or use a different device to ask for help.

## Decision

1. Each installation pairs with one workspace as a personal browser. A member with `pair_computers` creates a
   five-minute single-use code in Settings › Devices. The browser exchanges it for its own bearer credential.
   Both secrets are random and only their hashes are stored by the server. A new browser has no agent grants.
   Only its owner can see it, give it agents or disconnect it. Leaving the workspace deletes the browser.
   Deleting an agent revokes its grants and cancels its pending browser actions. A workspace reset
   ([ADR 0201](0201-resetting-a-workspace.md)) keeps the owner's pairing and clears all agent grants and calls.
2. The person asks an authorized agent in their direct conversation in the app. The browser credential gives
   no access to messages, account settings, files, terminals, runners or the model API. The extension handles
   tab sharing, approvals and taking control back. The agent uses `personal_browser` through the Tool Gateway
   with `browser:use`, only on the owner's request in that DM. A routine, a shared channel, another person's
   request or a relayed message cannot borrow the profile. Ordinary `browser_*` tools stay on the agent's computer.
3. One authenticated long poll at a time reports presence. An action has a random id, a two-minute deadline and
   a single transition from pending to offered, then to started after local checks. A rejection can end the
   offer directly. The extension needs fresh server authorization before every action. Cancellation, expiry,
   disconnection, pausing and removing the agent invalidate pending work. An ambiguous failure does not trigger
   automatic replay. The browser may already have acted before a cancellation arrived.
4. Replicas exchange wake-ups by id. The command and reply are sealed separately with a purpose-specific key
   and the workspace, browser, agent, run, call and direction as associated data. The unlogged mailbox holds one
   call per browser. Its row is removed on completion, with the grant or by the expiry sweep. The usual tool
   transcript and audit rules still apply. Text from a page is untrusted. A requested screenshot is a tool image.
5. The extension limits each agent to the tabs the owner shared with it or allowed it to open. The agent's site
   list and local origin approval both apply. Page code is packaged with the extension. There is no remote script
   or general browser protocol command in the contract. The person sees which agent is acting and can take over.
   The sharing gesture authorizes routine actions in that tab, subject to the checks in
   [ADR 0304](0304-browser-autonomy.md).

## Consequences

The browser must be running and able to reach the server. A local install can use a loopback server. Other
connections require HTTPS. The browser keeps the site's login. Content the person authorizes the agent to read
may reach the workspace backend and its configured AI provider. A person who wants to keep a page private
leaves that tab unshared.

## Addendum 2026-12-22: the code carries the owner's agents

Agents were chosen after pairing, and the extension sent the person to the web app for it. Somebody who uses a server of
their own through the desktop app is signed in there and not in that browser, so the last step of connecting ended at a
sign-in page. This amends §1: "a new browser has no agent grants".

1. **The agents come before the code.** Settings › Devices asks for them first, all off, and makes the code with that
   choice (`agentIds` in `POST …/browsers`). The server checks them as it does for a connected browser and keeps the
   grants on the pending row, and the exchange returns the ones still allowed then. The browser is ready as it connects.
   A code made without agents (an older app) still asks in the app once the browser joins.
2. **A pending code is no browser.** Its row already holds grants, so the agents' tools skip every row whose code was not
   used yet (`browsersForRun`). An expired code takes its grants with it.
3. **The way back to the app is the app the person uses.** A code made in the desktop app says so (`desktopApp`, kept on
   the row and returned to the extension with its profile). "Ask in the app" and "Manage access" then open the server's
   own `/desktop/back` page, whose fragment holds the app's link to that conversation or to Devices. The desktop app
   takes only a server it has, a workspace's id and an agent's id from the link, and builds the address itself. The page
   also offers the same place in the browser, for a computer without the app. A link carries no credential.
4. **The extension says what it was given.** It names its place in the app and tells a sign-in code ("Open on another
   device") and a server at a plain http address apart from an incomplete code. The app says beforehand that the
   extension needs an https address when the server has none.

The extension updates from the Chrome Web Store at its own pace and servers at theirs. A server without `desktopApp`
opens on the web as before, and the published extension already takes a browser that comes with its agents.
