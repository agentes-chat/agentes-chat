# 0295. Charms: voice gadgets that talk to a person's agents

- Status: Proposed
- Date: 2026-12-10
- Code: `packages/engine/src/gadgets.ts` (pairing, invitations, `notifyGadgetPairRequest`, the agents a gadget lists),
  `apps/server/src/routes/gadgets.ts` (the device's public routes and the app's), `apps/server/src/realtime/gadgets.ts`
  (the socket `/api/gadgets/connect`), `packages/engine/src/voice-out-settings.ts` and
  `packages/adapters/src/voice-out.ts` (who speaks the replies), tables `gadgets`, `gadget_pair_codes`,
  `gadget_invites`; web `components/devices/GadgetRows.tsx`, `ConnectCharm.tsx`, `pages/GadgetConnectPage.tsx`,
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
9. **Optional.** A server where nobody pairs a gadget has nothing running for them: no socket is open, no job is
   queued. Firmware updates are ADR 0294.

## Consequences

- A person can pair a Charm to a self-hosted server without typing its address on the device.
- The install page is the firmware project's (GitHub Pages of `GADGET_FIRMWARE_REPO`); a server without that variable
  shows the address and the invitation to type there.
- An invitation is a bearer secret for 30 minutes: whoever holds it can make its person's phone ring, never pair
  without that person comparing the code and accepting.
- A Charm's request to connect can be accepted on the phone (`charm-confirm`, from the notification or the inbox) as
  well as on the web. The phone app lists no Charms: Find device, updates and removal are in Devices on the web.
