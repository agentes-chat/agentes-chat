# 0338. A post the person asked for goes out without asking again

- Status: Accepted
- Date: 2026-12-25
- Amends [0015](0015-tool-gateway-and-approvals.md) (which calls ask, and what is approved ahead),
  [0053](0053-routines-unattended-work.md) (an action set for a routine's run),
  [0170](0170-social-and-ads-connectors-of-our-own.md) (the links a network fetches files from) and
  [0302](0302-public-drive-access.md) (the approval of a public link an agent makes).

## Context

At the level that asks only for what is risky, one Instagram post could open three cards or more: a public link for
each file, the step that prepares the post, and the step that publishes it when it was set for later. The person had
already said all of it in the conversation: which text, which picture, when. Each card stopped the agent until someone
tapped, and one tapped late missed its hour.

Publishing itself has asked nobody since posts became plain writes. What asked was everything around it.

One judge deciding for every action of every app would have to know what each of them does. A narrow question about one
kind of action can be tested whole, and is where this starts.

## Decision

If they asked for it, it gets done. A card opens only for what they didn't say.

1. **Files by their id.** The steps that hold a post (`ComposioWay.posts`) take a Drive file's id where the network
   wants an address. The server signs a link good for an hour, to the version the file has then, when the call runs. No
   public link is made or replaced, and the agent, the conversation and the record never hold the address: it is taken
   out of what the network answers. An argument is replaced only when it is an id and nothing else. A file that can't be
   posted, or a server the internet can't reach, is said before anyone is asked.
2. **Rules in code** (`context/asked-to-do.ts`). The first that doesn't hold opens the card, and no model is asked:
   - the agent asks only for what is risky, and nobody set this step to ask on the connection;
   - a person typed the request to this agent, decides its approvals, and nobody else wrote into the run. Not work
     passed on by another agent, a relayed message, a confidential thread or an outside meeting;
   - nobody refused or took back a card for this app in the same request, and none of its posts waits on one;
   - one order is one post: the request that freed one asks for the next, unless the call did nothing. An order more
     than a day old frees none;
   - every file was put here by that person or made by this agent. An uploaded file is always marked untrusted, so
     where it came from is read in what the server wrote of it: a file the agent saved from an email, a site or an app,
     and one with the same bytes as anyone else's, isn't theirs;
   - nothing in the call but its words, the files, where it goes and what readers never see: a tagged account or a
     place asks. The account's id isn't compared: a sign-in reaches one account, and its network gives it two ids;
   - a text they neither typed nor saw holds no link, handle, email or phone they didn't type, compared whole.
3. **One question to the judge** (`ASKED_TO_POST`): did they ask for this post to go out? It reads their words in
   order, what they typed the day before, the questions they answered, the agent's last messages (told apart, so an
   "ok" to the last one is no yes to an older one), the files' names and the post: its text, its picture's
   description, its sound's name, feed or story. Never a page, a tool's result, the
   agent's reason or anyone else's words. It passes at 0.8. No answer in 5 seconds, an error, no model, or more than
   8,000 characters of words (never cut: a "wait" could be in the part left out) opens the card.
   A step that asked nobody before, a carousel's, asks the same way once it takes the workspace's files, whatever level
   it was saved at. Only a person who sets the step to ask changes that, and it asks every time.
4. **The question sits on the step that shows the post**, not on the one that publishes it, which carries only an id.
   So where a card is needed there is one, and it shows the text and the files.
5. **Setting a post for later asks only where posting it now would** (`SCHEDULED_POSTS`), and only when the person who
   asked decides the agent's approvals: otherwise its run would ask at that time and miss it. The level, the tool and
   that right are read again then. An hour already past that day is asked about, never moved to the next. On a routine
   that was there before, it keeps its card. Every other action set for later does too, an ad's budget included, even
   one a call now would do without asking.
6. **One line with Undo** says what was set, in the reply, until it goes out. Undo takes back the stored action, and its
   one-off with it. Moved, changed or canceled anywhere, the line closes. Its run always tells how it went, a failure
   too: no card is left to hold that.
7. **For a day too far for a prepared post** (it waits a day at most), the step that prepares it is what is set for
   later, whole: the same call, judged the same way, and its run publishes it. Setting the publishing step for later
   than that is refused.
8. **An agent never lets a routine prepare posts by itself** (`own_actions`): that is a standing yes to any text and any
   file, and the judge gives none. A person gives it, on the first run's card or the routine's page. Then its files must
   still be that person's or the agent's; its text is what they let it write.
9. `ASKED_MEANS_APPROVED` (on by default) brings the cards back when off, a link's too. Files by id stay: they use no
   judgment.

## Public links

`request_public_link` works the same way, with its own question. It opened a card even at the level that never asks,
even to a person who had just typed what the card then asked. It is made at once, at both levels that don't always ask,
when all of this holds:

- a person typed the request to this agent within the last day, and nobody else wrote into the run. With nobody behind
  it, the call is refused, as before;
- that person may share the file, by the same check the card makes. Whether they decide the agent's other approvals
  doesn't matter: a link's card is theirs alone;
- the file has no public link: a new one ends the old address, which may be in someone's hands;
- nobody refused or took back a link in the same request, no card for the file waits, and the request made no link yet;
- the judge says at 0.8 that they asked for this file's public link, and that it lasts what they said
  (`ASKED_FOR_LINK`). With nothing said it lasts 24 hours. Any other length, no end above all, needs their words for it.

What is made is what was judged: the file's saved version, at the address links have (`DRIVE_PUBLIC_URL`). The agent
gives the link in its reply, with when it ends and that it can be turned off in Share. The cases are in
`packages/engine/eval/asked-for-link.ts`.

## Silent measuring

Every other action of a connected app keeps its card. Which kind comes next is chosen by numbers, not by a guess: with
`ASKED_MEASURE` on, a card that opens for such an action, on a person's own run at the level that asks only for what is
risky, is also read by Jev (`context/asked-measure.ts`).

- The card is open before anything is asked, and never waits. A judge that fails or is slow leaves no trace.
- Three wide questions (`ASKED_FOR_ACTION`): did their words ask for this, what harm the action itself does, and whether
  it differs from what they named. They decide nothing. A kind is freed only with a narrow question of its own, tested.
- Kept, in the audit row the card already writes (`details.measured`): the probabilities, and the first rule in code that
  would have kept the card anyway (`AskedRule`). No word of anyone's. A workspace's audit log leaves them out.
- Nothing in a confidential thread, and nothing asked where a rule leaves no words to read: nobody typed it, someone else
  wrote into the run, the words or the call are too long to read whole, the call carries a credential.
- At most five cards a minute per workspace, and only Jev, on the server's key. The workspace's small model gives no real
  probabilities, and the workspace would pay for it.
- Off by default: a self-hosted server's key would pay for a count it may not want.
- An action set for later isn't measured: its card is `schedule_action`'s.
- `bun run report:asked` counts, by the verb in the action's name, how many would have gone without a card, which rules
  kept the others, and what people pressed. What they pressed proves little: most cards are approved, asked for or not.

## What the judge can't do

The judge lifts one card, once. It can't lift a refusal, change a level or keep a rule. Each call that went without its
card is in the audit log with who asked and how sure the judge was.

## Why not

- **A list of words that mean yes**: people order in any language, with typos, in two messages, about "the second one".
- **Trusting the agent's own reading of the request**: it is the one a page or a file can talk into it.
- **A session-long permission to post**: the next post is another one.
- **The outside mark on the run**: an agent reads a page or a file on the way to most posts, and that says nothing of
  who asked for this one. What matters is whose words did, and the judge sees only those.

## Consequences

- A request for several posts, or several links, asks from the second on, and so does a carousel whose pictures are
  prepared one by one.
- With no Jev key and no small model, one card per post stays, and a public link's; the cards of the links a network
  fetched files from and the scheduling card still go away.
- A server the internet can't reach can't hand files to Instagram, and says so.
- A picture the agent downloaded with a command on its own computer and then uploaded reads as made by it.
- The post question's cases live in `packages/engine/eval/asked-to-post.ts`: any change to its words runs them again. They
  are made up, so they bound its mistakes and don't measure them in use.
- Other apps for posting, and a Composio server a workspace connected by its own address, ask as before.
