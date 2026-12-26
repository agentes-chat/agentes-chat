# 0343. An agent's app, shown to the people of a conversation: the server's side

- Status: Accepted (built: the table, `show_app`, the road, how apps start and end; off by default). The page that opens
  an app, the address it answers at and who is let in are [0344](0344-opening-an-agents-app.md)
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
   nothing, and while apps are on no address on that site can be registered (`host.near_apps`). Off, no tool and no words
   are offered, no app is reached, and the sweep ends those already shown. It leaves one opened or shown in the last 10
   minutes: while a release takes over, the server before it still sweeps with the old setting. For the same reason a
   shutdown never clears the switch: work goes on until the process exits, and would find every app switched off.
2. **`show_app { title, port, start }`**, `{ stop }` with a port, or nothing to list. It is offered on the agent's own
   computer, where `keep_running` is and its runner knows apps, never to the right hand, and a confidential thread
   refuses it like any tool not on its list. It asks for approval as `start_task` does, by the same rules and the same
   "always approve", and on a run that text from outside started it waits for a person, or is refused, as every command
   is; listing and stopping ask nobody. While an agent shows an app, such a run's calls that write a file
   on the computer where they say (`writesFile`: `write_file`, `import_file`, a clone, a phone test or a screenshot saved
   at a path) wait for a person, or are refused, too: a start by itself (point 10) would run what they wrote. So they do
   while the operator's end of one (point 13) may be undone. The gateway marks them, whatever source a tool comes from,
   and one of our tools it doesn't know counts as writing.
   A background task isn't offered `show_app`: it has no run, so no conversation. In a conversation, an app of another one
   is named by its port alone.
3. **The start command is kept and run again, so it holds no secret**: one `redactCredentials` would change, or that holds
   a mask, is refused. The computer refuses the ports it keeps for itself.
4. **One row is one program** (`shown_apps`), known to the computer by the row's id, never by its port. A unique index
   keeps one that hasn't ended for each agent and port. Shown again in the same conversation, it keeps its address and
   its program starts afresh, since its command or files may be others. Shown in another one, the older ends first and the
   agent is told. A first start that fails ends the row: nobody has its link. A later one doesn't. At most 10 are live for
   an agent, counted under a lock, since a turn may make many calls at once.
5. **Its people are the conversation's.** Where no person reads that one, it is the one its answer goes to: where a routine
   reports, or the conversation of whoever asked the agent that asked this one (`peopleSee`, as for its saved files).
6. **"Live" is one function** (`endOf`): not ended, still on for the workspace, its agent not archived and still on that
   computer, its conversation there, neither the agent nor the workspace held, and opened or shown in the last 7 days. It
   is read fresh, so each of these closes a link at once. The sweep, every minute, writes the end down. An operator's hold
   ends an app for good, and the agent shows it again after.
7. **The road.** Each open app has a Unix socket of its own in this process, in a folder only its user reads, and each
   connection to it is one `app.dial`, joined to the data socket the computer opens. `fetch` and `WebSocket` use it as if
   the app listened there. A path is never used twice, because `fetch` keeps connections by it. WebSockets have a socket
   of their own for each app, so the road knows whose frames to look at.
   - **An app is hostile until proven otherwise.** A redirect is never followed: it could name an address only this
     server reaches. A body is never unpacked, nor a WebSocket's frames compressed: a few bytes could fill this process's
     memory. A WebSocket is cut by one message past 16 MB, since `WebSocket` keeps a message whole, by more than 20,000
     frames in 10 seconds from either side, since each is an event on the thread that serves the computers, by what messages still on their
     way hold together (64 MB for an app, 256 MB for all), and by any answer but a plain
     `HTTP/1.1 101`: `WebSocket` accepts other spellings, whose frames couldn't be followed. `..` in a path is resolved
     first: in the address of a WebSocket over a Unix socket it would reach another socket's file.
   - The app reads `Host` and `Origin` as `localhost` on its own port, which development servers accept, and
     `X-Forwarded-For: 192.0.2.1`, an address reserved for documentation: a tool that opens its console to visitors from
     the computer itself sees an outsider, and an agent's program never learns a person's address. Our own cookie and what
     the proxies say of the visitor are taken off, by the shape of the header's name: each proxy has its own. `Location` is written back when it names the app's own address.
   - Every byte goes through the thread that serves chat too: 12.5 MB a second for an app and 25 MB for all, both ways.
     Past that the computers and the visitors wait, by the `pause` the road has, and nothing is cut. The same `pause` comes
     sooner for a slow reader here than between lent connections, at 512 KB waiting and not 2 MB: many may be open at once.
     Simulated at 100 ms from the computer, that costs a reader of 5 to 10 MB a second up to a sixth of the speed, and
     slower readers nothing.
   - It looks an app up at every connection and every 30 s while one is open, and cuts what is open to one that ended.
   - The computer's data socket reaches the process that holds the computers' sockets, so an app is served there.
8. **Nothing an app asks for wakes a computer.** `hub.call` wakes one for any request but `app.*`. If it did for these, a
   page that reloads itself would hold a computer on for good.
9. **A person in front of the app does.** `inFront` is for a visible tab with the focus, asked again every few seconds
   while the app opens and every minute after. It counts the minute, asks for the computer, and starts the program. A
   person has 480 minutes a day for each app, each minute of the clock counted once however often it is asked. Past them the computer isn't
   asked for, and once it rests the app is closed.
10. **A start nobody watches happens only where `show_app` would be allowed now and would ask nobody**: the agent still has
    the tool, commands are on, no admin paused the agents, and no approval is needed by the gateway's own rule
    (`asksNobodyNow`). Elsewhere a program that runs is reached and one that doesn't stays down. What was approved is the
    command's text: a file behind it can change after.
    - Two people opening an app start it once. After three failed starts in an hour it isn't tried again until its agent
      shows it again, though one that runs is still reached. The program's last lines go to its agent, never to who opens it.
    - While it starts, the server asks again every 30 s even if nobody else does: the computer counts its five minutes
      only while someone asks. It looks at the same conditions each time, because asking starts a program that is gone. So
      where commands need a yes, one that never listens isn't given up by itself: it stays until someone stops it.
    - The row is read right before each start, so an app that ended isn't started and one shown again starts what was
      shown last. One that ended during its start is stopped again, and `program_ended` waits for that stop.
11. **Stop.** People see an app beside what its agent keeps running, "until" the day it would end unopened, and who may
    stop those stops it, by the same route. The link is dead at once and the program told: `app.stop` passes a pause and a
    hold. A computer that is away is told at its next hello, and the row remembers until it confirms (`program_ended`).
    The sweep tells a computer that is on again for 3 days, and the hello after that; each time of an agent's 10 newest,
    since a computer may never confirm one.
12. **The audit log** says `app.shown`, `app.stopped` (a person or the agent) and `app.ended`, with the agent, the port and
    the title. Not who opened one, nor any request.
13. **The operator ends one app** by the operator API's route for public links (ADR 0056 §9), with a reason, and undoes it.
    - It ends as by a Stop: the link at once, the program told, what is open cut. The row keeps the reason (`ended_note`),
      and while an agent has one, `show_app` shows nothing of theirs: a program is another by its port, its command or its
      title, so refusing "the same one" would refuse nothing. It is refused before anybody is asked to approve it, in words
      the agent passes on with the reason, and again under the lock where a row is written. The apps they show already
      stay, and the operator is told how many. A hold on the agent ends all of them.
    - The agent can't be duplicated meanwhile: the copy, with the same instructions and computer, could show the same
      app. A copy made before, or a new agent, isn't stopped. That takes a hold on the workspace.
    - An app that had ended by itself can be ended too, or its agent would only have to stop a reported one and show it
      again. It keeps its own reason beside the operator's, and undoing opens nothing again. Shown again since in another
      conversation, the program has another address: there the operator's end is of that one. The same program is the
      same command in the same folder on the same port. By the port alone, an old address would end an honest app that
      took its port since.
    - Undone, the app opens at the same address, unless nobody opened it for 7 days. The agent shows apps again once none
      of theirs is ended this way.

## Consequences

- An app counts as no hold, so it never keeps a computer in use by itself. Nothing stops its program because nobody has
  it open: it runs, as any program of the agent's does, until the app ends or the computer rests, and one that keeps the
  processor busy keeps its computer awake as any other would.
- A run may work in another process than the one that holds the computers' sockets, where the road doesn't reach. So the
  look at a new app's first page, which warns its agent of the word `localhost`, is a command on the computer.
- What an app sends is passed on as it is. The headers a browser must not get from it, its cookies and the limits per
  person are ADR 0344's.
- The sweep reads every app that hasn't ended, each minute. Fine for thousands.
