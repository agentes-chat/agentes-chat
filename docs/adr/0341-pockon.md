# 0341. A Pockon talks to the person's agents through one address

- Status: Proposed
- Date: 2026-12-23
- Code: engine `packages/engine/src/pockon/`; server `apps/server/src/routes/pockon.ts`; db `pockon_links`
  (migration 0547)

## Context

[Pockon](https://github.com/luizgustavosaraiva/pockon) is an open source pocket gadget that runs plugins. A platform's
plugin brings its screens; the platform only needs a login that gives access to an app and one address that takes three
requests and sends signed events. The person talks to an agent from the gadget and hears the answer there.

## Decision

1. **The connection is an AI app's (ADR 0119).** The person signs in here and allows it, with the same consent page,
   scopes, list in Settings and revocation. Nothing new to log in with, and no device token.
2. **`/api/pockon`**, bearer only: `PUT` keeps where its events go (a public https address, or one on
   the installation's own network where it allows those; the secret sealed with the workspace's key), `DELETE` forgets it, `GET` tells who speaks (the agents' ids and names, so the person can pick a voice for each in
   Pockon), `POST` takes what the plugin asked: `agents`, `say`, `decide`,
   `create` (a proposed agent), `answer` (a question, a choice card, a poll or a mission's decision), `card` (yes or no
   to any other card), `last` (the last words with an agent) or `stop` (the person's own turn with an agent, as Stop in
   the app).
3. **A channel, not a mirror.** What an agent says in the person's DM goes to the gadget only when the person's last
   word there was said from it (`meta.via.gadgetId`). A conversation held in the app stays in the app. The exception is the person's
   own: "call me on my gadget" to an agent (`call_me_on_pockon`) sends that DM to their gadgets too, until they ask it to
   stop or write to it in the app again. Meanwhile what that agent asks them in channels goes there as well: only what
   waits for the person, never what is said there.
4. **Events are Standard Webhooks** through the outbox (`pockon.deliver`), as an integration app's (ADR 0251). They are
   told now or not at all: four tries. A `410` ends the connection.
5. **Nobody approves what they can't see.** An approval goes with the whole of what will run, and it can be approved from
   the gadget only when all of it fit and the connection holds `manage`; otherwise the gadget says that it waits in the
   app. The server checks this again when the answer comes. There is no "always" from a gadget.
6. **A proposed agent is a card too.** It goes with its look, its instructions and everything it would get, under the
   same rule: created from the gadget only when all of it fit.
7. **A question is answered there.** An `ask_user` question or a choice card goes with its options; the person picks one
   or says it in their own words, and it counts as the app's own answer. Closed anywhere else, the gadget is told.
   When a message has more than one card they go one after the other, and one already answered in the same words is
   skipped. A poll is the same with votes counted, by its options only. A mission's decision is asked of who decides
   there; words instead of an option go to the mission's main session, and the decision stays open.
8. **The gadget never waits for nothing.** A turn that ends or stops with no words in the DM (failed, canceled, waiting
   on its computer or its plan, nothing to say) is told as `ended`, queued where every run changes state
   (`transitionRun`). When the person writes in that DM from elsewhere, the gadget that held it is told once that the
   conversation `moved`.
9. **An agent looks the same there.** A look goes as the apps draw it now, the workspace's accent (ADR 0193) included,
   and a change of an agent's look or of the accent tells every connection of the workspace to read the agents again.

10. **The other cards are a yes or a no.** An event to mark, a command a mission waits to run, new settings and a team go
    under point 5: whole, or in the app. A repeating event, a deletion, a budget that would stop an agent and a value
    that only the app can write stay there. What each agent of a team is told is not on the gadget, which says so.
    Changes that wait for the person's tap under an agent's own reply go as the same card in place of its words, which
    stay in the conversation. When they can't be shown whole, the words go, with the notice to open the app.
11. **The last words are read, not kept.** `last` gives the person's last words in their DM with an agent and its answer to
    them. Notices, cards and confidential words are left out, as they are from what is sent.

## Consequences

- The server knows nothing of the gadget: no firmware, screen, sound or pairing code here.
- A run that ends in a DM costs one more indexed read, also for who has no Pockon.
- Costly work an agent offers on its own is decided in the app: the gadget is told that it waits there.
- What is said in a thread stays in the app; what it asks of the person goes to the gadget. The gadget turns speech into words and back by itself.
