# 0323. Connect Maestri Wire through a paired computer

- Status: Proposed
- Date: 2026-12-20
- Extends [0320](0320-connected-coding.md) and [0210](0210-outbound-allow-lists.md)

## Context

[Maestri Wire](https://www.themaestri.app/en/docs/wire) is a beta HTTPS protocol for controlling
a Maestri host. A host can be private to a computer or its tailnet. The Cloud API cannot resolve a
person's private DNS names. A connection must work from web and phone without exposing the host
or giving an agent free access to a computer's network.

## Decision

Use the existing computer transport with a typed Maestri operation (runner protocol 119). Pairing and
removal are personal actions. Only the computer's owner with permission to pair computers can set up
Wire. Agent operations have a separate agent scope and follow the computer's durable sharing rule,
command access, workspace execution policy and agent grants. They cannot choose an address, an HTTP
route or a terminal command. No change to the server's outbound network policy is required.

The runner connects to loopback by default, or to an explicit Tailscale IPv4 address with a security
key supplied by the owner. A TLS probe reads the self-signed certificate and sends no HTTP data.
The runner verifies the signature, validity period and pinned public key. Only a first pairing on
loopback may learn the key. Each HTTP connection validates TLS using that certificate as its trust
anchor and requires an exact leaf match before sending any headers. A one-time code
is sealed when a different server replica holds the device socket. The Wire token stays in the runner's
private home, outside agent folders. One opaque pairing id binds the workspace, computer and owner.
A replacement pairing cannot inherit a prior task. A confirmed revocation removes the link and saved
preferences. A network failure allows a later read without replaying a write.

Use the selected unlocked workspace and a supported coding preset to create a dedicated floor and
terminal for each new request. The runner asks for Git isolation. A plain floor may share the working
directory. The task pins its workspace, floor, terminal, conversation and prompt. Only the canonical
answer to that prompt can update the thread. Raw terminal output, previews of other sessions and
account details stay on the computer. Permission prompts stay in Maestri. The connector never asks
for screen control or sends raw keystrokes.

## Consequences

Wire targets the terminal's selected conversation. Check its identity before a follow-up and after
delivery. A simultaneous local conversation switch cannot be made atomic with an HTTP send. A lost
acknowledgement requires verification. Never retry a prompt automatically. Stopping an active task ends
its dedicated terminal process. Disconnecting the computer leaves remote work and files alone. When
the computer is offline, remove the device in Maestri to revoke its token immediately.
