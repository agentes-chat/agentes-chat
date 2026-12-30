# 0353. A key knows its address

- Status: Accepted
- Date: 2026-12-30
- Extends [0144](0144-vault.md) (the Vault) and [0117](0117-injection-hardening.md) (content from outside); its card is
  one of [0137](0137-the-teams-right-hand.md)'s catalog.
- Code: `packages/engine/src/vault/key-hosts.ts`, `packages/engine/src/vault/key-address.ts`,
  `packages/engine/src/lodi-actions/vault.ts`; migration 0568

## Context

A login is typed only on its own site. A key had no site: once a command had it, a page the agent read could say where
to send it, and only the model's judgement stood in between.

## Decision

1. **A key may have addresses**, one or more hosts, and only a person gives it one: whoever may edit the key types it on
   its page or in its form, or adds one in a press (4, 5). What a person said is the whole list. A key with none goes
   anywhere, as before. An agent never changes an address.
2. **A command that plainly sends a key to another address is refused before it runs**, and before the key's value is
   read: the server reads the command's own text for the call that carries the key and the host that call goes to.
   Another address that only stands beside it (a webhook's in what is sent, a proxy, another request's, a page a helper
   reads, one only printed or kept in a file) isn't one. The agent reads what the key is for and where it was going, and
   that sentence is the command's line in its work. Every agent, a team key and a personal one alike.
3. **A host stands for its whole site** by the public suffix list, so `api.example.com` and `uploads.example.com` are one
   address, and two customers of one hosting platform are two. A host with no site of its own (a public IP address, a
   public suffix's own host) is itself. The agent's own computer and private networks are never an address: a key goes
   there as before.
4. **One press adds the address**, where the refusal is told: when the person behind the run edits the key, a card with
   the key, what it is for and the new host, with Undo, which never takes away the last address: with none, the key would
   go anywhere. It says the key wasn't sent and to apply only for an address the person knows, since the address may be a
   page's. Anyone else reads who may.
5. **What was seen is only a suggestion.** The page of a key with no address tells whoever may edit it where the key went
   so far, every site of a command that sends it to more than one, with one button that makes that its list. Only uses in
   runs that had read nothing from outside (`runReadOutside`) count, so a page never writes the suggestion. It refuses
   nothing by itself, and shows nothing when there is nothing to suggest.
6. **Where the address can't be told, nothing changes**: a program with its own settings, an SDK, ssh, docker. The text
   is read before the command runs, while the server waits, so the reading has a budget of characters, none of its
   patterns looks through the same text again from each place it could start, and a text past the budget is not told
   either. The test holds texts made to be slow, with ten keys, to under a second each.
7. **A person who approved the very command on its card**, shown whole, has decided: it isn't refused.

Learning addresses as a rule was tried and left out. To refuse only what a page named, it had to find every address a
page may name, however written, and to tell the workspace's own from a stranger's: each gap either let a key out for good
or refused a service the key had just used.

## What it doesn't stop

- **A key with no address goes anywhere.** Every key starts that way, so this protects only the keys a person gave one.
- **A program can hide where it sends.** A host put together while the command runs, a library, a script saved before, a
  file read first: the text doesn't tell, so the command runs.
- **Its own site's other hosts.** Whoever may answer on any host of that site gets the key.
- **Tool servers on a person's own computer** get their keys as before: the person who set one up chose where it
  connects, and the computer doesn't tell the server.

What holds whatever a command says stays as it was: a key's value never reaches the model or the chat, a routine's run
gets only the keys lent to it, and every use is recorded, with its host when the command tells it.
