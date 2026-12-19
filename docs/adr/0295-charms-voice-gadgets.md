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
