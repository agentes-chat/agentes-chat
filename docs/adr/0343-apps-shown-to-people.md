# 0343. An agent's app, shown to the people of a conversation: the server's side

- Status: Accepted (built: the table, `show_app`, the road, how apps start and end; off by default). The page that opens
  an app, the address it answers at and who is let in come with their own record: until then no browser reaches one
- Date: 2026-12-26
- Builds on [0342](0342-apps-an-agent-runs-on-its-computer.md) (the computer's side),
  [0302](0302-public-drive-access.md) (the content domain), [0237](0237-agents-use-a-persons-internet.md)
  (two data sockets joined) and [0161](0161-computers-that-sleep.md) (what wakes a computer)
- Amends: [0176](0176-keep-running-and-standby.md) (one case where the server starts a program by itself)
- Code: `packages/engine/src/shown-apps.ts` (which are live, how each ends), `app-road.ts` (the way to one), `show-app.ts`
  (showing, starting, use), `legs.ts` (the pairing shared with `egress-share.ts`), the tool in `sandbox-tools.ts`,
  `appsHost` in `apps/server/src/http/content-host.ts`; migration 0548; tests `app-road.test.ts` and
  `shown-apps.test.ts` in the engine and `shown-apps.test.ts` in the server

## Context

An agent builds a board, a form or a site that needs a program behind it, and people can't open it. The computer can run
it and carry connections to it since protocol 128 (ADR 0342), but no server asked.

## Decision

1. **Off unless the operator turns it on.** `SHOW_APPS` names the workspaces, or `all`. The content domain
   (`DRIVE_PUBLIC_URL`) must be on https and on another site than every address the app is opened at, registered ones
   included: names on one site can plant cookies in each other. Where it isn't, the server says why at boot and offers
   nothing. Off, no tool and no words are offered, and the apps already shown end at the next sweep.
2. **`show_app { title, port, start }`**, `{ stop }` with a port, or nothing to list. It is offered on the agent's own
   computer, where `keep_running` is and its runner knows apps, never to the right hand, and a confidential thread
   refuses it like any tool not on its list. It asks for approval as `start_task` does, by the same rules and the same
   "always approve"; listing and stopping ask nobody.
3. **The start command is kept and run again, so it holds no secret**: one `redactCredentials` would change, or that holds
   a mask, is refused. The computer refuses the ports it keeps for itself.
4. **One row is one program** (`shown_apps`), known to the computer by the row's id, never by its port. A unique index
   keeps one that hasn't ended for each agent and port. Shown again in the same conversation, it keeps its address and
   its program starts afresh, since its command or files may be others. Shown in another one, the older ends first and the
   agent is told. A first start that fails ends the row: nobody has its link. A later one doesn't.
5. **Its people are the conversation's.** Where no person reads that one, it is the one its answer goes to: where a routine
   reports, or the conversation of whoever asked the agent that asked this one.
6. **"Live" is one function** (`endOf`): not ended, still on for the workspace, its agent not archived and still on that
   computer, its conversation there, neither the agent nor the workspace held, and opened or shown in the last 7 days. It
   is read fresh, so each of these closes a link at once. The sweep, every minute, writes the end down. An operator's hold
   ends an app for good, and the agent shows it again after.
7. **The road.** Each open app has a Unix socket of its own in this process, in a folder only its user reads, and each
   connection to it is one `app.dial`, joined to the data socket the computer opens. `fetch` and `WebSocket` use it as if
   the app listened there. A path is never used twice, because `fetch` keeps connections by it.
   - **An app is hostile until proven otherwise.** A redirect is never followed: it could name an address only this
     server reaches. A body is never unpacked, nor a WebSocket's frames compressed: a few bytes could fill this process's
     memory. One WebSocket message past 16 MB cuts its connection, since `WebSocket` keeps a message whole.
   - The app reads `Host` and `Origin` as `localhost` on its own port, which development servers accept, and
     `X-Forwarded-For: 192.0.2.1`, an address reserved for documentation: a tool that opens its console to visitors from
     the computer itself sees an outsider, and an agent's program never learns a person's address. Our own cookie and what
     the proxies say of the visitor are taken off. `Location` is written back when it names the app's own address.
   - It looks an app up at every connection and every 30 s while one is open, and cuts what is open to one that ended.
   - The computer's data socket reaches the process that holds the computers' sockets, so an app is served there.
8. **Nothing an app asks for wakes a computer.** `hub.call` wakes one for any request but `app.*`. If it did for these, a
   page that reloads itself would hold a computer on for good.
9. **A person in front of the app does.** `inFront` is for a visible tab with the focus, asked again every few seconds
   while the app opens and every minute after. It counts the minute, asks for the computer, and starts the program. A
   person has 480 minutes a day for each app, each counted once however often it is asked. Past them the computer isn't
   asked for, and once it rests the app is closed.
10. **A start nobody watches happens only where `show_app` would be allowed now and would ask nobody**: the agent still has
    the tool, commands are on, no admin paused the agents, and no approval is needed by the gateway's own rule
    (`asksNobodyNow`). Elsewhere a program that runs is reached and one that doesn't stays down. What was approved is the
    command's text: a file behind it can change after.
    - Two people opening an app start it once. After three failed starts in an hour it isn't tried again, though one that
      runs is still reached. The program's last lines go to its agent, never to who opens it.
    - While it starts, the server asks again every 30 s even if nobody else does: the computer counts its five minutes
      only while someone asks. An app that ended while it started is stopped.
11. **Stop.** People see an app beside what its agent keeps running, "until" the day it would end unopened, and who may
    stop those stops it, by the same route. The link is dead at once and the program told: `app.stop` passes a pause and a
    hold. A computer that is away is told at its next hello, and the row remembers until it confirms (`program_ended`).
12. **The audit log** says `app.shown`, `app.stopped` (a person or the agent) and `app.ended`, with the agent, the port and
    the title. Not who opened one, nor any request.

## Consequences

- With no page yet, a link leads nowhere: `SHOW_APPS` stays unset until there is one.
- An app counts as no hold, so it never keeps a computer in use by itself.
- A run may work in another process than the one that holds the computers' sockets, where the road doesn't reach. So the
  look at a new app's first page, which warns its agent of the word `localhost`, is a command on the computer.
- What an app sends is passed on as it is. The headers a browser must not get from it, its cookies and the limits per
  person belong to the page's record.
- The sweep reads every app that hasn't ended, each minute. Fine for thousands.
