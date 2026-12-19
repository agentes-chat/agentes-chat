# 0322. Charm notices, focus, places and the morning card

- Status: Proposed
- Date: 2026-12-15
- Builds on: ADR 0295 (the Charm, its channel rule and its reminders), ADR 0321 (the Charm's screens, `view`)

## Context

The Charm is a way to talk, not a mirror of the chat (ADR 0295): what starts elsewhere stays there, and the one way an
agent reaches the Charm unasked is `call_me_on_charm`. People asked for a second one they control themselves: "tell me
on the Charm when it is done", a routine's closing of the day at 21:00, an alert that can't wait. With that come the
means to quiet it (focus), to know where the person is without asking (a place for each saved network) and a summary
on waking up that costs no model call.

## Decision

1. **Preferences travel in `prefs`.** A Charm whose server says `notices` in `ready.features` adds
   `notices: "off"|"urgent"|"all"`, `focus` and `morning` to the `prefs` frame it already sends; one whose server says
   `places` adds `places`, the places that have at least one of its networks (`["casa"]`). It sends them after `ready`
   and whenever one changes. The server keeps them on the gadget's row (migration 0482: `notices`, `focus`, `morning`,
   `places`), because a notice can be born while the Charm is away. A null `notices` (or `places`) is a Charm that
   never said: a firmware from before, which takes none of it. The Charm's Ajustes: "Avisos dos agentes: Desligado /
   Só urgentes / Todos" (off by default) and "Resumo ao acordar: Sim / Não" (no by default).
2. **Notices are the second exception to the channel rule, and only the person turns them on.** The agent tool
   `charm_notify({text, urgent?})` (`packages/engine/src/charm-notices.ts`) sends up to 200 characters to the Charm of
   the person behind the run, or of the person who made the routine running it (`accountablePerson`): the recipe
   "closing of the day" is a routine. It is offered only when that person has a Charm with this agent in its list. It
   refuses, saying why and what the person can do, when their Charm takes no notices (off, or a firmware without
   them) or only urgent ones and this one isn't; and a text equal to one still waiting there. A notice waits in
   `charm_notices` up to 12 hours, 10 per person (the oldest drops), and goes as `{type:"notice", id, agentId, text,
   urgent, at}` to every connected Charm of theirs that announced `notices` and whose preference takes it, at once and
   again on each connection until one says `{type:"notice.seen", id}`. `at` is when the agent sent it (seconds since
   1970): a notice that waited shows its time.
3. **Focus is the Charm's.** The Foco app (both boards) turns it on and off; on the Waveshare, turning the Charm face
   down on its main screen with the screen on turns it on too, and turning it up shows "Sair do foco". In focus only an
   urgent notice rings (with the attention sound); other notices and the decision cards that reach the Charm by the
   channel rule wait there in silence, and leaving focus says "Enquanto você estava em foco: 3 avisos, 1 pedido" and
   shows them. Reminders, the alarm and the timer still ring: the person set them for that time. The server only
   learns `focus` to tell the agent that a notice will wait. Face down turns focus on only with the screen on: keeping
   the accelerometer reading with the screen off would wake the chip 25 times a second all night, which costs more
   than the feature is worth (the firmware's report has the numbers).
4. **Places stay on the Charm.** In the Wi-Fi menu each saved network gets "Lugar: Casa / Trabalho / Nenhum", kept in
   the Charm's flash; the network's name never leaves it. The Charm arrives at a place when it connects to a network of
   that place after 10 minutes or more away from it (so a flaky router doesn't ring anything), and leaves it after 10
   minutes away; it tells the server `{type:"event", kind:"place", place, arrived, at}` when it can (a departure on the
   next connection). The server keeps these events in `charm_events` (30 days) and does nothing else with them yet:
   a routine trigger needs a person-scoped event, a picker in the apps and a filter, which `routines.ts`' events
   (workspace events from webhooks and connectors) don't have.
5. **A reminder can wait for a place.** `charm_reminder` takes `place: "casa"|"trabalho"` instead of `at`, for a Charm
   that announced `places`; the reminder is sent with `place` and no `at`, kept on the Charm and rung when it arrives
   there, with or without internet. `charm_reminders.at` and `set_for` become nullable (a reminder rings at a time, at a
   place, or both after a snooze turned a place into a time); a reminder that waits for a place goes only to Charms that
   announced `places`. A place no network is marked as yet is accepted, and the agent is told to ask the person to mark
   one.
6. **The morning card costs no model.** The Charm says `{type:"event", kind:"wake", first:true, at}` the first time its
   screen turns on after four hours or more off, after 05:00 local, once a day (not while in focus: then on leaving
   it). With "Resumo ao acordar" on, the server builds a card from what it already knows (`charm-morning.ts`): the
   person's appointments left today (the calendar's own range), what waits on them (the inbox's "Esperando você", as
   the day's card reads it) and the long work their agents finished since 20:00 the day before. It goes as ADR 0321's
   `view{kind:"card"}` from their right hand, to a Charm that announced `views`, once per local day; an event that
   reaches the server more than two hours late is kept and gets no card.

## Consequences

- An agent can reach the Charm without the conversation being there, only after the person turned it on, and the
  person sees each notice with its agent's face and can turn them off on the Charm itself.
- A rollback to a server from before this ADR fails to send reminders to a Charm whose person has one waiting for a
  place (that server reads `at` as always set): cancel those first
  (`update charm_reminders set status = 'cancelled' where at is null and status in ('pending', 'missed')`).
- Focus, places and the wake-up rule live in the firmware: the server never learns a network's name, and focus keeps
  working with no connection.
