# 0297. A browser profile as a personal device

- Status: Proposed
- Date: 2026-12-12
- Builds on ADR 0025 (connected computers), ADR 0040 (the agent's browser), ADR 0110 (shared profiles) and ADR 0250 (who wrote a message)

## Context

A person wants help with a tab in the browser where they already signed in. Copying the profile would expose
unrelated accounts. Giving the extension a computer token would also give a browser access to operations designed
for a runner. The person may have several browser profiles or use a different device to ask for help.

## Decision

1. Each installation pairs with one workspace as a personal browser. A member with `pair_computers` creates a
   five-minute single-use code in Settings › Devices. The browser exchanges it for its own bearer credential.
   Both secrets are random and only their hashes are stored by the server. A new browser has no agent grants.
   Only its owner can see it, give it agents or disconnect it. Leaving the workspace deletes the browser.
2. A grant lets that installation read and send text in the owner's direct conversation with that agent. The
   extension uses the ordinary DM and message services. It has no app session, account administration, file,
   terminal, runner or model API. The agent uses `personal_browser` through the Tool Gateway with `browser:use`,
   only on the owner's request in that DM. A routine, a shared channel, another person's request or a relayed
   message cannot borrow the profile. The agent's ordinary `browser_*` tools keep using its own computer.
3. One authenticated long poll at a time reports presence. An action has a random id, a two-minute deadline and
   a single transition from pending to offered, then to started after local consent. A rejection can end the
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
   Site access, tab sharing and approval for an individual action are separate decisions.

## Consequences

The browser must be running and able to reach the server. A local install can use a loopback server. Other
connections require HTTPS. The browser keeps the site's login. Content the person authorizes the agent to read
may reach the workspace backend and its configured AI provider. A person who wants to keep a page private
leaves that tab unshared.
