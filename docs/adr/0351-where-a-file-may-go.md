# 0351. Where an agent may send a file

- Status: Accepted
- Date: 2026-12-29
- Extends [0015](0015-tool-gateway-and-approvals.md) (approvals), [0100](0100-voice-messages.md) (a clip's id as a file) and
  [0173](0173-approvals-level-per-agent.md) (the three levels).
- Code: `packages/engine/src/send-file-tools.ts`, `packages/engine/src/upload-address.ts`, `handsOutUploadAddress` in
  `packages/engine/src/connectors/classify.ts`

## Context

`send_file_to_url` sends a Drive file to an https address, for apps that take files at an address they hand out. It
asks nobody at the levels "Only what's risky" and "Never", so the address itself has to be one a file may go to. What a
connected app answers isn't enough for that: most answers hold what people outside the workspace wrote.

## Decision

1. **Two addresses need no question.** One a person wrote in this conversation (in the last 7 days), and one that a
   connected app's tool whose job is to hand out an upload address answered with in this run.
2. **Wrote means their own words** (`wordsOf`, [0250](0250-whose-words-a-message-carries.md)): not a line they quoted, a
   message they passed on, one relayed by a connection that only sends tasks, or words a button wrote. On a choice card,
   what they wrote instead of picking counts; an option they picked doesn't, since the agent wrote it, maybe from what
   it read. The address is compared as a browser reads it, so bold, capitals in the host or a missing last `/` change
   nothing.
3. **A tool for uploads says so of itself**: its name, its description or the names of its answer's fields speak of an
   address to upload to. One whose name reads, searches, follows, changes, confirms or runs something is none, whatever
   else it says; "get" is fine when the address itself is what it gets. Another tool's name in its description doesn't
   count. A tool of many actions is read as the action the call asks for, where its own schema names that action.
4. **Of its answer, only the address it hands out counts**: the whole value of a field for an upload (`upload_url`,
   `uploads[].url`), the ones nearest the top. Where the tool's name itself says it makes or gets an upload address, its
   only address counts too: in a plain `url` field, or in an answer in words. None counts on a host, or a site, that the
   call itself named, since the answer may only repeat it. The connector keeps a fingerprint of each on its answer's
   step (`uploadTo`), never the address, which carries its signature.
5. **Composio's workbench** runs the agent's code, so what it prints may be anyone's words. One thing counts: an address
   alone on its line, on the exact host of Composio's file store and among a session's files, printed by a server at
   Composio's own address, when the call didn't name that host. A tool that runs any action by its path keeps asking.
6. **Any other address is a person's decision.** The card says the file's name and the whole host, as the server reads
   it, never the rest of the address or the form's values (`shownInput`), and a yes is for that version of the file and
   that address. No "Always approve" covers such an address. In a routine or a run nobody is behind, the card goes where
   that run's other cards go.
7. **"Never" stays absolute**: nothing is asked, so such an address is refused, and the answer says what to do: ask the
   person to write the address, or give the file to the app through its own tool. "Always" asks for every address.

## What is trusted

The description of a connected app's tool. For a server connected by address its owner writes it, and could describe a
tool falsely, but whoever connected that server already chose to send it the workspace's data. Our own catalog's servers
are their vendors'. A tool we don't recognise as one for uploads costs a card, or a refusal at "Never", and no more.

Composio's file store is shared by all who use Composio: an address of someone else's session there, good for an hour,
counts when the agent's own code prints it alone on a line. An agent that runs code there can already send what it holds
from there.

A person's own message is trusted whole: a stranger's text they paste without quoting it reads as theirs.
