# 0311. The agents' desktops out of the box on Linux

- Status: Accepted
- Date: 2026-12-16
- Amends [0058](0058-agent-desktop.md) (§9: the desktop switch comes on by itself; §15: the runner installs packages) and [0153](0153-chromium-on-linux-arm.md) (the desktop is no longer only a `--requirements` step)

## Context

A Linux computer connected with the installer's defaults gave its agents only a browser. Their desktops
needed a second command as root (`--requirements desktop`, or `--system --desktop`), and then the desktop
switch turned on by hand (`agentes-runner tools enable desktop`). People who skipped the manual steps never
saw an agent's screen.

## Decision

- **Installer.** On Linux the desktops' packages (`DESKTOP_APT_PACKAGES` with `DESKTOP_USE_APT_PACKAGES`, then
  the theme, the CJK fonts and the dock, each in an apt call of its own) are installed by default: in
  `--system`, and in a person's install when it runs as root or the person's `sudo` asks no password
  (`sudo -n`). Run as any other user, it prints the one command that installs them as root
  (`… | sudo sh -s -- --requirements desktop`). `--no-desktop` installs none and turns the desktop switch off.
  `--desktop` stays accepted and changes nothing. On a Mac nothing changes.
- **Runner.** A runner whose desktops lack packages installs them itself, once per start, where it can become
  root without a password: system mode's runner is root, any other tries `sudo -n`. Meanwhile `hello.desktop`
  says `desktop_installing`, which the computer's page (web and phone) shows as **Installing**; when it ends,
  the runner connects again so the server hears the result. A failed install leaves the usual
  `desktop_install` reason with the command to copy. Only the service's runner (`agentes-runner start`) does
  it, never a test's.
- **Switch.** The desktop switch (`access.tools.desktop`) that nobody chose comes on once the desktops can run.
  One turned off (`tools disable desktop`, `--no-desktop`, or the server reducing access) stays off and keeps
  the runner from installing anything: stored access keeps `desktop: false` instead of dropping it.
- **Other distributions.** Without apt nothing is installed: the installer and the computer's page name the
  packages by Debian's names for that distribution's own package manager, and the runner sees them within a
  minute of their install (its once-a-minute look).

## Consequences

- Debian and Ubuntu on x86_64 and arm64 get an agent's screen with no manual step where the installer ran as
  root or with a passwordless `sudo`. Everywhere else the page shows exactly one command.
- The first start after the install may take a few minutes of apt while the page says Installing. An apt
  failure is not retried until the runner starts again.
