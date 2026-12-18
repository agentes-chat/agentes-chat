# 0318. Routine habits can hand exceptional task changes to the agent

- Status: Proposed
- Date: 2026-12-18
- Amends [0317](0317-routine-scripts.md) §1, §3, §4 and §5. Its sandbox, permissions, opt-in and Undo still apply.

## Context

A price monitor may read the same page every hour and open a task for Finance once a month. Retiring the
monitor on that one write wastes the work it has proved it can do. Ignoring every write on a handover
would also let a script hide work the agent regularly needs to do. Run counts alone tell people little
about how much time or model use the habit saves.

## Decision

### The agent handles the exception

A scheduled conversation script may end with `escalate(reason, facts, "create_issue")` after inspecting
a successful source response. The other predictions are `update_issue` and `comment_issue`. A widget
cannot predict a task. The third argument names a single expected action. The script has no task write
tool and chooses neither the arguments nor the authorization for the action. The agent decides from
the routine's original instructions, checks the source and acts under its usual grants and approvals.

In shadow, at a periodic review and the first time an active script predicts an unverified action, the
agent works independently. It receives no prediction, reason, facts or invitation to replace the script.
A successful check is specific to the workspace, routine, script version and action for up to 28 days.
On intervening handovers the agent may see the reason and facts as untrusted data. Every handover still
has to match what the agent actually did.

The gateway identifies the resolved local task tool on the agent's call. The ledger requires exactly
one such write and a successful result with its call ID and a task ID, in a completed, non-confidential
agent run. If a person has to approve the task, the cursor waits. The request and result must both
identify the same approval for this call, agent and run. The gateway checks the action hash and current
grants before executing it. Only a person's approval followed by successful execution qualifies. Each
new call goes through the gateway again.

A missing or different write, another incompatible action, a refusal, an unrelated approval or a
recorded computer action disqualifies the habit. A report delivered before an agent failure stays in
the history and provides no proof. The action's kind is all the check establishes. The agent remains
responsible for choosing the right task and content.

A checked handover advances the cursor once. It never earns one of the three agreements for promotion
or delays periodic review. In shadow it counts towards the existing three inconclusive runs in a row.
In active use it counts as a handover. Proposals still require an ordinary firing. Routines with their
own actions, prepared actions for a slot and ordinary runs with writes keep their previous safeguards.

### Improving a habit

On every third handover, if at least half of the active runs needed the agent, an ordinary handover can
invite a repair in the same turn. Task predictions and widget updates receive no such invitation. A
replacement must target the current habit, change its code and handle the trial without handing it back.
Saving it retires the previous version. The replacement starts in shadow with no inherited agreements
or action checks. Asking for a repair needs no separate model turn.

### Measuring use

Opening the habit's code on the web or phone loads the same detail, under the routine's instruction
read policy. The last seven days include completed scheduled attempts by this version, including
tests, handovers and failures. Count a run without AI only when the active script finished it without
a model choice or a model usage record. Sum input, output, cache reads and cache writes. Elapsed time
runs from the start of agent work to the close of the routine run, including any wait in between.
Missing measurements stay unknown. Amounts require `view_usage` and fully priced workspace API use.

Show a separate estimate only for completed active runs with at least three independent agreements for
the same version, brain kind and outcome (silence or report). Use the original proof period and the
last seven days. For each comparable run subtract the agent reference average from actual use, then
sum the differences. Count only the agent's model calls in the reference and subtract the script's
runtime from the reference duration. Include the active script's model choices in its actual use.
Show the number of runs compared. A negative difference means a saving, a positive one an increase.

## Consequences

No additional scheduled run, worker or table is needed. The private run record holds the pending
prediction and then only a successful independent check. The routine list stays on its existing queries.

Verifying an action can still cost a full agent turn. The estimate describes comparable completions
only. It cannot tell what the agent would have done on an unseen input or guarantee a net saving after
testing and handovers. Price, model and source changes can affect the comparison.
