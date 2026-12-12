# 0298. Learning from repeated feedback and showing applied improvements in Lodi’s recaps

- Proposed on 2026-12-12
- Amends ADR 0120 (learning), 0137 and 0177 (the weekly and daily cards), and 0219 (review and Undo)

## Context

A person who corrects an answer wants the next piece of work to benefit from that correction. A request made for
one piece can be a bad rule for every piece. Retrieval counts, several reactions to the same answer and a second
reading of the same conversation can all make one example look like a pattern.

Once a change lands, a person needs to see what changed across agents and be able to put one change back.
Instructions and reviewed skill changes have proposals. A skill an agent learned or updated directly has a versioned
action receipt. The time to use Undo on the original message may have passed by the end of the week.

## Decision

### Learn from distinct examples

Use the existing memory and review jobs. Keep the message or outcome as evidence, with an optional `exampleId`
for the conversation or work it came from. A human correction also carries `correction`. These fields live in the
existing evidence JSON. Older evidence falls back to its source reference, stripping a reaction or a person’s suffix
when present.

A lesson or preference needs two independent examples from people or observed results before the review may
make it an instruction. An agent’s own technical lesson needs two actual corrections. An explicit instruction from
someone who can give it still follows the direct request path. The existing rules for decisions and workspace facts
continue to apply. A private, personal, disputed, untrusted or superseded lesson cannot become a general rule.
Refusals and verbatim quotes stay in memory. A procedure from a private channel stays a note. A procedure learned
in one person’s DMs can still become their personal skill where the workspace has personal skills.

Check a lesson again before the review reads it and when applying the change. The review states the reason and
writes a short rule. A replacement must identify one whole line unambiguously. Keep the existing trust, permission
and content checks. A repeated run must respect the person’s decision to undo a rule or skill improvement.

### Summarize what changed

Lodi’s existing daily card for each person and weekly card for administrators include up to five changes the reader
can still undo. This uses the same schedules, time zones, pace and opt-outs. Choose the newest change per agent
first, then fill remaining places by recency. Count from the application time within the card’s window, starting no
earlier than the last scheduled recap that included improvements in this DM. The two schedules share that boundary.
A quiet day can have a recap alone. It sends no extra push and keeping all the changes does not count as ignoring
suggestions. The rest remain in the existing improvements history.

In Lodi’s one-to-one DM a person can ask about the last 24 hours or seven days with
`offer_open_page` (`page=proposals` and `improvements=day` or `week`). The lookup leaves the schedule and its
boundary alone. Elsewhere the card only opens the history.

Each recap stores `improvementIds`, separate from settings proposals, checkboxes and bulk actions. An ID refers
to a proposal or a direct skill receipt. Neither the review queue nor the model that writes the weekly introduction
gets the changes from this list. The apps resolve the IDs through the history with the reader’s current rights.
They show the change, a short reason and an example count when available. A missing row reveals no detail. Both
apps show when the user undid a change or it has since changed.

### Undo one change

`POST …/proposals/{id}/undo` checks the viewer and the live target again. A text change can restore its exact
before state. If unrelated edits followed, it may remove a unique appended bullet or reverse a single reviewed
line replacement. Conflicting or ambiguous edits stay in place. An undone rule’s source returns to memory marked
as already considered.

The history also reads `skill.created` receipts backed by source notes and `skill.updated` receipts with before and
after versions. It excludes installations and link refreshes. A direct update can be reversed only on the same
version. Restore that version’s predecessor with its files as a new version. A new skill can be archived only
while untouched, unlocked, unshared and unused by active routines. Restore its unsuperseded archived source notes
without promoting them again on the next pass. Read and write the original receipt, keeping the audit trail and
the short Undo window for unrelated actions intact.

## Consequences

The recap reports changes to instructions and skills. It makes no claim about a gain in performance. It adds no model call or schedule.
Older clients ignore the new list and can still open the improvements history. Older evidence without a thread
reference can only be grouped by the source identifiers that were kept. Exact changes that a person undid are
remembered. A paraphrase is still a judgment for the review.
