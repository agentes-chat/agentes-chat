# 0323. New coding CLIs without a release: the server follows the vendors, behind a canary

- Status: Accepted
- Date: 2026-12-21
- Amends: ADR 0228 §6 (the pins and how they keep up)
- Code: providers `packages/providers/src/cli-releases.ts` (`readCliRelease`, `CLI_VENDOR_URLS`, `HASHED_HERE`,
  `hashesHold`, `isNewerVersion`), `scripts/cli-pins.ts` (now reads through it); engine
  `packages/engine/src/cli-releases.ts` (`checkCliReleases`, `effectivePins`, `failureRise`, `cliReleaseRows`),
  `machine-hub.ts` (`sendPins`), `jobs.ts` (`clis.releases`), `outbox.ts`; server `apps/server/src/workers.ts`,
  `engine.ts`; adapters `machine-protocol.ts` (`clis.pins` `released`); runner `apps/server/runner/cli-copies.ts`
  (`pinJitterMs`, `systemCopy`, `setPins`), `daemon.ts`, `connection.ts`; config `CLI_RELEASES`, `CLI_CHANNEL`,
  `CLI_CANARY_ORGS`, `CLI_SOAK_HOURS`; db `cli_releases` (migration 0492)

## Context

A computer runs each coding CLI at the version the server's code pins (ADR 0228 §6). A vendor's new release reached
computers only through a pull request to the pins, its review, a merge and a deploy, and on a server's own computers
whose image installs the CLIs, through a new image as well. When a model provider ships a new model, the CLI that
names it by its short alias usually needs its newest version, so every new model waited for that chain, for hours to
days, and self-hosted servers waited for a tagged release.

## Decision

### 1. The server reads the vendors' releases itself

An hourly job (`clis.releases`, one per hour across processes by its outbox key) reads each coding CLI's newest release
the way `scripts/cli-pins.ts` does, from the same module (`readCliRelease`):

- **Only the vendor's addresses.** Every build of a release has to sit under its CLI's prefixes (`CLI_VENDOR_URLS`),
  pass the runner's own checks (`parseCliPins`: https, a well-formed hash, safe paths), and have a hash. Anything else
  refuses the whole release.
- **The vendor's hash** where it publishes one (Claude Code, Codex, OpenCode, the Antigravity CLI, the Devin CLI). For
  Cursor and Grok Build, which publish none, the server downloads and hashes every build, and downloads them again at
  least 30 minutes later (`HASHED_HERE`): the release is sent to no computer until both match. A mismatch keeps it
  waiting, with its reason.
- **Channel.** `CLI_CHANNEL` picks Claude Code's `stable` (default) or `latest`; the other CLIs have one.
- Git for Windows stays on the code's pin: it thinks for no agent, so no turn could prove a release of it.

A release newer than every pin known is kept in `cli_releases` as `canary`.

### 2. Canary, soak, then every computer

- **Canary.** The computers of the workspaces in `CLI_CANARY_ORGS` are sent it at once.
- **Every computer** (`fleet`) once it is `CLI_SOAK_HOURS` (6) on the canary and at least 20 turns that ended with it
  (`agent_runs.cli`, the CLI and version a run thought with) fail no more often than the same CLI's other versions over
  the same time (`failureRise`: half again more and 5 points, or past one turn in four when too few ran on the others).
- **Held** on a rise, with one alert (the error reports and the log): it reaches no computer that doesn't have it. A
  release still waiting two days after it was found raises one alert too. A person decides what happens next.
- **No canary workspaces** (a self-hosted server, typically): a release reaches every computer once it is soaked (a minimum
  release age, like a package manager's cooldown), and is held as above if 20 turns with it (people's own copies already at it)
  already show a rise.

### 3. What a computer is sent

`effectivePins` gives each computer the higher of the code's pin and the newest `fleet` release; a canary workspace's
computers get the newest release of any state, so a held one stays where it went. Never older than the code's pins,
never older than what it was sent before: there is no rollback, as a rollback is a downgrade. Every replica's hub sends
its computers their pins again when a release changes state (`machines:control`, `clis.releases`). `CLI_RELEASES=off`
sends the code's pins alone.

### 4. The runner

- **Jitter.** After a new pin, a runner's background fetches wait for its own moment within 30 minutes (a hash of the
  computer's id), so a host's computers don't download at once after a deploy's reconnects. A copy already on disk is
  used at once, and a turn or a sign-in asking for the CLI never waits.
- **System mode.** The image's copy (`/usr/local/bin`, installed by the computer's setup) was always read as the pin,
  so those computers never fetched one. The frame now names the CLIs whose pin is a release the server moved to
  (`clis.pins` `released`); for those alone the runner reads the image's copy by its real `--version` and, where it is
  older, fetches the release into `/opt/agentes-runner/clis` (root's, closed to every other user's writes) and runs it
  for the agents; an image copy that is newer stays. Nothing changes on those computers until a release is moved.
  The image's links on the PATH are left as they are: the runner links only where nothing else is.

## Consequences

- A new CLI version reaches the canary computers within the hour, and every computer some 7 hours later, with no
  deploy, on the Cloud and on every self-hosted server alike.
- A bad release stops at the canary and stays there. The canary workspaces carry the risk of each new version first.
- Cursor and Grok Build cost the server two downloads of every build per new version.
- Before: a CLI's turns ran the pins of the deployed code. Now the runs' CLI versions can move between deploys;
  `agent_runs.cli` records which one each run used.
- The desktop app keeps the list bundled in it (ADR 0265 §3): moving it too needs signed pin lists.
- An operator reads the releases at `GET /api/operator/v1/clis/releases` (each canary with its turns) and holds one or
  sends it to every computer at `PUT /api/operator/v1/clis/releases/{cli}/{version}/state` (`held`, `fleet`). Every hub
  hears it at once. A release whose hash never held can't go to every computer (409 `unconfirmed`).
- `GET /api/machines/cli-pins`, public and rate limited, gives the pins every computer is sent (no canary's): what a
  machine image installs before its runner connects, so a new computer starts on them.
- Not built: a gradual ramp across the fleet, and rolling a canary back.
