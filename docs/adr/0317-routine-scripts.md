# 0317. A routine can run as a script its agent wrote and proved

- Status: Proposed
- Date: 2026-12-16
- Amends [0053](0053-routines-unattended-work.md) §5 and §6 (a scheduled firing may finish without a model),
  [0135](0135-dashboards-and-widgets.md) §5 (a widget's scheduled update may be a proven script's, through
  `update_widget`) and [0308](0308-widget-read-recipes.md) §5 (a scheduled report may now repeat a proven script, never
  a bare read)
- Builds on [0015](0015-tool-gateway-and-approvals.md) (the Tool Gateway), [0219](0219-agents-apply-their-improvements.md)
  (an improvement applied after a review, with Undo), [0250](0250-message-origin-and-whose-words-count.md) (a run
  nobody is behind teaches nothing by itself) and [0190](0190-confidential-results.md) (confidential results)

## Context

Every firing of a routine is a whole agent run: its prompt, memory and wiki searched, its tools listed, a loop of
model turns, and on most workspaces a turn of Claude Code or Codex on a computer that must be awake. A routine that
checks a source every hour and finds nothing new costs the same as one that finds something, and most watchers find
nothing most of the time. The work itself is often mechanical: the same reads, the same rule for what is news, the
same shape of message. The model re-derives it on every firing, and every tool result passes through its context.

ADR 0308 repeats one verified read for a numeric widget, and keeps scheduled reports and actions out of it: a report
may depend on new evidence, so a read alone proves nothing about the next message. A script is the agent's own
judgment of what is news, written down, which a read is not.

## Decision

### 1. The script

A routine's script is a JavaScript module, written by the routine's own agent, whose default export does one
firing's work and ends in one of three ways:

- `report(message)`: the message the agent would hand off, posted through `hand_off` (as-is, as the agent's message,
  where the routine reports).
- `silent(note)`: nothing new; the note is the run's record, as an agent's final text is.
- `escalate(reason, facts)`: this firing needs the agent. The same run goes on with the model, with the reason and
  the facts in its routine block (`untrustedBlock`).

It sees only what it is given: `tools`, one function per read its code names (`tools.name`, `tools["name"]`, or taken
out of `tools`) that the run may use (a built-in read or a connected app's, `toolKind` `read` with the run's policy
allowing it), each call going through `ToolGateway.invoke` with the run's own context, so scopes, the run policy, the
audit, the connector counts, the confidential lock and the masking hold as for any call; `state`, a small object it
changes in place and keeps between firings (seen ids, a cursor), saved when the firing ends with `report`, `silent` or
`escalate` and never when it fails; `ai.choose(question, choices, facts)`, one fixed choice from the workspace's judge
(`judge.ts`, billed to the run, never granting anything; without a judge it throws and the firing goes to the agent);
`console.log`, whose lines come back to the agent while it tries the script; and the firing's times. A tool's answer is
`{ text, data, json() }`; `json()` reads its JSON text, or its structured data, and throws otherwise. A script's call
reads the answer whole where a model reads an excerpt (`ToolContext.byScript`, up to 256,000 characters): `web_fetch`
gives it the page's whole text, an API's JSON whole. A failed call throws. Any throw, a broken limit or a wrong ending
hands the firing to the agent: a failure is never "nothing new". Nor is a silence after a read that failed however it
failed (an error answer, a call that threw, arguments refused, a tool that isn't there, such as one its agent has lost
since, or an `ai.choose` with no answer), even one the script caught: that firing escalates, its state as it came in. A
read that answered, but not with what the script looks for (a field missing, an answer of another shape), only the
script can tell: its tool says `silent` comes only after reading what the firing needed and that the rest escalates (a
widget's script never updates from what it couldn't read), because a real agent's script, tried on a live routine,
caught such a miss and stayed silent.

It runs inside the server in QuickJS compiled to WebAssembly (`quickjs-emscripten-core`, MIT), not on a computer: no
network, file system or host object but the ones above, with limits on CPU time, memory, stack, wall time, calls,
calls at once, answer size and state size. Each firing gets an interpreter of its own, an instance of the module
compiled once, in a memory that can't grow past 32 MiB beyond its start and goes with the firing: QuickJS's own
memory limit counts allocations, not bytes, in this build, and a memory all firings shared would keep its largest
size, which WebAssembly never gives back, and what one firing broke. The script runs on the thread that serves
every request, so besides its second of CPU in all it never works more than 100 ms without a break. Its code is
read by nothing but the interpreter. Whatever the script does
inside the interpreter changes only its own outcome, which the server checks again; the server keeps three rules so
it can do no more: every entry into the interpreter is timed against the CPU budget (anything that runs outside a
timed entry is stopped), answers go in as JSON and come out as text, never as objects, and every handle a firing
opened is freed when it ends.

### 2. Where it runs

At the same point as ADR 0308's read (`executor.ts`, before the prompt, the embedding, the model or the computer, and
after that read, which goes first for a widget), for a scheduled firing of a routine that has a live script. A
person's manual run, a resumed turn and an event run go to the agent as before. The firing is the same `agent_runs`
row and the same `routine_runs` row, closed by `closeRoutineRun`; its calls are the run's own steps.
`routine_runs.script` records what the script did: its mode, its ending, its calls and time, and in shadow or at a
recheck whether it agreed (each firing is settled once), never its facts. In shadow or at a recheck its message (a
widget's data, §6) waits there only until the firing is settled, then leaves it. On a routine that reports every time,
a script's silence hands the firing to the agent, whose final text is then the report (ADR 0053 §4).

### 3. How a script is born and proved

Only a routine whose people turned habits on (§5: off by default) that fires on a schedule (no event, no webhook, no
Drive document, no reminder; a widget's on the terms of §6) whose agent is still its agent may get one, and only from
its own run: `propose_routine_script { code,
summary }`, offered only in the firing it is asked in (below) and in a firing its active script handed over or failed
(to write a better one). The executor decides it once as the firing starts, after its script's turn, and keeps it on
the run's steps (`scriptOffer`): every listing of that run's tools, a computer brain's calls included, lists it from
there, from the first turn to the question's. Every other firing lists exactly the tools it did before scripts, so its
agent works as it did. The agent writes it at the end of a good firing, when it has just done the work
by hand. On a routine that fires at least five times a week, once a firing's work is done (its record kept, before the
run ends), the run is asked in a turn of its own, in the same session, whether a script can do these firings: it
writes one or says why not, and what it says is no part of the firing's record. Asked inside the firing's prompt
instead, an agent on a computer did the work and ended without deciding, with every wording tried: the firing was its
turn. The question says why the last script went; it is not asked again for 14 days (`routines.script_asked_at`,
claimed in one statement so two firings never both ask, cleared by an edit of the routine's work), nor within 7 days
of a retirement for disagreeing or failing, nor in a firing that already proposed one, nor in a confidential thread.
Whatever ends that turn early (a provider's failure, its plan's limit, an outage, its computer away, full or too old to
keep its CLI to our tools, the step cap) ends the firing with its record, never as a failure or a wait. Ended so (all
but the step cap) before it proposed a script, the question got no answer, which is no "no": the run's trace says why (a
`scriptUnanswered` step, a word of `UNANSWERED_CAUSES` and, for a brain that couldn't take the turn, its listed code),
and the routine may ask again a day later (`SCRIPT_ASK_RETRY`) instead of 14 days. The answer only
looks and writes: from the question on, the Tool Gateway refuses every call of that run but its reads, a directory's
search, `pass` and the script's tool (`scriptAnswerAllows`, read from the run's `scriptAsked` step, so every brain's
calls meet it), so the question can't post, hand off, save, update a widget or ask anyone; and it gets four model calls,
after which the firing ends with its record. On a computer that turn has our tools alone (`BrainTurn.scriptAnswer`, the
locked turn of ADR 0137 §4, in the same session): a terminal's or the files' own tools never pass through the gateway,
so they aren't offered. A routine a person sent back stays its agent's for 30 days: no question and no tool, so their
click holds.

1. **Trial.** The tool runs it at once, its reads real and its message held back. A broken script is refused with
   the error, so the agent fixes it in the same run (three tries a run). Where the agent posted on that firing and the
   trial reports, the two messages are compared as in shadow (below), the judge told that the script's memory started
   empty, so what only memory of earlier firings gives (what changed since the last one) may differ; a difference is
   refused with both messages. The trial's state is the script's start: what the agent saw this firing is already
   known. What the trial made of what it read (the message it would post, its note, its reason, its data, its logs,
   how it failed) reaches the agent as outside text (`untrustedBlock`), as a handed-over firing's routine block does.
2. **Shadow.** For the next scheduled firings the script runs first with its message held back, then the agent does
   the firing as always and nothing of the script reaches it (nor the tool to write another). When the firing closes,
   they are compared: silence against silence agrees; the script staying silent where the agent reported, speaking
   where it stayed silent, or failing, retires it. Where both reported, the messages must say the same. Code agrees on
   the same words, or the same sentence around the same numbers in the same order, however written (1.234,5, 1,234.5):
   whole numbers only when equal, since one may name something (a pull request, a year, a version), others within
   0.5%, and never when one way of reading both makes them whole and apart (3.412 and 3.415 are 3412 and 3415 in
   Portuguese). Anything else goes to the judge, asked whether the script's message would have told the
   people the same as the agent's: sure it would (0.8 and up), they agree; likely not (under 0.5), they disagree and
   the script is retired; unsure, no judge, or a run of a confidential thread (which no judge reads), the firing proves
   nothing. Code alone never finds two reports different: a time of day or a word apart is the judge's to weigh. An
   agent that woke itself (`wake_me`) where the script would only have posted disagrees, and a report delivered for an
   agent that handed nothing off proves nothing. An escalation, and a firing the agent didn't finish, prove nothing
   either way; three escalations in a row retire it, in shadow or at a recheck (§4), since nothing there tells the
   agent of them. The judge counts amounts within half a percent (a count, a total, a price) and clock times minutes
   apart as the same, and a number that names something as the same only when equal.
3. **Active.** Three agreements promote it (a disagreement retires it first). The routine's creator is told once, and
   the routine's page says it with Undo ("Voltar ao agente"), as an applied improvement (ADR 0219).

A routine run teaches nothing by itself (ADR 0250) and never manages routines (ADR 0053 §2): the proof, run by code
against what the agent did, stands where a person's click would. What a script can do is never more than its run
could (§1), so outside text the agent read can at most make a script that misjudges news, which the shadow catches
and the recheck finds later. The judge reads both messages as data, and only ever decides one firing of the proof.

### 4. How it stays honest

- A script that throws, escalates or breaks a limit hands that firing to the agent. Three failures in a row retire it.
- Its routine's instructions, report policy, destination or agent changing retire it at once: its source changed.
- It goes back to shadow for one firing every 7 days (routines that fire hourly or more often), 14 days (up to
  daily) or 28 days (rarer), compared as in §3 (its message too): an agreement confirms it until the next, a
  disagreement retires it, an escalation proves nothing, so the next firing is the recheck again.
- A report nobody received (the routine was paused or deleted, or its creator can no longer post where it reports, as
  it went out: its routine run is skipped with why) leaves the script's state as it came in and is no firing it did:
  the next one finds the same news and tells it.
- A person retires it from the routine's page; a new proposal replaces the live one.
- A retired script runs no more. The agent's next good firing may write another (30 days on, when a person sent it
  back); the question after it says why the last one went, so it can do better.

### 5. People

People know a routine's script as its **habit** ("Hábito" in Portuguese, the glossary's word in every other
language): the routine became a habit, a run was done by habit. "Script" names a language and a file to most people,
while a habit says what happened: the agent did the same work so often that it now does it the same way without
thinking. The code, the table, this record and the agent's own tool keep the word script, which is exact for a model
and a programmer. Where the agent's own words reach people (a firing its script failed or handed over, whose summary
and report they read), it is told their name with its article ("o hábito" in Portuguese): told "script", a real agent
wrote "the routine's script failed" under a run the page calls "the habit failed"; told the bare word, it wrote "o
habitual". The routine's page, on the web and the phone, shows whether it became a habit, since when,
how often it went to the agent, and the script's own description and code to the same people who read its
instructions (ADR 0053 §9); everyone else sees its outcomes. Whoever may edit the routine can send it back to the
agent. Each run of its history says whether the habit did it alone.

A routine becomes a habit only where its people want it: "Pode virar hábito" ("Can become a habit"), on the routine's
page for whoever may edit it (`routines.scripts_allowed`), a widget's routine's too, is off by default. Habits are
new, and a script that does a routine's work in the agent's place is a change people should choose routine by
routine, and can watch, before it is the default; a feature flag per workspace was weighed and left out, since the
switch already lets habits come gradually. On, the next firing may ask, whatever the agent answered before. Off, its
habit retires at once, tested or doing the firings (`off`), no script runs, the agent is never asked for one and its
tool is never listed. Off costs nothing either: the switch travels in the firing's brief (`RoutineBrief.scripts`), read
with the routine as it fires, and every check of the run (its script's turn, its tool's listing on every call, the
question's lock, what a script handed over) reads it there first. The Tool Gateway hands its sources the authority it
reads for each listing and call anyway, brief included (`ListedFor`), and the statement that ends a routine run returns
its script line for the settling, so a firing with the switch off sends the database nothing for habits. A trial that passes as the switch goes off is not saved: `saveScript` locks the routine's row
first, so the switch either comes before it or retires what it saved. The switch shows where a habit fits (a routine
of a kind that takes one, firing five times a week or more by its schedule, paused too, a widget's only on a widget a
script may redo) or while the routine has one. Who only reads a routine sees its habit, never the switch. A habit
retired as `off` is not shown as one that went back to the agent: the switch says it.

### 6. Widgets

A widget's routine (ADR 0135 §4) can have a script too. It ends in `update(data, summary)` (the widget's new data and
a line for its history) or `escalate`, never `report` or `silent`, and is given `shown`, the data the widget showed
before. On top of §1 to §5:

- Only a widget a script may redo: one that already shows data and isn't a draft, whose alert is off (whether an
  update deserves an alert is its agent's call each time), that shows no sentences (`text`, written again on every
  update), and that no verified read keeps (ADR 0308's read goes first). A script beside the agent never stands in the
  way of that read's proof: its calls are marked `byScript` on the run's steps and never count as the agent's.
- Only its scheduled updates: its first build, a person's Update now and a change request stay the agent's.
- Its data are checked as `update_widget` checks an agent's plain update (shape, the note's length for the widget's
  width, its format and kind), and an active script's update goes through that tool: the widget, its history and its
  routine run end as after the agent's update, the sources the agent named stay, and no alert is ever raised by it.
- Its trial must give the data the agent just gave `update_widget` in that same run: the same fields and items, every
  text the same words (spacing, case and a closing period aside) and every number within 0.5%. In shadow and at a
  recheck the same comparison, with the agent's own update of that firing, is the agreement; an agent that made no
  update proves nothing. A widget whose agent words its note afresh each time stays with the agent. The script's data
  wait on its routine run only until that run is settled.
- What it was proved on (the widget's agent, instructions, format and kind, alert, board, draft, and the width that
  sets its note's length) is kept hashed with it (`routine_scripts.widget_fingerprint`): any of it changing retires it
  (`edited`; another agent, `agent_changed`). A change of these that its routine follows (`syncWidgetRoutine`: its
  instructions, agent or board) retires it at once; one that reaches the widget otherwise (its width on the board's
  layout, its alert, its kind) at its next update, which checks before any script runs. That update is the agent's. As
  when a routine's work changes (§4), new instructions, another agent or a script retired by the change let the next
  update ask for another. An update after a read that failed, even one the script caught, goes to the agent.
- The question comes once the agent's own update of a scheduled firing is done, on a widget that updates at least
  five times a week, and says what the trial must match.

## Consequences

A firing with nothing new costs no tokens and wakes no computer, and a mechanical report is posted in seconds. A
firing that needs judgment still costs a model run, with the reads done. The mechanical part of a script reads outside
text as data only: it cannot be talked into anything. A script can be wrong about what is news; the shadow and the
recheck bound how long. Routines whose work needs a computer's own tools (a browser, a local repository, a local MCP
server) or a write keep the agent, as do widgets whose update needs judgment each time (a note worded afresh, an
alert, a read with the browser); a widget a script updates costs no tokens on its scheduled updates. Each server
carries a 0.5 MB WebAssembly module more, loaded on first use. A routine whose people turned habits on and has none pays
one short turn every 14 days for the question, in a warm session; with the switch off, as it starts, nothing changes
for a routine until someone turns it on, its runs' reads included (§5). A judge's question is asked only where a trial, a
firing in shadow or a recheck posted a message that code can't match with the agent's, so a few times a script.
