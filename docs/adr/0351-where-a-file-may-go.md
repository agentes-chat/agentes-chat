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
3. **A tool's job is read from what it says of itself**, as it is called: its own name, its description and the names of
   its answer's fields. The name's verb decides first: one that makes an upload or a signed address, or one that gets an
   "upload URL". Any other verb reads, changes, runs or follows something, and is never one, whatever the description
   says: a list of the verbs that do, never of the ones that don't. Where the name doesn't say "upload URL" itself, one
   sentence or field must.
4. **Of its answer, only the address it hands out counts**: the whole value of a field for an address, the one for an
   upload where a field says so, nearest the top. An answer in words counts when it gives a single address. Neither
   counts on a host, or a site, that the call itself named, since the answer may only repeat it. The connector keeps a
   fingerprint of each on its answer's step (`uploadTo`), never the address, which carries its signature.
5. **Any other address is a person's decision.** The card says the file's name and the whole host, as the server reads
   it, never the rest of the address or the form's values (`shownInput`), and a yes is for that version of the file and
   that address. No "Always approve" covers such an address. In a routine or a run nobody is behind, the card goes where
   that run's other cards go.
6. **"Never" stays absolute**: nothing is asked, so such an address is refused, and the answer says what to do: ask the
   person to write the address, or give the file to the app through its own tool. "Always" asks for every address.

## What is trusted

The description of a connected app's tool. For a server connected by address its owner writes it, and could describe a
tool falsely, but whoever connected that server already chose to send it the workspace's data. Our own catalog's servers
are their vendors'. A tool we don't recognise as one for uploads costs a card, or a refusal at "Never", and no more.

A person's own message is trusted whole: a stranger's text they paste without quoting it reads as theirs.
