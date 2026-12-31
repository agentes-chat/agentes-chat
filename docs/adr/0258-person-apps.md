# 0258. Agents use the person's own apps, on every connected computer, through the accessibility tree

- Status: Accepted
- Date: 2026-11-26
- Amended: 2026-12-31, someone else's request asks the computer's person, who can turn that off (addendum below)
- Amends: ADR 0031 §7 (the owner's real desktop), §1a's `owner_desktop` and §15 for apps on a person's computer
- Builds on: ADR 0054 (the screen layer), ADR 0062 (the agent's own desktop), ADR 0255 (OS permission waits)
- Code: `packages/adapters/src/machine-protocol.ts` (`PERSON_APPS_PROTOCOL` 94, `apps.run`, `APPS_COMMANDS`, `AGENT_DESKTOP_VERSION`, `AGENT_DESKTOP_SHA256`, `hello.apps`), `apps/server/runner/apps.ts` (`AppControl`), `handlers.ts`, `daemon.ts` (`appsStop`), `packages/engine/src/desktop/person-apps.ts` (`apps_list`, `apps_read`, `apps_act`, `agentPersonAppsStatus`), `packages/adapters/src/runner-control.ts` (`ControlStatus.apps`, `apps.stop`), `apps/desktop/src/windows/Popover.tsx` (`AppUseRow`), `apps/desktop/scripts/fetch-agent-desktop.ts`, `.github/workflows/desktop.yml`

## Context

ADR 0031 §7 kept the person's real desktop behind two opt-ins, a session approval and a signed native helper we would write. Nobody turned it on, so an agent on a person's Mac or Windows computer could run commands and drive its own browser, but not use Mail, Finder, a spreadsheet or any app without an API. The product rule is now that a connected computer just works: an agent that may use it may use its apps.

`agent-desktop` (Vercel Labs, Apache-2.0, v1.3.1) is a Rust CLI that reads an app's accessibility tree (AX on macOS 13+, UI Automation on Windows 10 1809+, AT-SPI on Linux) as JSON with a ref per element (`@<snapshot>:eN`), and acts on a ref through the accessibility API without moving the pointer or taking focus ("headless", its default). Every command prints one JSON envelope with typed errors (`STALE_REF`, `AMBIGUOUS_TARGET`, `PERM_DENIED`, `POLICY_DENIED`) and whether a retry is safe. Its releases are archives with a `checksums.txt`; the macOS one carries a helper that must sit beside the binary.

## Decision

1. **On by default.** Every connected computer whose runner works as the person's own user (never system mode, where agents are their own users) serves the person's apps: macOS, Windows, and Linux with a graphical session. Every agent that may use that computer and run code (`desktop:use` with Run code, both default grants, the organization's code environment on) gets the tools. No switch, no per-app grant, no session approval. The commands switch doesn't gate it: using apps acts as the person, as ADR 0031 §12 says plainly.
2. **Shipped like agent-browser.** The desktop app carries `agent-desktop` (and `agent-desktop-macos-helper` on macOS) as Tauri sidecars, the pinned release checked against `AGENT_DESKTOP_SHA256`, re-signed with our Developer ID so macOS credits Accessibility to agentes.chat. A runner installed from the terminal downloads the same archive into `<runner home>/bin/agent-desktop-<version>/`, checked before unpacking.
3. **One command at a time, with the runner's flags.** `apps.run` names one of `APPS_COMMANDS` (reads, ref actions, `press` to one app, `launch`, `close-app`) and its arguments; the runner allows only its own flag list. Never `--headed` (real input), coordinates, pointer or held-key commands, `--force`, a window by id, `--activate`, sessions, the clipboard, the MCP server. The person's mouse and keyboard are never taken. Text to type goes on stdin.
4. **agentes.chat is never controllable.** An app named like ours (name, bundle id, executable) is refused, and so is the person's web browser (Chrome, Safari, Firefox, Edge, Arc and the rest, by name and bundle id): our web app runs there signed in as the person, under tab titles that don't name us ("#general · Acme"). Agents browse in their own browser. A read of either, or of any window whose title names agentes.chat (a snapshot's window or tree, a find's match path), is dropped, and a ref acts only when that agent's own snapshot of an allowed app gave it. An agent must never click its own approval. For the same reason `osascript` is refused (amended 2026-12-25): it shows the window that asks the person for a folder on a Mac without the app (ADR 0036 §8), and pressing "Allow" there would grant the agent what it asked for. Any other window `osascript` shows is refused with it. Names are checked without invisible characters, which the CLI skips when it looks an app up: a direction mark inside a refused name still reached the app. The CLI inherits none of its own `AGENT_DESKTOP_*` variables from the runner's environment.
5. **Approvals as the level says.** `apps_act` is sensitive except for calls that can't send, pay, publish or delete: typing, filling, focusing, scrolling, opening, and clicks on elements whose names carry none of those words in our 14 languages. A click on Send, Pay, Publicar or 削除, Enter or Delete pressed in an app, any shortcut with a modifier other than Shift (Mail sends on cmd+shift+d), and typed text with a line break ask a person at the default level; an agent that never asks never asks; one that always asks asks for every action. Where every command asks first, every action does.
6. **Seen and stoppable on the computer.** While an agent acts in an app the desktop app's menu bar says "<Agent> is using <App>" with Stop, and its icon wears the ring. Stop refuses that agent's next commands in the apps for ten minutes.
7. **OS permission.** `PERM_DENIED` becomes ADR 0255's Accessibility wait in the app; the agent reads the same sentence as for a command. No screenshots, so no Screen Recording.
8. **Customer content.** Snapshots are what the person's apps show: the runner never logs what the CLI prints, keeps each agent's snapshots in a state root of its own under the runner's home, and the agent reads them as untrusted screen text.
9. **The loop.** The tools teach read → act → read: `apps_read` (the app's elements with refs, or only those matching `find`, or inside a `root`), `apps_act` (one action, answered with the app read again), `apps_list`.

## Consequences

- An agent on a person's computer can now work in any app with an accessibility tree, through any brain, without the person's pointer.
- Approvals bind by element words, not by meaning: a plain "OK" that confirms a delete isn't caught. An unlisted browser showing a page of ours whose title doesn't name us isn't caught either; reading its address bar is the upgrade. The judge's costly question is the upgrade if that shows up.
- Custom-drawn apps (games, some Electron canvases) expose little; the agent says so.
- Agents with commands could already script apps; this makes it visible, limited to headless actions, and approved where it matters.

## Addendum 2026-12-22: the way left when no browser can

- The apps tools are named in "What you can do" as the fallback for a web task that neither the agent's browser nor the person's own Chrome can do: the agent opens the person's browser app with `apps_act` and works in it like any app.
- On a Mac, "Prepare this Mac" asks for Accessibility up front with the other permissions (ADR 0265 §7), read with `AXIsProcessTrusted` and turned on in its System Settings pane, which its button leads to after forgetting an earlier build's entry (ADR 0255, addendum 2026-12-30), so app control doesn't stop on a permission the first time it is needed. The pairing card lists app control among what agents get on the computer.

## Addendum 2026-12-31: someone else's request asks the computer's person

**Context.** Decisions 1 and 5 look at the agent, never at who is asking. An agent that works on Ana's Mac and answers the whole team read Ana's mail for any colleague who asked, and at the default level only a Send or a Delete stopped. The card for that one went to the agent's owner and to every admin, not to Ana. An agent set to never ask stopped at nothing.

**Decision.**

1. **Whose request it is.** When the agent's computer is one person's own (paired by them, or the one the server runs on) and anyone else's words are behind the run, `apps_list`, `apps_read` and `apps_act` wait for that person's yes before anything reaches the computer (`othersAsk`). A request is the person's own when they asked it, or made the routine behind it, and nobody else wrote into it or answered a question of it (`onlyTheirWords`, the rule personal connections follow). Their own requests stay exactly as decisions 1 and 5 say.
2. **Only they decide.** The card goes to the computer's person alone: no admin, no cover, no agent owner. It opens at every approvals level, "never" included, and past every "Always approve", and offers none (`ToolOutput.held`, as the person's own browser does in ADR 0341 §5).
3. **One yes, one app, one request.** A yes covers reading and ordinary actions in the app it names, on that computer, until the request ends. Another app asks again. What sends, pays, publishes or deletes asks every time, and so does every action of an agent that always asks. The yes ends early when anyone else writes into the run after it: it was given for what had been asked by then.
4. **Bound to what the card said.** The card names the app, the computer and, for an action that asks every time, the button, the keys or the text. An approved call runs only when the computer's person gave the yes and the agent still works on that computer. An action counts for the app it lands in (the one its ref was read from), not for the one the call names.
5. **Where nobody can be asked** (a routine's script), the call is refused with the reason.
6. **Its person can turn it off.** Each computer has a switch on its page in Settings › Devices, "Ask before using apps for others" (`machines.apps_ask_owner`), on by default. Off, decisions 1 and 5 alone apply there, whoever asks. Only the computer's person turns it off; an admin may only turn it on, as with the other settings that open a person's computer. Agents get no tool that changes it.

A computer marked the workspace's is everyone's, as before. So is one whose person left the workspace, since nobody could decide.

**Consequences.**

- A colleague's request that needs an app on someone's computer waits for that person. With nobody there to answer, it doesn't happen.
- This covers the three apps tools. A command (`run_code`) can still script an app or take a picture of the screen, whoever asked: that is command confinement's work (ADR 0030), not this rule's.
- Marking a computer the workspace's stays an admin's setting, and a marked computer asks nobody: an admin can still open a person's apps that way. The audit log records it, as it records the switch.
- What the agent read in an app while the yes held stays in the conversation, as anything it reads does.

**Rejected.** Refusing every such request: people do ask a colleague's agent for something only that computer has, and its person can say so in one tap. A yes per action: reading one mail takes several calls, and a person who gets a card for each stops reading them. A yes that lasts for the colleague: it would cover requests its person never saw. A switch for the whole workspace, or one an admin turns off: the apps are one person's, and so is the choice. "Always approve" on the card: it would open every app for everyone in one tap, in the middle of one request.
