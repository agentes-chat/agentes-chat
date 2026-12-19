# 0321. Screens an agent shows on the Charm

- Status: Proposed
- Date: 2026-12-15
- Builds on: ADR 0295 (the Charm and its channel rule)

## Context

On the Charm a person hears an answer and reads a few lines of it, then it is gone. Some things are worth keeping on
the screen instead: the shopping list in the market, where Wi-Fi often fails; a recipe or a workout, one step at a
time with the hands busy; two timers on the stove at once. The agent already has these in the conversation; what it
lacks is a way to put them on the Charm, kept there, and to hear back what the person did with them.

## Decision

1. **Four kinds of screen**, sent as one frame (`view`, firmware feature and server feature `views`):
   - `list`: up to 30 items of up to 60 characters, each with a stable `id` and `done`; `check` says whether the
     person checks them off.
   - `card`: up to 6 lines of up to 60 characters, each with an optional icon from a fixed set (`calendar`, `clock`,
     `check`, `alert`, `sun`, `rain`, `cloud`, `agent`), and an optional footer of up to 60. A summary the server
     builds itself (what waits for the person in the morning) goes as a card too, by `showCharmView`.
   - `steps`: up to 20 steps of up to 160 characters, each with an optional timer (`timer_s`), and the step to start
     at (`current`).
   - `timers`: up to 4 named timers (`label`, `seconds`); they start as they arrive and ring with their name, kept in
     the Charm's clocks beside its own timer.

   Every frame carries `id`, `kind`, `agentId`, `agentName` and `title` (up to 40 characters). A frame with an `id`
   the Charm holds replaces that screen; `view.close {id}` takes it away. The texts of one screen fit in 5,000 bytes,
   so the Charm can always keep it.
2. **The agent's tool, `charm_show`**, listed like `charm_reminder`: only for the person behind the run, with a Charm
   this agent may talk to them on. It follows the channel rule (ADR 0295): the screen goes to the Charm the person's
   last message in their DM with this agent came from, or to their Charms while they asked this agent to call them
   there (`call_me_on_charm`). Anything else is refused with that reason, and nothing is stored.
3. **The server keeps each screen** (`charm_views`, migration 0482) because what comes back names items by id: the
   newest 20 per person, older ones pruned as new ones come. Item and timer ids are short hashes of their text, so
   the same item keeps its id when the agent sends the list again. Without an `id`, a screen replaces the agent's
   open one with the same kind and title (asking again for "Mercado" updates "Mercado").
4. **Delivery is answered.** The tool publishes the screen's id on the person's topic (ids, never documents); each
   replica holding one of the targeted Charms loads the row, sends the frame and answers on the request's reply topic,
   or answers that the Charm's firmware has no `views`. The tool waits up to 3 seconds and tells the agent whether the
   screen arrived, or why not: no Charm connected, the conversation is not on the Charm, the firmware is too old.
5. **What the person does comes back as one note.** Leaving a list or a step-by-step they changed, the Charm sends
   `view.done {id, changes:[{item, done}], step?}`; without a connection it waits and goes when the Charm is back.
   The values are absolute, so a repeat changes nothing. The server applies only real differences to the row and
   posts one message in the person's words in their DM, `via` the Charm, with app `mural` ("Marquei no Charm, em
   «Mercado»: café ✓, leite ✓"). `step` equal to the number of steps means they finished. The server then sends the
   screen back to that Charm: until a screen with that id says the same, the Charm keeps the person's choice.
6. **Closed screens leave every Charm.** An agent closes its screen (`charm_show` with `close`); Charms that were off
   get `view.close` for the person's closed screens when they connect.
7. **The Charm keeps up to 3 screens** in its flash, 6 KB in all, oldest out first, in an app on its menu ("Mural"),
   so they open without a connection. A new screen opens by itself over the home screen or a reply; over a call, a
   request or a search it waits in the Mural.

## Consequences

- A list made by talking is used where there is no signal, and the agent learns what was bought without being asked.
- An old Charm never receives a screen (the agent is told to suggest the update); a Charm with `views` on an old
  server simply never gets one.
- A screen is a picture of the agent's own data at that moment: what the agent keeps (a list in memory or a file)
  stays its own, and the notes are how the two meet again.
