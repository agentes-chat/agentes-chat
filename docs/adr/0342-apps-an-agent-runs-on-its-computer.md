# 0342. Apps an agent runs on its computer: the computer's side

- Status: Accepted (built: the runner, protocol 128). No server asks for it yet: who may open an app, its address and its
  page come with their own record
- Date: 2026-12-26
- Builds on [0025](0025-connected-computers.md) (the runner and its requests), [0058](0058-agent-desktop.md) §7 and §11
  (the socket only an agent's group reaches, data sockets) and [0237](0237-agents-use-a-persons-internet.md) (one TCP
  connection on one data socket)
- Amends: [0096](0096-agents-own-local-ports.md) (what TIME_WAIT does to short connections),
  [0057](0057-system-mode-agent-users.md) (a third slice inside each agent's), [0176](0176-keep-running-and-standby.md)
  (no hold on an app's program)
- Code: `packages/adapters/src/machine-protocol.ts` (`APPS_PROTOCOL`, `APP_SHARE`, `app.start`, `app.dial`, `app.stop`),
  `apps/server/runner/app-share.ts` (`AppShare` and `appOps` in root, `AgentApps` in the worker), `supervisor.ts` (`enterApp`),
  `scope-gate.ts`, `service.ts` (`appScope`); tests `app-share.test.ts` and the last case of
  `isolation.root.test.ts`

## Context

An agent builds a board, a form or a site on its computer and people can't open it: it listens on the computer's
loopback, which no one outside reaches, and the loopback guard (ADR 0096) keeps every other agent off it too. A tunnel
to the open internet is no answer: it shows the app to anyone.

People can reach it through the server they are signed in to, which already talks to the computer, if the computer
starts the program, carries connections to it, and ends it.

## Decision

1. **Three requests, answered by root in system mode under systemd.** `app.start { app, port, start, cwd }`,
   `app.dial { app, port, streamId }` and `app.stop { app }`. A runner in any other mode answers `unsupported`: with no
   user and no scope of its own for each agent, nothing would tell an app from the program beside it. An older runner
   doesn't know the requests and never answers, so a server asks only from protocol 128 on. A newer runner under an
   older server is never asked.
2. **An app is its scope, never its port.** Ports are used again, and a link must not reach the next program on 3000. An
   app is known by its id and runs in `agents-<uid>-app.slice/agentes-app-<id>.scope`, which root makes. The slice lets
   an operator's guard tell an app at rest from an agent at work.
3. **The worker starts it, as `start_task` starts a command**: the agent's user, folder, environment and network, and the
   command policy, except that what a person would have to approve is refused, since nobody is there to ask. The program
   waits held (`scope-gate.ts`) until root has moved it into its scope. Root moves one program for each `app.start` it
   asked for with no scope there, only while that request runs, so an agent's own code can't put one there. Each request
   has a number of its own that comes back with its program: one held for a start that was stopped can't take the place
   of the next start's. Root looks again right before the move, and on a computer paused meanwhile, or with commands
   turned off, or that the agent left, nothing starts. A program root couldn't move is killed, and one whose worker ends
   while it waits ends by itself: neither ever runs outside.
4. **What it prints goes to a file**, `apps/<id>.log` in the worker's home. Through a pipe to the runner, a server that
   logs its requests dies at its next line after the runner restarts. The worker empties a file past 8 MiB, looked at
   every 30 s, and one untouched for a week. Its end goes back with `failed`, redacted, for the agent alone.
5. **`app.start` answers at once** and is asked again: `starting`, `ready` once the app listens, `failed` when its scope
   ended or it hasn't listened for 5 minutes (it is then stopped), `port_taken` when another program of the same agent
   holds the port. It starts nothing while the scope lives. Only time somebody waits counts toward the 5 minutes: after
   a minute with no `app.start`, as when the visitor left or the computer slept, the count begins again.
6. **Root never connects to the port.** The guard lets root in everywhere, and where agents have networks of their own
   root's 127.0.0.1 isn't the agent's. The worker connects, and hands the connection to root over a Unix socket in
   root's folder for that agent (`/run/agentes-app/<uid>/app.sock`, its group alone), with a ticket root made for that one
   dial. Root opens the data socket meanwhile and joins the two (`pipeSocket`). The worker sees neither the computer's
   token nor the stream's id.
7. **Every connection is checked.** The worker looks (`ss`, then `/proc/<pid>/cgroup`), connects, and looks at the port's
   listening sockets again (`/proc/net/tcp` and `tcp6`).
   - It connects to the loopback address, `127.0.0.1` first and then `::1`, where every listener that would answer is
     held by the app's scope alone. `::ffff:127.0.0.1` and the wildcards count for the address they answer. What listens
     on the other address doesn't matter: where agents share the computer's network, another one may hold the same number
     there.
   - The scope's whole path is compared. An agent names units of its own service manager as it likes.
   - The listening sockets that answer at that address must be the same ones, by inode, after the connection as in the
     look. Comparing the programs isn't enough: a port that goes to a stranger and back between two looks passes both,
     with the connection in the stranger's hands.
   - Connections that come together share a look, and one that comes during it waits for the next. A look takes about
     25 ms.
   - A refused connection is tried again at once, five times at most: see the amendment of ADR 0096.
   - This is against accidents. An agent that deceives its own worker shows what it could show anyway.
8. **Limits.** No port below 1024, nor the agent's browser pair or adb port; 256 connections open for an agent and 512 for
   the computer, which don't count toward the requests a runner takes at once; 30 s for the worker's answer, since an
   agent can freeze its own worker and would keep the place for good; `app.start` and `app.dial` are new work, so a
   paused computer refuses them, and the server refuses them for a held agent as it does any request it doesn't list as
   harmless.
9. **`app.stop` ends the scope and everything in it**, and says whether anything is left. What ignores SIGTERM is killed
   after 10 s (`TimeoutStopSec`). It reaches a paused computer and a held agent. It needs nothing of the worker: a start
   that waits for one, or for the agent's check at the runner's start, is given up, and what that start held never runs.
   When root is moving that start's program at that moment, the stop, like the next start, waits until the move is over
   (seconds at most, and root's own) and the scope is empty again.
   A connection that waited meanwhile starts nothing, and finds nothing in the app's scope.
10. **An app outlives the runner**, as tasks do: its scope isn't the runner's. Its agent's worker starts again with the
    runner, and when it ends by itself, to keep the log in bounds. The data sockets of open connections close and are
    asked for again.

## Consequences

- An app in a container, or started with `systemd-run --user`, runs outside the scope: it is never reached, and
  `app.stop` leaves it running.
- An app's connections don't count as someone watching the computer (`DataSockets.watched`), and their bytes aren't in
  `relayed.json`.
- Two programs that share one listening port (`SO_REUSEPORT`) are refused unless both are the app's.
- An agent can read the names and process numbers of another's scopes in `/sys/fs/cgroup` where it sees that tree, so an
  app's id is no secret and must open nothing by itself.
- Simple mode, a person's Mac or Linux, and Windows need another way to tell an app's listener, and answer `unsupported`
  until one exists.
