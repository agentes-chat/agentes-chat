# 0351. Where an agent may send a file

- Status: Accepted
- Date: 2026-12-29
- Extends [0015](0015-tool-gateway-and-approvals.md) (approvals), [0100](0100-voice-messages.md) (a clip's id as a file) and
  [0173](0173-approvals-level-per-agent.md) (the three levels).
- Code: `packages/engine/src/send-file-tools.ts`, `handsOutUploadAddress` in `packages/engine/src/connectors/classify.ts`

## Context

`send_file_to_url` sends a Drive file to an https address, for apps that take files at an address they hand out. It
asks nobody at the levels "Only what's risky" and "Never", so the address itself has to be one a file may go to. What a
connected app answers isn't enough for that: most answers hold what people outside the workspace wrote.

## Decision

1. **Two addresses need no question.** One a person wrote in this conversation (in the last 7 days), and one that a
   connected app's tool whose job is to hand out an upload address answered with in this run.
2. **That job is read from what the tool says of itself**, as it is called: its own name, its description and the names
   of its answer's fields. Its name must speak of an upload or a signed address, and of nothing that reads, runs its
   input or follows an upload, and the rest must say the answer is an address to upload to. The gateway keeps the
   verdict on the call's step (`givesUploadAddress`). The text a tool answers with never decides it.
3. **A tool that runs code, or any action by name, is never one** (a workbench, an executor): what it prints is free
   text.
4. **The address counts whole.** The start of a longer address, or one that another address carries, is not it. Neither
   is one on a host the call itself named, since the answer may only repeat it.
5. **Any other address is a person's decision.** The card says the file's name and the whole host, as the server reads
   it, and a yes is for that version of the file and that address. No "Always approve" covers such an address. In a
   routine or a run nobody is behind, the card goes where that run's other cards go.
6. **"Never" stays absolute**: nothing is asked, so such an address is refused, and the answer says what to do: ask the
   person to write the address, or give the file to the app through its own tool. "Always" asks for every address.

## What is trusted

The description of a connected app's tool. For a server connected by address its owner writes it, and could describe a
tool falsely, but whoever connected that server already chose to send it the workspace's data. Our own catalog's servers
are their vendors'. A tool we don't recognise as one for uploads costs a card, or a refusal at "Never", and no more.
