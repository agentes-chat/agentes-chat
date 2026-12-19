# 0295. Charms: voice gadgets that talk to a person's agents

- Status: Proposed
- Date: 2026-12-10
- Code: `packages/engine/src/gadgets.ts` (pairing, invitations, `notifyGadgetPairRequest`, the agents a gadget lists),
  `apps/server/src/routes/gadgets.ts` (the device's public routes and the app's), `apps/server/src/realtime/gadgets.ts`
  (the socket `/api/gadgets/connect`), `apps/server/src/realtime/gadget-decisions.ts` and `gadget-decision-kinds.ts`
  (what the Charm decides), `packages/engine/src/gadget-reach.ts` (`call_me_on_charm`), `charm-apps.ts` and
  `charm-notes.ts` (the Charm's own apps), `packages/engine/src/voice-out-settings.ts` and
  `packages/adapters/src/voice-out.ts` (who speaks the replies), tables `gadgets`, `gadget_pair_codes`,
  `gadget_invites`, `gadget_reach`, `gadget_seen`; web `components/devices/GadgetRows.tsx`, `ConnectCharm.tsx`, `pages/GadgetConnectPage.tsx`,
  `components/GadgetVoice.tsx`, `pages/agent/VoiceCard.tsx`; phone `features/devices/CharmConfirmSheet.tsx` (route
  `charm-confirm`)

## Context

Talking to an agent means opening an app. A small device with a screen, a microphone, a speaker and a button (an
ESP32-S3 board, the "Charm", whose firmware is a project of its own) is faster for a quick ask with busy hands, and
lets a person decide an approval away from a screen. Nothing lets hardware without a browser join a workspace today,
take its audio, or speak an agent's reply.

## Decision

1. **A gadget belongs to one person in one workspace.** It talks, for that person, to the agents they may talk to
   (`canTalkTo`, the right hand first, ADR 0137), each in the person's own DM with that agent: what it hears is the
   person's own voice message (ADR 0100), never a message of its own. Its token (`agg_…`) is stored as a SHA-256,
   shown in Settings › Devices beside computers and phones, and removing it closes its socket on every replica.
2. **Pairing is a device code**, as a computer's (ADR 0036 §5) and RFC 8628's shape: the gadget asks for a code
   (`POST /api/gadgets/pair`), shows it with a QR code to `/conectar-charm?code=`, and polls
   (`/api/gadgets/pair/token`) until the person, signed in, compares the code, picks the workspace and accepts; the
   token is given once. "It wasn't me" refuses it; codes last 10 minutes, ten open per address.
3. **Without a QR code, like a TV.** The Charm always shows its code, with "See QR code" and "Ask to connect" on its
   screen. "Connect a device › Agentes Charm" in the app has a field for that code: typed there, it opens the same
   confirmation (what asked, the name to give it, the workspace). Opening that window also makes the person wait for
   their Charm (`gadget_invites`: one per person and workspace, 30 minutes, the public address it was opened from);
   "Ask to connect" on a Charm from that same address (`POST /api/gadgets/pair/ask`) reaches the person who opened it
   last, once, with a waiting `gadget_pair_request` notification, a sound and a push, and the confirmation opens by
   itself in the app. From anywhere else nobody is asked (`asked: null`), and the Charm says to type its code: two
   networks at home are common, and a server never asks a stranger. Accepting is still comparing the code; nobody else
   can accept a request that asked someone (`gadget.invited_elsewhere`). The notification closes when the code is
   accepted, refused or expires.
4. **One socket per gadget**, `GET /api/gadgets/connect`, its token in the first frame and no cookie or Origin (a
   browser is refused). Push-to-talk audio goes up as Opus (or PCM), is decoded here and handed to the speech chain;
   the agent's replies, working lines (`say_now`, ADR 0207), long work (ADR 0121) and cards that wait on the person
   (approvals) come down named by `agentId`. The gadget never holds a key: every model call is the server's, through
   the Model Gateway. A sticker an agent sends (ADR 0091) comes down as a reply with the optional
   `sticker` field (its mood), shown on that agent's face with its words or "Mandou uma figurinha"; a GIF has no
   picture there, only its title as the line. Old firmware ignores the field and shows the line.
5. **Voices are the server's.** Who speaks replies on Charms is a setting of the installation (a local server,
   Gemini or ElevenLabs, keys encrypted like Jev's, ADR 0073); each agent may have its own voice, the right hand
   included, chosen on its page. A provider's refusal is said in words (`voice_out.*`), never as a silent Charm.
6. **Find device.** A Charm that says `features:["find"]` in its `hello` can be made to sound until it is found, from
   its ⋯ menu in Devices. `POST` and `DELETE …/gadgets/{gadgetId}/find` reach the socket over the control topic as
   `{type:"find", who, seconds}` (`who` is the first name of the person asking, shown on the Charm's screen;
   `seconds` is `GADGET_FIND_SECONDS`, 120) and `{type:"find.stop"}`; the Charm answers `{type:"find.status",
   state:"ringing"|"stopped", by}` (`by`: `touch`, `button`, `timeout` or `app`), and the app shows `asked`, then
   `ringing`. Only the person's own, connected Charm is asked, and one whose firmware lacks the feature is told to
   update (`gadget.find_unsupported`). Asking and stopping are audited (`gadget.find_requested`,
   `gadget.find_stopped`).
7. **Numbers for the turn's wait.** A Charm sends `stats` frames (battery and Wi-Fi, free memory, and the least
   stack each task had left: `st*` fields; and the last turn as it lived it, in ms since the button was let go:
   `tSent`, `tHeard`, `tText`, `tPlay`, `-1` when a step has not happened). Only numbers are read, and they are
   logged (`gadget stats`) with the gadget and its firmware, never kept. The server times its own side of each turn
   (`turnTimings`: `acceptedMs`, `heardMs`, `thinkMs`, `textMs`, `firstAudioMs`, `endMs`, from the button's release)
   in one `gadget turn` log line, and the `gadget speech` line says the format, the kilobytes on the wire and the
   audio's length, so a slow answer can be placed in the Charm, the network, the words or the voice.
8. **Warming the agent.** `{type:"talk.begin"}` (the button went down) makes the server get what will answer ready
   while the person is still speaking: the agent's runtime and the speech server (`warm`, once per turn: a
   `talk.start` within 15 seconds of a warm-up adds none). It is optional: a Charm that sends only `talk.start`
   warms then, still ahead of the words. The voices an agent may use are listed when the Charm connects, not under
   the first reply's wait.
9. **Decisions in words, with the target in sight** (`gadget-decisions.ts`). A firmware that lists `"decisions2"` in
   `hello.features` gets the fields of the second version of the `decision` frame: `mode` (`decide`, `refuse_only` or
   `open_app`), `why_app` (why the app is where it is done), `risk`, `where`, `body`, `lines`, `look`, `lookFrom`,
   `options` (2 to 4), `steps` and `expiresAt`. Any other firmware gets exactly the frame it always had (`id`, `kind`,
   `agentId`, `title`, `detail`, `yes`, `no`).
   - A tool's approval shows what will run: a command or code sends its literal text as `body` and the computer (and
     branch) as `where`; an email sends its recipients as `where` and its subject and body as `body`. `risk:"high"`
     goes to what the Tool Gateway calls high risk (merge, deploy, rollback, delete, send, payments) and to a command
     with no `commandKind` (a pipe, `sudo`, `rm -rf`, a script, any code but bash). A `body` over 1200 characters is
     never sent: the decision becomes `open_app` ("Entendi"), since nobody approves what they can't read, and a yes
     that arrives for it anyway is refused. The Charm never approves for good: `decideApproval` is called with no
     `always`, and a refusal's reason is "Recusado pelo Charm".
   - An agent's or a team's proposal carries the look to draw (the proposed appearance, the `sky` gradient resolved as
     the `agents` frame does) and `lines`: `@handle · role`, what it thinks with, the channel, and what creating it
     gives; a team, the count, each name with its role and the leader's look.
   - The other kinds (`gadget-decision-kinds.ts`): a settings card, a mission's command or decision, a question with
     choices, a vote, an event to confirm, a board to publish, a device or a talk to allow, and the notices that only
     say the app is where it is done (a secret, a sign-in, a location, a question in words). Each is read from what the
     app reads (a message's `meta`, an inbox row) and answered by the engine call the app's own route makes, as the
     Charm's person (a 403 reads "Você não pode decidir isto. Abra o app."), so the Charm can never do more than they
     could in the app. A secret, an OAuth, a login and a deletion are never answered on a screen this small.
   - `decide` takes `answer:"yes"|"no"`, `choice:n` (an index into `options`), `choices:[n, …]` (one per step) or
     `answer:"seen"`. A choice outside `options`, and any yes to an `open_app` or `refuse_only` decision, is refused
     with "Abra o app para decidir.". A choice card (`ask_choices`) of one question of 2 to 4 options is answered with
     `choice:n`, sent as the person's reply "via Charm"; more options ("5 opções: escolha no app", all of them in
     `body`) stay the app's. A location is `refuse_only`: its one button declines it as the app does. Answered in the
     app, a decision leaves the Charm.
10. **Quick replies.** A choice card of several questions, each of 2 to 4 options that fit the screen, goes to a
    firmware that announced `"steps"` as one decision with `steps: [{title, options}]` (up to 5) and the buttons
    "Enviar" / "Agora não". The Charm asks them one after the other and sends the picks together, once:
    `{type:"decide", id, choices:[n, …]}`, which `answerChoices` posts as the person's reply (in the card's thread
    when it is in one). Picks of the wrong count or out of range are refused and the card stays open. Any other
    firmware is sent the card as `open_app`, asked to update. Answering every step at the end keeps the server without
    state between screens and the answer whole: a card is answered once, all of it, as in the app.
11. **The Charm is a way to talk, not a mirror of the chat.** Where a message came from is the server's `meta.via`
    (ADR 0119): a voice message or a note from a Charm is posted with `via: { kind: "app", name: "Charm", gadgetId }`
    (origin `surface`, the person's own words, ADR 0250), and the apps show it as "via Charm" (on the web, where a row
    hides its name line, its own on the right or a grouped one, the same `AppViaTag` goes with its time, hidden from
    screen readers, which read it in the name line). A request (an approval, a proposal, a question or a choice, a
    location, a mission's command, a row of the inbox) reaches the Charm only when the person's last message in that
    agent's DM came from that Charm, or while "call me on the Charm" is on. Asked while they write from the app, in
    another channel or by work in the background, it stays in the app. A thread of the DM is the DM: a card asked in
    one follows the same rule, says the thread in `where` ("Thread: <title>", as the app titles it), and a choice
    answers it in that thread.
12. **"Call me on the Charm"** (`call_me_on_charm`, `gadget-reach.ts`). When the person tells an agent, in their own
    words, that they are leaving and it should call them on the gadget, the agent turns it on; the tool is offered
    only to a run a person is behind in their own words (`typedPersonBehindCall`, ADR 0250) and only when that agent
    can talk to them on a Charm. Its description names the Charm as people do ("Charm", "gadget", "aparelho",
    "dispositivo"). One row per person and agent (`gadget_reach`, `since`). While on, what that agent asks of them,
    its background work and missions included, also reaches their Charm, and the Charm says "Te chamo pelo Charm"
    under the agent's face with the `status` frame it already draws. It ends when the person talks to that agent
    again anywhere but a Charm (a message in its DM, or naming it elsewhere, after `since` and without a Charm's
    `via`), and when the agent turns it off (`on: false`, for "voltei"); the tool tells the agent to warn them that
    typing from the computer ends it. It reads and decides nothing for anyone but that person and agent, so it is a
    `self` tool in the run policy and on the confidential lock's list.
13. **What is sent again as a Charm connects** (a deploy restarts the server) is decided by the database alone: only
    what is open in the app now (each kind reads its own state), and only what was asked on the Charm's way when it
    was asked (the person's last word in that DM before it came from this Charm, or "call me on the Charm" was on since
    before it). The newest few inbox rows that pass are told. What the person said "Entendi" to is kept in
    `gadget_seen` (the newest 200 per Charm), never in the server's memory, so neither a reconnection nor a restart
    shows it again.
14. **The Charm's own apps** (a clock, a stopwatch, a timer, a calorie counter). `ready.features` says what the server
    takes beyond the basics: `["note"]`. A note, `{type:"note", agentId, app, text}` (`postCharmNote`), is the
    person's own message in their DM with that agent, exactly as their speech is (the Charm's `via`, origin `surface`),
    so the agent answers it and the answer comes back to the Charm; it puts that conversation on the Charm's way. Up to
    `CHARM_NOTE_MAX` (500) characters: `sent` when it is in, otherwise `failed` on that agent's screen ("Não anotei",
    the reason whole, and a `code`: `note_app`, `note_empty`, `note_long`, `note_refused`); an agent the Charm's list no
    longer has gets `error` (`note_agent`). `talk.start` and `note` name the app (`app:"calorias"`, `charmAppOf`); its
    name rides in `meta.via.app`, and the turn reads, beside the person's words and only for a Charm's `via`, what that
    app is for (`charmAppNote`, added by `viaLine` in `context.ts`). The day's calories are the agent's memory, not a
    table: the calorie counter's note tells the agent to keep the day's running total on the person's page of its
    notebook (`notebook_write`, ADR 0167), which only they and the agent see and which the person can read and
    correct; an agent that can't write its notebook counts from the conversation and says so.
15. **Optional.** A server where nobody pairs a gadget has nothing running for them: no socket is open, no job is
    queued. Firmware updates are ADR 0294.

## Consequences

- A person can pair a Charm to a self-hosted server without typing its address on the device.
- The install page is the firmware project's (GitHub Pages of `GADGET_FIRMWARE_REPO`); a server without that variable
  shows the address and the invitation to type there.
- An invitation is a bearer secret for 30 minutes: whoever holds it can make its person's phone ring, never pair
  without that person comparing the code and accepting.
- A Charm's request to connect can be accepted on the phone (`charm-confirm`, from the notification or the inbox) as
  well as on the web. The phone app lists no Charms: Find device, updates and removal are in Devices on the web.
- Approving on the Charm is never broader than in the app: every answer is the app's own engine call under the
  person's permissions, and what the screen can't show whole is the app's.
- A Charm reaches its person only for what they asked there, or while they asked an agent to call them on it: the rest
  of the workspace never follows them onto the device.

## Hands-free voice calls (2026-12-12)

`call` in both `hello.features` and `ready.features`, with `stream:true`, enables a call on this socket.
`call.start {agentId}` checks access to the DM, AI and voice before `call.ready {agentId}`. A refusal is a
`call.end` with a reason for the screen. This is not `call_me_on_charm`: it neither forwards app conversations
nor changes which decisions the person receives.

The device detects speech and streams one `talk.start {call:true}` at a time, with Opus if negotiated or
PCM16 otherwise. `talk.cancel` drops the unfinished clip. `talk.end` submits a complete clip through the
existing transcription pipeline. The message's `via` carries the gadget, a server-generated call ID and the
turn number. They keep late replies out of the next turn. `talk.interrupt` aborts speech synthesis, not unrelated
agent work. Hanging up, or the socket dropping, stops nothing the person asked (addendum below).

The agent is asked for short spoken replies. `reply_ms` is measured from the end of a clip to the first outbound
audio; `max_silence_ms` is a server estimate, not an acoustic measurement.

### Hanging up is a tool, not words (addendum, 2026-12-12)

A first version asked the agent to end its reply with a text marker and read it back with phrase lists. The marker
reached the conversation, and a person's "pode desligar" was refused for lacking a stated outcome. It is replaced:

- **`end_call {by}`** (`packages/engine/src/gadget-call.ts`) is listed only when the run's trigger is a turn of a
  call the person said (`meta.via` with the gadget and `callId`). `by: "person"` when they asked to hang up, with no
  other condition; `by: "agent"` when the agent ends a finished conversation. Its kind is `self`.
- The run's reply carries `meta.endsCall {by}`, as other tool effects ride on the next posted message
  (`takeMemoryUpdates`). The reply's words are never read for control.
- The server holding the call speaks that reply, then sends `call.end {by:"agent"}` once it is heard plus
  `HANG_UP_GRACE_MS` (3 s). The person speaking again (`talk.start`) or interrupting cancels it. Asked by the agent
  alone, a reply with a question keeps the call open. A reply with no speech hangs up at once.
- Hanging up is not the person pressing Stop. Runs of the call are not canceled: what was asked finishes and its
  reply stays in the conversation, no longer spoken. No "stopped" notice is written.
- The turn being answered tells the agent it was said on the Charm, so a request made there is for that Charm (a
  reminder rings on it, with no question about the device); in a call, how to talk and how to hang up. Earlier
  turns only say where they were said.

### Every brain holds `end_call`, and the person's request is the person's (addendum, 2026-12-13)

On a test instance the agent kept writing the old marker (`[END_CALL]`, then `[ENDCALL]`) where it should call the tool, the
words reached the Charm and the conversation, and the call stayed open until the person pressed the red button:

- Its conversation held its own replies of the marker's day, each ending in it: the model went on as they did. The
  marker never left that test instance, so no stored message carries it here.
- The call's note says only the tool hangs up and that words never end the call.
- A computer brain (Claude Code, Codex and the ACP brains, through the runner's MCP bridge) gets `end_call` in hand
  from its first round (`upFront`, as `say_now`), never behind its tool search; and the bridge keeps its effect
  (`hasEffects` in `run-tools.ts` dropped `endsCall`, so the reply never carried it).
- When the person asks to hang up in plain words, the server ends the call once the reply to that turn is heard,
  whether the agent called `end_call` or not, or right after the turn when it ended with no reply (a pass, a
  failure). `asksToHangUp` (`apps/server/src/realtime/gadget-call.ts`) reads only the last sentence of what they said:
  the request as a whole clause ("pode desligar", "desliga", "tchau, pode encerrar", "you can hang up"), with
  courtesies and the agent's name around it, never with a negation or an object that is not the call ("desliga a
  luz"). Missing a request costs one press of the red button; a wrong hang-up would cost the call, so it reads few
  forms on purpose. The agent's tool stays the way for everything else (`by: "agent"`, other wordings).

### A segment is not a turn (addendum, 2026-12-13)

Calls on a test instance still waited for the red button after a goodbye. A Charm opens a segment (`talk.start`) on 60 ms of
sound; on a board with no echo reference (Waveshare 1.54, `BOARD_AEC_REF 0`) the microphone reopens about 400 ms after
the agent's last word, and the tail of the goodbye, the room or the person's own "tchau" opened one. The server read
every `talk.start` as a new turn: it cleared the hang-up already set and moved the turn count, so a request and its
reply no longer matched (turns in the logs skipped numbers: 1, 2, 4, 5, 7). Now:

- A turn is a segment sent to be heard (`talk.end` with enough speech, `GadgetCall.sent`); its number goes in
  `meta.via.turn`. A segment that the Charm cancels or that is too short is noise and moves nothing.
- A segment opened after a hang-up is set holds it until its words are known (at most `HANG_UP_HOLD_MAX_MS`). Only
  real speech keeps the call; no words, courtesies alone ("tchau", "valeu", "obrigado": `onlyCourtesy`) or another
  request let it go on. Interrupting (`talk.interrupt`) cuts the goodbye short and keeps the hang-up.
- The reply that ends the call is the one whose run answers the turn of the request: the turn of its trigger
  message, never the call's count at the moment. A request whose reply is not spoken (a pass, a failure, cut short)
  ends the call all the same.
- The server logs each step by sizes and flags, never words: `gadget call heard`, `gadget call reply`,
  `gadget call segment dropped`, `gadget call hang-up set|held|resumed|canceled`, and `gadget call ended` says a
  hang-up that was still pending.

On the Charm, a board with no echo reference could also start its next segment more strictly for the first second
after the agent speaks (the strict threshold it uses while the agent talks); that is firmware work of its own.

For 24 kHz synthesis the adapter filters before decimating to 16 kHz, preserving the filter history across
chunks and draining it at EOF. The Hann-windowed sinc implementation and MIT attribution live in
`packages/adapters/src/pcm-24-to-16.ts`.

## Reminders and the Charm's clock (2026-12-12)

- **An agent sets reminders on the Charm.** "Me lembra às 15h de ligar pro médico": the tool `charm_reminder` (`set`,
  `list`, `cancel`, `packages/engine/src/gadget-reminders.ts`) keeps it in `charm_reminders` (migration 0482), for the
  person behind the run in their own words (`typedPersonBehindCall`) and an agent of their Charm's list. `at` is a wall
  time in the person's time zone (`YYYY-MM-DDTHH:MM`; a time skipped by daylight saving moves forward), or
  `in_minutes`; the text fits the screen (120 characters); ahead of now and within a year; 20 waiting per person. It is
  `elsewhere` in the run policy (no routine sets one) and stays off the confidential lock's lists.
- **On the Charm's way only**, as its requests are: the message that started the run came from the Charm, "call me on
  the Charm" is on for that agent, or the person asked for the reminder on the Charm (`asked_for_charm`, which the
  agent sets only for their own words). Otherwise the tool refuses and the agent reminds them where they asked.
- **The Charm keeps it and rings it by its own clock.** A firmware that announces `"reminder"` is sent, after `ready`
  and after each change (`charm.reminder` user event), `{type:"reminder", op:"sync", ids}` and one `op:"set"` per
  reminder (the 8 nearest open ones: as many as it keeps in its flash), plus `op:"cancel"` for the one that just left.
  It rings with the Wi-Fi down or the server gone: Ok or "Adiar 10 min" on the screen, or one minute with nobody and it
  is missed. The Charm sends `{type:"reminder.answer", id, answer:"ok"|"snooze"|"missed", at?, why?}` when it can, and
  keeps the choice as its own until the server's answer agrees (the `set` back as chosen, or the `cancel`).
- **A Charm switched off rings nothing.** Its clock starts again at 1970 when its power is cut, and nothing in it runs:
  the reminder is missed, and the Charm says so when it is back on with the right time ("Lembrete perdido · toque para
  ver", the reason "O Charm estava desligado (ou sem hora certa) na hora"), and tells the server (`why:"off"`, or
  `late` when it arrives after its time). The server keeps it open, as missed, until the person sees it there. Waking
  a switched-off Charm needs hardware it doesn't have (an RTC alarm on the power latch); the Lembretes app and the
  Clock app warn while "desligar sozinho" is on.
- **A firmware without `"reminder"`** (0.23.0 and earlier) is sent no reminder frame; the tool refuses with its version
  and tells the agent to have the person update it.
- **The Charm's clock follows the person.** `ready.tz` is `{zone, posix}`: the person's time zone in the workspace,
  else the workspace's (`personTimezone`), and the POSIX rule the firmware's C library takes, worked out from the zone
  for the current year (`posixTz` in `gadget-time.ts`: two changes a year as `Mm.w.d/time`; anything else gets the
  offset of now, renewed on each connection). The Charm applies and keeps it; a server that sends none means
  Brasília, as before.
