# 0336. A message can be edited, deleted and brought back by who wrote it

- Status: Accepted
- Date: 2026-12-25
- Amends [0009](0009-messages-partitioning.md) (a trigger on `messages`), [0010](0010-realtime.md) (the event
  `message.deleted`) and [0190](0190-confidential-results.md) §8 (the prune takes a message's versions)
- Code: `packages/engine/src/message-changes.ts`; the guard in migration `0541_message_versions`; the copies in
  `copiesOf` (`messages.ts`), `requoteNotifications` (`notifications.ts`), `forgetSummariesOf`
  (`context/summaries.ts`), `renewThreadTitle` and `renameRangesOf` (`threads.ts`), `rewriteAnswer` (`questions.ts`),
  `rewriteHandoffNotes` (`browser/handoff.ts`), `forgetProposals` (`context/proposals.ts`), `followThreadName`
  (`threads.ts`: `relabelThread` and `rewriteMissionOrigin`), `renamedStop` (`run-stopped.ts`) and `renameSessionOf`
  (`code-sessions.ts`); what agents are told in `changed-messages.ts`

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
nobody. An agent whose run ended because the message was gone is the one exception: Undo asks it again (§8).

### 5. What an earlier version may show

People edit a message to take a password out. So an edit's version is stored with whatever our own detection knows as
a credential masked: the shapes the composer warns about (`key-shapes`), those a tool's output is redacted by
(`redactCredentials`) and those memory refuses (`maskSecrets`). It is masked again when shown, for what the detection learns later. Saving a proxy from a chat
card (ADR 0262) hides its password in the versions too.

### 6. Copies are written again, not patched when read

Agents read `meta` from the row, so what a reply says of the message it answers has to be right there:

| Copy | Edited | Deleted (Undo puts it back) |
|---|---|---|
| Replies (`meta.replyTo`) | the new line | says it is gone |
| Quotes (`meta.quotes`) | `editedSince` when it no longer says the passage | `deleted`; the passage is in the quoter's own words and stays |
| A thread's root | | with replies it keeps its place with no words (`deleted`), and everything that works in its thread goes on (`holdsThreadSql`) |
| A thread's title a model wrote | asked for again a while later; one of an edited root goes at once | goes, and is asked for again; Undo asks too and brings no old one back |
| What copied a thread's name: its inbox items, a mission's `mission.md`, which quotes the first message too | says what the thread is called now, whenever the title or the first message changes | the same |
| The note that a task was stopped, named by its thread | the same | the same |
| A code session named by the request that opened it | named by the new words, unless a person named it | named "Code session" |
| Threads made from a range that starts at it, named by its words | named by the new ones, unless a person named them | named "Thread" |
| The card of a question or a browser help it answered | not editable; the help's note follows | the answer goes, the question stays answered |
| Inboxes | the new words | its items go; a merged one loses the words |
| Search | out in the same transaction, and in again by a job with the new words | out in the same transaction; what it only named or fed (a thread from a range, a profile) comes in again with what is left |
| Thread and week summaries that cover it | emptied, written again when needed, from the last version that doesn't cover it | the same, and again on Undo |
| Memory | stays | emptied, with the receipts that quote it, when it came from deleted messages alone, unless it is the agent's own note |
| An entity's profile | stays | loses the line this message gave it |
| A change proposed from that memory, and the right hand's card that asks about it | stays | emptied, and nobody can apply it; one already applied stays, as the instructions or the context it is now |
| The lesson left by refusing or undoing such a change | stays | the same as memory: it names the same messages |
| Files | stay | an upload on no other message of the workspace, on no task and in no mission's delivery goes to the trash; in doubt it stays |
| Wiki backlinks | read again | gone |

What people copied themselves (a task's text, a wiki page, a reminder they set on it) is theirs and stays, and so does
what they asked an agent to change, waiting for someone's yes or not.

**Emptied, not only archived.** People and agents open archived memory. What it said waits for Undo in the message's
version, so the daily erase takes it too; the empty row left behind is listed nowhere (`notForgottenSql`).

**A name may hold any message's words.** A model reads the whole thread to title it. So a title is never kept for Undo,
and what copied it is written from what the thread is called now, whichever of its messages changed, never by comparing
with the words that went (`followThreadName`). Our copy of `mission.md` is written in the same transaction, as people
open it while its computer is away; the file there follows with the sync, and what is kept of an edit made there leaves
its Origin out.

**Memory is there while one of its messages is.** Two messages behind one memory may be deleted and come back in any
order. What a delete takes is kept as the lines it took and the place of each (which stays, empty), never as the whole
text, or an Undo would write back what another delete took since. It is kept in the version of every message it came
from, so whichever comes back brings it back. A new text of a memory (`update_memory`) names the message it came from
alone; one that adds to the old text names both.

**What is being written meanwhile.** A model may be reading a message as it is deleted. Whatever writes from it holds
the messages it read in the same transaction and looks at them again: memory whose messages are all gone is refused
(`requireLiveSources`), a title is asked for again, a summary is dropped (`stillAsRead`, `ThreadView.readAt`). What is
written from memory read before (a new version, a copy, a skill, a proposal) looks at that memory again
(`requireAsRead`), a search document at what it was built from, an inbox item at its message, and `mission.md` at the
thread.

**An agent's own note.** An agent's `remember` with nothing a person said behind it, and its how-tos, stay. What its
learning took from a person's words goes with them (`goesWithSources`), though both are written as the agent's.

**Cost.** Nothing leads from a message to its copies. An index on `meta` would: but Postgres writes every index of a
row again when an indexed column changes, and `meta` is the column every card, poll and long work updates, so each of
those would pay for something as rare as an edit. Copies are always in the same channel and after the original, so the
change walks the channel from there by its index `(channel_id, created_at)`, 5,000 messages in the change's own
transaction and the rest page by page in a job (`message.copies`), which reads the message again at each page. Most
edits come within minutes and never need the job. Until it ends, a reply thousands of messages later may show the old
line; a list still blanks a deleted one when read.

### 7. How the apps hear of it

`message.deleted`, with the place it keeps for its thread. An edit and an Undo are `message.created` with `changed`, and
the message in `changedMessage`, never in `message`: apps from before this add what comes there to the list they have,
and one older than the list would become its first row, hiding everything in between. They read the list again instead. The card of a question whose answer was deleted or came back goes the same way:
`question.answered` says a run goes on, and those apps would show an old one at work.

### 8. What an agent is told

A run reads its conversation once, and a computer's session goes on from one run to the next: neither sees a change by
itself.

- **Each change is told once** (`changed-messages.ts`): a run is told of the messages it read that changed since, and of
  those its agent's run before it here read that changed after that. An edit says the new words and how to open the
  earlier ones; a delete says when the message was sent, never what it said; a message deleted and back in between says
  nothing. The run's step `toldChanges` is the record, so it doesn't matter which process told it. A computer's turn
  that was told and then cut is told again when it is sent again (`cutTurnContext`).
- **Where**: read in the same statement as the run's inbox, before each call to the model; and with the result of a
  computer's next call of one of our tools (`readAtToolBoundary`), as its turn may be the whole run.
- **A run at work isn't stopped.** Told that what it was asked is gone, it stops by itself and says in one line what it
  had done, or ends without a word. It may once every message people asked it with is deleted (`askTakenBack`, read from
  the messages themselves, so a restart or an Undo changes nothing); background work ends so too, with no line that it
  ended. While one of them stands, it owes that one its answer. Stopping it at once is the stop button's.
- **A run that hasn't begun ends without a word** when its message is deleted, parked on its plan or its computer
  included: when it wakes, before anything is asked of either. One whose first turn did something, or still runs on its
  computer after its server went, has begun. What else was sent to it, read already or not, gets a run of its own.
- **Undo within a day asks again** the agents whose run ended without a word because of the delete, if they are still in
  the channel and the run did nothing: a new one takes its place. The run ends in one transaction that holds the
  message, so an Undo at that moment either keeps it going or finds it ended.
- **Earlier versions** open with `expand` and the message's id, masked as for people, only where the agent may read the
  message. An edited message's line in the history and in `read_conversation` says so, with that id. Of a deleted one,
  `expand` says only that it is gone.
- A run started by a stranger's email is told nothing: those are the words of people here.

## Consequences

- `message.deleted` is new: an app from before it keeps the message on screen until it reads the conversation again.
- A row that is there with `deleted_at` set can still be a conversation's root: `messageView` gives its place with no
  words, and `requireThread` takes it while it has a reply.
- An edit of an old message changes its line in the agents' history, so the cached prompt after it is read once more.
- What already left can't be taken back: a push on a locked phone, an outside chat, an agent's transcript and the
  steps of its run, the branch of a code session named by its request.
- Until a new title comes, a thread whose title went is called by its first message, after Undo too.
- A thread's summary covering an edited message goes whole. What only it knew (replies past the 400 a summary reads)
  is lost, except what an earlier version, from before that message, holds.
- An entity's profile from before this names no message: its lines stay.
- A profile written again while a message was deleted doesn't get its line back with Undo: the versions from before do.
- Memory from two messages keeps the words of a deleted one while the other is there.
