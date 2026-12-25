# 0335. One card for work in a chat

- Status: Accepted
- Date: 2026-12-25
- Amends [0121](0121-long-work-takes-itself-home.md) (what a job's progress card shows, and its way in),
  [0137](0137-the-teams-right-hand.md) (the tasks handed on under a reply) and [0145](0145-task-conversations.md) (the
  line a taken task leaves in the chat)
- Code: web `apps/web/src/components/BackgroundWork.tsx`, `IssueWork.tsx` and `InPlace.tsx`

## Context

The same work had several faces in a chat:

- A tracked job showed a progress line with "Open thread" and the task's chip with a page of its own. Two ways in led
  to two places.
- A task an agent took by assignment showed a line that never changed. It said the agent took the task, also after it
  was done.
- Tasks handed to other agents showed as chips that said "In progress", also while one waited for the person's answer.

Each is small. Together they ask a person to learn how the app stores work before they can follow it.

## Decision

1. **One card for work in a chat, whoever does it and however it was asked for**: who, the task with its number beside
   it, the state in a chip, how long it took, the last thing the agent said, and one button. The card follows the work
   to its end.
2. **The button opens the conversation the work goes on in**, or the result once it is finished. When that is the
   task's own conversation it opens over the chat, in the task's dialog. When the work goes on in another thread, that
   thread opens. The task's number opens its details.
3. **Two agents talking keep their talk line** (ADR 0095). It is a conversation between them, not a task.

## Consequences

- Someone who looks at the chat knows which work is going on, which waits for them and which ended, without opening
  anything.
- Several tasks handed on at once take more height than their chips did. Each says its own state and last message.
- The phone's cards take the button's new name and keep their layout: the new card is still to follow there.
