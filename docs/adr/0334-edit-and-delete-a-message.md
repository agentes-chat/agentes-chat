# 0334. A message can be edited, deleted and brought back by who wrote it

- Status: Accepted
- Date: 2026-12-25
- Amends [0009](0009-messages-partitioning.md) (a trigger on `messages`), [0010](0010-realtime.md) (the event
  `message.deleted`) and [0190](0190-confidential-results.md) §8 (the prune takes a message's versions)
- Code: `packages/engine/src/message-changes.ts`; the guard in migration `0539_message_versions`; the copies in
  `copiesOf` (`messages.ts`), `requoteNotifications` (`notifications.ts`) and `forgetSummariesOf`
  (`context/summaries.ts`)

## Context

A message's words don't stay in its row. Replies keep a line of it, quotes name it, inboxes and pushes quote it,
threads take their name from it, search indexes it, summaries and memory are written from it, and agents read all of
that. No table can hold a foreign key to a message (ADR 0009), so nothing follows a change by itself. And dozens of
statements update a message by its id alone, from runs and jobs that may end long after a person deleted it.

## Decision

### 1. The row says what the message says now; `message_versions` keeps what it said

One row per change, holding the message as it was right before it: `edit`, `delete` or `restore`.

- **An edit** changes the words alone. Its earlier words are for whoever reads the conversation
  (`GET …/messages/{id}/versions`), as long as the message is there.
- **A delete** empties the row and moves everything it held into the version, for Undo. Nobody reads that version:
  not the conversation, not an administrator, not an operator's content read, which says `deleted` and no more.
- **After 30 days** (the trash's own time) a daily job erases a deleted message for good: every version of it, its
  earlier words included, and its recording. A workspace kept from deletion (a hold) keeps its own.

### 2. The database keeps a deleted row empty

A trigger on `messages`, `messages_keep_deleted_empty`: an update that leaves `deleted_at` set also leaves the body
and the people mentioned empty and `meta` with a short list of ids and marks. A list of what stays, so a new key never
leaks. It holds for every writer there is and will be, which 60 checks in code would not.

A deleted message is also never published as a message (`publishMessageCreated`), or a late write to its row would put
an empty one back on people's screens. An email of an agent's mailbox (ADR 0333) hidden while in Spam uses `deleted_at`
too and is no deleted message: the trigger passes it.

### 3. Who

Only the person who wrote it, in one function (`mayDelete`). Not lines the server wrote in a person's name: the root
that stands for a thread made from a range, a task, a file, a mission or a code session is neither edited nor deleted.
Not editable either: a voice message, a GIF or files with no words, an answer given on a card (the card keeps its own
copy) and anything in a confidential thread. An archived thread is read only for this too.

### 4. Nobody is asked or told again

An edit starts no run and sends no notification, even when it names someone new. That person's unread count sees the
mention; someone it stops naming loses the notification. A deleted message whose job is still waiting is routed to
nobody.

### 5. What an earlier version may show

People edit a message to take a password out. So an edit's version is stored with whatever our own detection knows as
a credential masked: the shapes the composer warns about (`key-shapes`) and those a tool's output is redacted by
(`redactCredentials`). It is masked again when shown, for what the detection learns later. Saving a proxy from a chat
card (ADR 0262) hides its password in the versions too.

### 6. Copies are written again, not patched when read

Agents read `meta` from the row, so what a reply says of the message it answers has to be right there:

| Copy | Edited | Deleted (Undo puts it back) |
|---|---|---|
| Replies (`meta.replyTo`) | the new line | says it is gone |
| Quotes (`meta.quotes`) | `editedSince` when it no longer says the passage | `deleted`; the passage is in the quoter's own words and stays |
| A thread's root | | with replies it keeps its place with no words (`deleted`); a title a model wrote goes |
| Inboxes | the new words | its items go; a merged one loses the words; so does an item named by an untitled thread's first message |
| Search | indexed again | out in the same transaction |
| Thread and week summaries | emptied, written again when needed | the same, and again on Undo |
| Memory | stays | archived when it came from deleted messages alone and the agent didn't write it down on its own |
| Files | stay | an upload used nowhere else goes to the trash; in doubt it stays |
| Wiki backlinks | read again | gone |

What people copied themselves (a task's text, a wiki page) is theirs and stays.

**Cost.** Nothing leads from a message to its copies. An index on `meta` would: but Postgres writes every index of a
row again when an indexed column changes, and `meta` is the column every card, poll and long work updates, so each of
those would pay for something as rare as an edit. Copies are always in the same channel and after the original, so the
change walks the channel from there by its index `(channel_id, created_at)`, 5,000 messages in the change's own
transaction and the rest page by page in a job (`message.copies`), which reads the message again at each page. Most
edits come within minutes and never need the job. Until it ends, a reply thousands of messages later may show the old
line; a list still blanks a deleted one when read.

## Consequences

- `message.deleted` is new: an app from before it keeps the message on screen until it reads the conversation again.
- A row that is there with `deleted_at` set can still be a conversation's root: `messageView` gives its place with no
  words, and `requireThread` takes it while it has a reply.
- What already left can't be taken back: a push on a locked phone, an outside chat, an agent's live transcript.
