# 0335. The conversation happens beside the page

- Status: Accepted
- Date: 2026-12-23
- Amends [0303](0303-personal-browser-devices.md) §2 (the browser credential gains one narrow conversation) and
  [0304](0304-browser-autonomy.md) §1 to §3 (one agent on one tab, what shares a tab, where a critical action is
  decided)
- Builds on [0250](0250-message-origin-and-whose-words-count.md) (whose words count), [0053](0053-routines-unattended-work.md)
  (unattended work) and [0054](0054-fast-browser.md) (plans)

## Context

The extension only lends tabs. To ask about the page in front, a person opens the panel, shares the tab, goes to the
app, finds the agent's conversation, describes the page, sends, and comes back to the tab to watch. The panel shows
verbs ("Click", "Read the page") and never the agent's answer. A critical action is decided only in the panel, within
two minutes, with nothing but a "!" on the icon for somebody who is not looking.

The agent also works slowly there: one action per call and one call at a time per browser, where the agent's own
browser runs a whole plan in a call.

Assistants that live in a browser have the conversation in the side panel. What they don't have is a team: what
colleagues said about this customer yesterday, the proposal in the Drive, the agent whose job this is, and a person who
can answer from the phone.

## Decision

### 1. The panel is the direct conversation

The panel shows and continues the same DM with the agent the app has. Nothing is a second history.

- The browser credential gains one right: to read and post in the DMs between its owner and the agents that owner gave
  this browser. It still reaches no channel, no other DM, no file by itself, no settings and no model API. Taking an
  agent off the browser or disconnecting it ends the right at once.
- A message typed in the panel is the person's own words (`origin` `app`), since the panel is our own interface and the
  person paired it. The page it is about travels apart from the words: `meta.pages` holds each address, title and,
  when they chose it, the selected text or the marked element. The agent reads those as untrusted text, never as part
  of the request.
- A file, or a picture of the page, goes up by the browser's own route into that conversation and nowhere else.
- One stream (`/events`) brings every one of its agents' conversations to the open panel. It ends when the browser's
  agents change, and the panel opens a new one with what it may read now.
- Only extension pages may post. A content script can offer a selection to the panel. It can't send.

### 2. Sending is sharing

Sending with the page's chip on shares that tab with that agent, under the grant ADR 0304 describes. There is no
separate Share step. Without the chip the message carries no page and shares nothing. Several tabs can be chosen, one
grant each. Stop, Take over and the end of sharing when the person leaves for another site stay as they are.

### 3. What the team already knows about this page

While the panel is open on a page, it lists up to three things of the workspace about it: messages, tasks and files
that hold this address, then those whose title is the page's own. The server answers with the owner's own reach
(`task-access.ts`, `search.ts`), and only with a title, who and when. Opening one goes to the app.

The lookup sends the address without its query and fragment, and the title. It runs only with the panel open and never
in a private window, is not stored or logged, and has a switch in the panel's settings. No model is called.

### 4. From the page to the request

- **Selected text** offers Answer, Ask and Make a task beside it while the panel is open, and the same in the browser's
  right-click menu at any time. The panel's settings turn the bar off. It never shows over a private field.
- **An answer goes where the person is typing.** Asked for with Answer (`meta.draft`), the agent's words are put in the
  field in front by themselves only when it is empty, marked, with Undo. Over words already there, the person presses
  the button. The person sends it.
- **Point at the page** marks one element and sends its picture, address and markup, so "this is wrong" has a "this".
  With a private field in sight the picture stays out.

### 5. A decision is a card in the conversation

What ADR 0304 §3 makes a person decide becomes the approval card every other tool uses, only its owner's to answer. It
shows in the panel, in the app and on the phone, and is asked even for an agent whose approvals are off: this is the
person's own account on somebody else's site. The browser holds the rest of the plan there. The agent's step waits as
any approval does, and the command is made after the answer. The page is checked again then: a control, address or
value that changed asks again.
A site the browser itself keeps from the extension still needs the click in the panel, which the browser requires.

### 6. Watching a page

A person can have a value on a page watched. The extension looks, not an agent: at the chosen interval it opens the
page in the background, reads the one marked element with packaged code and compares it on the computer. Nothing goes to
the server and no model runs until the condition holds. Then the agent gets one notice in the DM, holding the old value
and the new one as untrusted text, and may only read and answer. Acting on it takes the person's own reply.

The interval is 15 minutes, 1 hour, 6 hours or 1 day, with 20 watches at most. A look that fails is tried again after 5
and 30 minutes, and the third miss ends the watch and says so. A threshold ends once it was told. "Any change" goes on.
A paused browser or one with no network skips its turn.

This keeps ADR 0303 §2: no unattended run drives the person's browser. A watch works while the browser is open, and
says when it last looked. A page that signs out, or no longer has the element, stops the watch and says so.

### 7. The agents work fast, and together

`personal_browser` takes a list of up to 60 steps for one tab, as `browser_do` does, and the browser runs the whole plan
by itself: a round trip per plan, not per click. A step names its control by the words on it, so a plan needs no reading
first when the agent knows what it will meet. The extension checks each step as it checks a single action, stops at the
first that fails or needs a person, and answers with what changed. The cursor shows the work and never holds it back.

A step may name several controls, `Kick, step {1,5,9-12}`, and the server writes it out, up to 200 actions: the agent
writes one line and starts sooner. A key with no control named goes to the one the step before used.

An agent asked beside a page has the browser tool listed from the start, and is told that the work happens there. The
server reads that page while it prepares the request, through the same gateway, and the agent has it before it thinks.

A page is read once it has answered the click before, not while it still draws. An early look costs a whole turn of the
agent's model, far more than the tenth of a second it saves.

When no control has the name a step gives, or several do, the extension sends back the page's list of controls and the
calibrated judge picks the one it means, as it does for `browser_do` (ADR 0054). The plan goes on from there with no turn
of the agent's model. The judge gets the names of the page's controls, never what a field holds, and the address
without its query, and only then. Without Jev, or when it is not sure, the step fails as before. What the control does
is still checked in the page.

Several agents may work in one tab at the same time, which ADR 0304 refused. Each has a grant, a cursor and control
references of its own, and nothing queues behind another agent unless a plan asks for it. Each answer says who else is
there and what they did since the agent last looked. A page that keeps its state after the `#` stays the same page. While
others work in a tab, an agent can't take it to another address.

Some pages have one of a thing for everybody: an editor's selection, its playhead, an open menu. A plan that leans on
one says `alone`, and has the tab to itself until it ends: it waits for the plans already running there, and later ones
wait for it, in the order they came. A menu another agent left open over the page is closed as its turn begins.

What an agent had selected or open is part of what it knows. The page script keeps, for each control, what this agent
clicked for it to show: an item of a list, a panel's tab, a menu's button. When somebody else changed that since, using
the control turns it on again first, and the others wait for that one action. A control the page drew again is the same
one if it is alike in everything but its id. A field that holds other words than the agent saw is not written over: it
is told, once.

A page of many controls stays readable. Those that only count up, as the steps of a drum machine or the days of a month,
take one line that says which are on. `read` and `scroll` take a control's name for the part of the page around it. Two
controls of one name are told apart by the words they stand among (`in`), which hold when the page draws itself again
and a reference does not.

With several browsers paired, work goes to the one the request was sent from, whose tab it is about, else to the only
one online. The agent chooses only when neither says.

One request can go to several agents (`meta.team`), in each one's own conversation. Each is told who else has it and
their roles, does its own part and answers for it alone. The check of a turn's end (ADR 0097) reads the request with the
same note, so an agent is not sent back for a colleague's part.

### 8. Permissions

`contextMenus` is added and shows no warning. `notifications`, `webNavigation` and `debugger` are not used: a new
permission with a warning turns an installed extension off until the person accepts it, and `debugger` would let us act
outside the page checks. Notices reach the person as the workspace's own do.

So the extension does not read a page's earlier console errors, and controls that accept only a physical input still
need the person.

## Consequences

- A stolen browser credential now reads the DMs with this browser's agents, where before it could only act on offers.
  It stays revocable in Devices, limited to one workspace and one person, and kept where only extension pages read it.
- An older server has no conversation route: the panel then offers what it offers today. An older extension keeps
  working on a newer server.
- Agents in one tab can still undo each other's work, as people in one document can. Their roles and what each answer
  says about the others keep them apart. Only an `alone` plan keeps the others out, and only while it runs.
- One request to five agents costs five turns.
