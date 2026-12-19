# 0320. Charm capture: shortcuts, speech kept offline, and the conversation recorder

- Status: Proposed
- Date: 2026-12-15
- Builds on: ADR 0100 (voice messages), ADR 0137 (the right hand), ADR 0295 (the Charm), ADR 0298 (calls)
- Code: `packages/engine/src/charm-shortcuts.ts` (the fixed list), `packages/engine/src/charm-rec.ts` (recordings,
  their segments, the minutes and their tasks), `apps/server/src/realtime/gadget-capture.ts` (the frames), tables
  `charm_recordings` and `charm_recording_segments` in `packages/db/src/schema/gadgets.ts`, routes in
  `apps/server/src/routes/app/charm-recordings.ts`; firmware in `agentes-charm` (`core/shortcuts.c`, `core/outbox.c`,
  `core/rec.c`, `ports/include/store.h`)

## Context

A Charm is in the pocket all day. Three things people do with a notebook should take one press there: jot an expense,
an item for the shopping list, a set at the gym or a note, each in its own place; say it with no signal and have it
arrive later; and record a meeting or a talk to get its minutes, with who does what, without the agent answering every
sentence. All three are speech the server already turns into words (ADR 0100): the work is in where the words go, in
what waits on the device, and in what comes back.

## Decision

**Shortcuts (`shortcuts`).** A firmware that announces `shortcuts` gets `shortcuts: [{id, name, icon, color}]` in
`ready`, up to six, first in its launcher. This round the list is fixed in code (`CHARM_SHORTCUTS`): `gastos`, `lista`,
`treino` and `nota`. A shortcut's `id` is a Charm app (`charmAppOf`): its line in `APP_NOTES` tells the agent what the
words are for (a Drive sheet, the shopping list, the gym log, the notebook) and to answer in one short sentence that
repeats what it understood, so a misheard word shows at once. Speech said in a shortcut (`talk.start` with its `app`)
goes to the shortcut's agent, the person's right hand when the shortcut names none, whichever agent the Charm shows.
`icon` is a name from the firmware's fixed set and `color` an agent color; an unknown one falls back on the device.

**Speech kept offline (`queue`).** Without a connection the Charm keeps a shortcut's speech on its own flash and sends
it when the connection is back, oldest first, as `talk.start{format:"opus", app, queued:true, at, id}`, the packets and
`talk.end`. `at` is when it was said (seconds, 0 when the Charm had no clock yet: the server then uses the arrival).
`id` is the device's id for that speech: the clip's `clientId` is `charm-q-<id>`, so sending it twice posts it once, and
the server answers `sent{agentId, id}` once it is stored, the Charm's cue to delete it. A refusal comes as
`error{code:"voice_refused", message, id, retry}`: `retry` is true for the daily voice limit (the Charm keeps it and
tries again later) and false for what will never pass (the Charm drops it and says why). The message carries
`meta.via.queued` and `meta.via.saidAt`, and the agent reads that it was said earlier, offline. Its reply reaches the
Charm as text only: a voice saying out loud something asked minutes ago, in another place, startles more than it helps.
A server that doesn't announce `queue` gets nothing queued: offline, the Charm says why instead.

**The recorder (`rec`).** A recording is born on the Charm, with its own id (`[A-Za-z0-9-]{16,40}`), so it starts and
goes on with no connection. Its frames:

- `rec.start{id, at, agentId?}`, answered by `rec.state{id, state:"live"}`, or `"refused"` with `why` in the screen's
  words (no AI for that agent, voice off in the workspace);
- each stretch of speech the voice activity detection closes (at most 30 s) as `talk.start{format:"opus", rec, seq, at,
  ms}`, the packets and `talk.end`. `seq` counts from 1; `ms` is how far into the recording it began, by the Charm's own
  clock, for when `at` is 0. The server answers `sent{rec, seq}` once the audio is stored; sending a `seq` again stores
  nothing new;
- `rec.pause{id}` and `rec.resume{id}`, which change only the state;
- `rec.stop{id, segments}`, answered by `rec.state{id, state:"ended"}`.

The server makes none of it a message: the agent doesn't answer a recording. Each segment is a voice clip
(`acceptVoiceClip`, `clientId` `charm-rec:<id>:<seq>`, `via.recording`), turned into words by the voice job as any
recording is, and those words are filed on the segment instead of posted (`transcribeVoiceClip` hands a clip with
`via.recording` to the recording). Frames may come in any order and hours apart: a segment kept offline arrives after
the live ones and after `rec.stop`, a segment can arrive before its `rec.start` (which then only fills in the time and
the agent). A recording ends when the Charm stops it, or six hours after its last segment; once it has ended and every
segment up to its count has words (or 24 hours went by), the minutes are written.

**The voice limit counts and nothing is lost.** Segments are voice clips, so they count in the daily limits on
agentes.chat's own servers (ADR 0100). A segment that arrives over the limit is stored all the same, on the recording
(`held`), and becomes a clip when the limit allows again; the Charm hears `rec.state{state:"live", why}` saying the
minutes wait. The minutes wait for it.

**Its own model, not the calls'.** A recording is not a call (ADR 0298): a call is a live room in a conversation, one
at a time there, shown live in the sidebar, ended by the sweep when its room is empty, existing only with the voice
service, and its lines carry who spoke them. A recording has no room and no speakers (the Charm hears one microphone,
and telling voices apart is out of this round), starts offline, pauses, and arrives out of order. Filing it in `calls`
would take a fake room, a new end reason, speakerless lines and another roster for the recap. Two small tables keep it:
`charm_recordings` (the gadget, its id there, the agent and the DM the minutes go to, state, count, when it started,
ended and last heard, the minutes' message, when the Charm was told) and `charm_recording_segments` (one row per `seq`:
when it was said, its clip or the held audio, its words, its state).

**The minutes.** Written by the workspace's summary model (`resolveSummaryModel`), from the segments' words in order
with their minute marks: a title, a short summary, the decisions, the tasks with an owner only when the words name a
person of the workspace ("o João fica com…": the model gets the workspace's people), and the parts of the talk. The
recording's agent posts them in the person's DM as a card (`meta.charmRecap`, the call recap card's shape with
`recordingId` and `summary`), with "Create tasks" and the transcript, as a call's recap has; the message body holds
the same minutes in words, for the agent to read later and for search. With no model, the card says so and keeps the
transcript. The Charm gets `rec.done{id, title, summary}` (again on its next connection, until it was told once), so the
minutes show there too.

**The Charm's side.** The shortcuts last seen stay on the Charm, so they show offline. Speech kept offline and segments
recorded offline go to a log of its own on the `storage` partition (about 40 minutes of speech at 24 kbps), written so
a power cut mid-write loses at most the record being written; the partition table doesn't change.

## Consequences

- Speech kept offline reaches the agent minutes or hours late, and it says so: the agent reads when each was said.
- The minutes are only as good as the words: with one microphone and no speakers, a task's owner comes from what was
  said, and a name not said is no owner.
- A long recording on agentes.chat's servers can use a day's voice minutes; past them its minutes come later, but
  they come.
- Old firmware and old servers are untouched: every frame here goes only to who announced its feature.
