# 0353. A key knows its address

- Status: Accepted
- Date: 2026-12-30
- Extends [0144](0144-vault.md) (the Vault) and [0117](0117-injection-hardening.md) (content from outside); its card is
  one of [0137](0137-the-teams-right-hand.md)'s catalog.
- Code: `packages/engine/src/vault/key-hosts.ts`, `packages/engine/src/vault/key-address.ts`, `outsideNames` in
  `packages/engine/src/outside.ts`, `packages/engine/src/lodi-actions/vault.ts`; migration 0568

## Context

A login is typed only on its own site. A key had no site: once a command had it, a page the agent read could say where
to send it, and only the model's judgement stood in between.

## Decision

1. **A key has addresses**, one or more hosts, none to begin with. Whoever may edit the key types them on its page;
   otherwise they are learned (3). A host stands for its whole site by the public suffix list, so `api.example.com` and
   `uploads.example.com` are one address, and two customers of one hosting platform are two. A public IP address is
   itself. The agent's own computer and private networks are never an address: a key goes there as before.
2. **A command that plainly sends a key to another address is refused before it runs**, and before the key's value is
   read: the server reads the command's own text for the call that carries the key and the host that call goes to.
   Another address that only stands beside it (a webhook's in what is sent, a proxy, another key's call, the file the
   output goes to) isn't one. The agent reads what the key is for and where it was going, and that sentence is the
   command's line in its work. Every agent, a team key and a personal one alike.
3. **Learned from use.** When a command starts, the host it plainly sent the key to is kept, if the key has none typed,
   nothing from outside started the run or was read in it (an email, an app's message, a watched page, a routine, a
   relayed request, any tool's answer from outside) and nothing from outside in the conversation may have named that host
   (4).
4. **Typed is the whole list, learned is only what was seen.** With a typed address any other is refused. With a learned
   one, another is refused when text from outside may have named it, in this run or in the agent's last ones in the
   conversation, and it isn't already the workspace's. An agent that read the web on its own computer in one of those
   runs may have read any address: those words never reach the server, so there any address that isn't the workspace's
   waits for a person, named or not. The workspace's own addresses are the site of a login a person saved and the
   addresses its keys have. A login an agent made isn't one, nor is a use by itself: a page may have asked for either.
   Refusing every second address would stop ordinary work: keys do go to a second service, and agents try a service's
   other hosts. The agent reads a typed address as the only one and a learned one as what was seen so far.
5. **Where the address can't be told, nothing changes and nothing is learned**: a program with its own settings, an SDK,
   ssh, docker. A key with no address is never held up. No question is asked.
6. **One press adds the address**, where the refusal is told: when the person behind the run edits the key, a card with
   the key, what it is for and the new host, with Undo. It says the key wasn't sent and to apply only for an address the
   person knows, since the address may be a page's. Anyone else reads who may. An agent never changes an address.
7. **A person who approved the very command on its card**, shown whole, has decided: it isn't refused.

## The limit

This stops the plain case, not every case: a program can hide where it sends. And it starts small: every key begins with
no address, a key without one is never held back, and a run that reads from outside teaches none. A key that must go to
one place only gets its address typed. What holds whatever a command says stays as it was: a key's value never reaches
the model or the chat, a routine's run gets only the keys lent to it, and every use is recorded.

The tool servers on a person's own computer get their keys as before: the person who set one up chose where it connects,
and the computer doesn't tell the server.
