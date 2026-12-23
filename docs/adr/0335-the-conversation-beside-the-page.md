# 0335. The conversation happens beside the page

- Status: Proposed
- Date: 2026-12-23
- Amends [0303](0303-personal-browser-devices.md) §2 (the browser credential gains one narrow conversation) and
  [0304](0304-browser-autonomy.md) §2 and §3 (what shares a tab, where a critical action is decided)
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
  person paired it. The page it is about travels apart from the words: `meta.page` holds the address, the title and,
  when they chose it, the selected text or the marked element. The agent reads those as untrusted text, never as part
  of the request.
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

- **Selected text** offers Answer, Ask and Make a task beside it, and the same in the browser's right-click menu. The
  bar can be turned off, for one site or all. It never shows over a private field.
- **An answer goes where the person is typing.** The agent's draft is put in the field in front, marked, with Undo. The
  person sends it.
- **Point at the page** marks one element and sends its picture, address and markup, so "this is wrong" has a "this".

### 5. A decision is a card in the conversation

What ADR 0304 §3 makes a person decide becomes the approval card every other tool uses, only its owner's to answer. It
shows in the panel, in the app and on the phone. The agent's step waits as any approval does, and the two-minute
command is made after the answer. The page is checked again then: a control, address or value that changed asks again.
A site the browser itself keeps from the extension still needs the click in the panel, which the browser requires.

### 6. Watching a page

A person can have a value on a page watched. The extension looks, not an agent: at the chosen interval it opens the
page in the background, reads the one marked element with packaged code and compares it on the computer. Nothing goes to
the server and no model runs until the condition holds. Then the agent gets one notice in the DM, holding the old value
and the new one as untrusted text, and may only read and answer. Acting on it takes the person's own reply.

This keeps ADR 0303 §2: no unattended run drives the person's browser. A watch works while the browser is open, and
says when it last looked. A page that signs out, or no longer has the element, stops the watch and says so.

### 7. The agent works faster

`personal_browser` takes a list of steps for one tab, as `browser_do` does. The extension checks each step as it checks
a single action, stops at the first that fails or needs a person, and answers with what changed. Two agents on
different tabs no longer refuse each other: commands queue per tab.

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
- The order to build: the conversation, sharing and decision cards (§1, §2, §5) with steps (§7) first, since they make
  the rest useful, then §3 and §4, then §6.
