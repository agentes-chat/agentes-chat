# 0284. In-chat event triggers for routines: a message or a reaction in chosen channels

- Status: Proposed
- Date: 2026-12-09
- Code: `packages/engine/src/routine-chat.ts` (filters, matching, loop and privacy checks, limits, the week's preview), `packages/tokens/src/routines.ts` (`CHAT_LIMITS`, `regexRefusal`, shared with the apps), `packages/db/src/schema/work.ts` (`routine_chat_watches`, migration 0412), the job `routine.chat_event` queued by `insertMessageWithRuns` (`messages.ts`) and by `addReaction`/`addAgentReaction` (`context/feedback.ts`), the trigger in `routines.ts` (`ROUTINE_EVENTS`, `resolveTrigger`, create, update, duplicate, delete), the agent tools `create_routine`/`update_routine` (`schedule-tools.ts`), `POST /api/app/organizations/{orgId}/routines/chat-preview` (`apps/server/src/routes/app/routines.ts`); apps: `packages/client/src/lib/routine-chat.ts`, `apps/web/src/components/ChatRoutineFilters.tsx` in `RoutinesPage.tsx`, the phone's `apps/mobile/src/features/routines/ChatFilterFields.tsx` in `RoutineForm.tsx`

## Context

A routine fires on a schedule, a webhook call (ADR 0106), new mail, a connector's event (ADR 0130) or one of the events in `ROUTINE_EVENTS`, never on something said in the workspace itself. Teams ask for exactly that: "when someone posts an incident in #support, open a task and summarize it", "when a message in #sales mentions a customer, look them up", "when someone reacts 🚨 to a message, escalate it". Today people get there with a routine that polls a channel on a schedule, which costs runs when nothing happened and answers late when something did.

The decision was first written as a later phase of the personal agents' design on EducUp's fork; it applies to any routine, so it is decided here on its own.

## Decision

### 1. Two triggers

- `chat.message`: a message posted in chosen channels. Filters: the channels (1 to 20, required); the author's kind (`person` by default, or `agent`, `app`, `any`); particular people; words it contains (any of them, without case or accents) or starts with; a regular expression; and mentions (a person, an agent, a role's people, or the routine's own agent).
- `chat.reaction`: a reaction added in chosen channels. Filters: the emojis (one or more), the channels, who reacted (as the author's kind above, people by default), particular people, and whose message it is on (anyone's, or the routine's own agent's).

Both are `{ type: "event", event, chat }` in the API, as a GitHub pull request event carries `github`: the filters are stored on the routine (`routines.event_filter`), so every view, copy and undo of a routine keeps them as it keeps any event's.

### 2. Found by index, matched in a job

`routine_chat_watches (org_id, routine_id, channel_id, kind)` holds one row per routine and channel it listens to (`kind`: `message` or `reaction`), written with the routine and removed when it is deleted or its trigger changes. The statement that writes a message queues `routine.chat_event` only when its channel has a `message` watch (an indexed `exists`), so a channel nobody watches costs nothing more; a reaction does the same with a `reaction` watch. The job reads the watching routines, checks each one's filters and fires the ones that match through `queueEventRun` (ADR 0053 §6.3): one run at a time, an event arriving while a run waits joins it, bursts gathered into the next run with the newest 10 events kept and the older ones counted. Each event (who wrote or reacted, the channel, the text cut at 4,000 characters) reaches the model in the outside-content envelope, `<external_data source="chat">`, as a webhook call's data does. A message's identity is its dedupe key, so the same message never fires a routine twice.

The watchers are read fresh by that job rather than cached per channel: the job runs only where a watch exists, and a fresh read means an edited or paused routine is heard at once.

### 3. No loops

- Never the routine's own agent's messages or reactions.
- Never anything a routine's run wrote or started: the job walks the message's chain (`messageRoot`, ADR 0053 addendum of 2026-10-31) and skips a chain that roots in a routine's run or report. Every chat-triggered run is a routine's run, so a run a chat trigger started, and anything that run woke, never fires another chat trigger. A routine's brief, its posts and the server's own lines (notices, cards, a run's "one moment" line) are skipped by their marks before that.
- Other agents' messages only when the trigger asks for `agent` (or `any`) authors, and then only below `AGENT_CHIME_IN_MAX_HOP` (2), so agents' routines can't ping-pong. An agent's reaction counts with its run's hop and chain (a reaction the router adds counts with the message it reacted to), and a background run's never counts.

### 4. Privacy

- Channels only (`channels.kind = 'channel'`): never a DM, a task's, a file's or a code session's conversation.
- Never a confidential thread (ADR 0190): neither a message whose flag says so nor one in a thread with its row.
- A routine hears only channels both its agent and its creator read: its agent a member, its creator able to read it (`requireChannelAccess`) and, for a private channel, a member (an administrator reads private channels by role, which is not enough to have their words go to a routine). Checked when saved and again, fresh, at every match: a creator who left the channel stops their routine hearing it.
- The week's preview counts only for a person who reads every one of the channels.

### 5. Limits

- At most 60 runs an hour per routine: past that, events still gather in the next run, whose job waits until an hour after the oldest of the last hour's runs (`retryAt`).
- At most 10 routines listening to one channel and 200 watches (a routine and a channel) in a workspace; a deleted routine frees its places, a paused one keeps them.
- A regular expression of at most 200 characters, refused when a static check finds a repeat inside a repeat (`(a+)+`, `(\w*)*`, `(x{2,})+`) or a back-reference, run over the first 4,000 characters of a message. The same check (`regexRefusal` in `@agenteschat/tokens/routines`) runs in the apps' form, the routes and the engine, and again before a stored pattern runs.
- Words, people, mentions and emojis: 20 each; a word up to 100 characters.

### 6. Who sets them, and the editor

As any routine: who manages the agent's routines (ADR 0085). The web editor and its phone twin show, under the event, the channels the person is a member of, whose messages, the words, the regular expression with its problem said as it is typed, the mentions or the emojis, and "would have fired N times last week": the channels' last 7 days read with the same filters (at most 5,000 messages or reactions), leaving out what routines wrote and agents past the hop limit. It is a close count, not a replay, and bursts merge, so a routine runs at most that many times. The agents' tools take the same trigger with channels by name and people, agents and roles by handle.

## Consequences

- A routine can answer what happens in the chat within seconds, without polling, and a channel nobody watches pays nothing for it.
- What people write in a channel can now reach a model through a routine set up by someone else in that channel; it is the same reach a mention of that agent has there, and only for channels its creator is in.
- A message's write statement has one more indexed `exists`, and each matching message costs a run on the agent's budget or key, as any routine's.
- Agents' messages fire only routines that ask for them, and never past the hop limit, so a pair of agents' routines cannot keep each other running.
