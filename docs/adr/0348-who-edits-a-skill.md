# 0348. Who sees and edits a skill, and what happens to a change

- Status: Accepted
- Date: 2026-12-28
- Extends [0020](0020-skills.md) (skills), [0120](0120-agents-learn-on-their-own.md) (agents improve skills) and
  [0219](0219-agents-apply-their-improvements.md) (the review of agents' changes).
- Code: `packages/engine/src/skill-access.ts` (levels), `skill-check.ts` (the evaluation), `skill-changes.ts` (what
  waits, what is decided), `skills.ts` (versions kept)

## Context

A team skill is instructions several agents follow. Giving one to an agent never let anyone edit it, but the rule on who
could was coarse: whoever manages agents rewrote any team skill at once, and so did any agent that had it on, with its
creator told afterwards. The creator, without that permission, couldn't change their own skill. Nobody answered for a
skill, nobody else could offer a change, and nothing looked at one before the agents followed it. Every member also
read every team skill whole, whatever it held: only a personal skill was closed, and it is of one person.

## Decision

### 1. Every team skill has a person responsible

`skills.responsible_user_id`: who installed or wrote it, who asked an agent to make it, and for one an agent learned by
itself, that agent's owner. They, or who manages agents, pass it on. When they leave the workspace it goes where their
agents go (`heirOf`). With nobody responsible, who manages agents looks after it. A personal skill (`owner_user_id`)
stays its person's alone and none of this applies to it, but how its agents change it.

### 2. Three levels, for people and for agents

| Level | What it does |
| --- | --- |
| Edits | The change is live once the evaluation passes |
| Suggests | The change waits for the person responsible |
| Only uses | Reads it and gives it to their agents |

- **Everyone** (`everyone_level`): suggests, unless changed.
- **People and roles named** (`editor_*_ids`, `suggester_*_ids`): the highest level a person gets, from any of them, is
  theirs.
- **The agents that have it on** (`agents_level`): empty follows the workspace's "Agents improve skills on their own"
  (on: edits, off: only uses). It takes the place of the skill's own switch and of its lock: both are "only uses", and a
  skill whose agents only use it is never archived for disuse, as a locked one never was.
- **Who manages agents** edits every team skill, as before: that key already rewrites any agent. Their change is
  evaluated like anyone's, and the person responsible hears of it.

**Who sees and uses it** is the floor of the same scale. Everyone, unless changed: with `everyone_level` at `none` only
the people and roles on a list see it, those who edit or suggest and those named just to use it (`viewer_*_ids`). For
anyone else it isn't there: no page, no name in a list, and an agent that has it on doesn't use it when they are the one
asking (the person behind a run, ADR 0144), nor when nobody is. Who edits an agent that has it on and doesn't see it
finds its name there and may only turn it off, as with someone else's personal skill. Who manages agents sees every team
skill. Opening it to everyone again clears the list.

The person responsible and who manages agents set the levels, delete the skill, decide what waits and choose whether new
agents get it. Installing a team skill still takes `manage_agents`.

### 3. The evaluation

The person responsible changes their skill at once: nobody checks it. Anyone else's change is evaluated first
(`checkSkillChange`):

1. **Code, always.** A credential is refused outright. A link or an email address the skill didn't have, a file that
   runs, or a change to what agents may do without asking is held.
2. **The workspace's AI**, when code found nothing: the summary model, else the judge, else a plan (the order of ADR
   0219). It reads the whole diff and holds a change that drops a check or a limit, contradicts the rest, sends something
   somewhere new or reads as planted by someone else's text. It answers with one line, in the language of the person
   responsible.

It passes: a new version, live, with Undo, and the person responsible is told. It finds something, or no AI could
answer: the change waits for them with the reason. An agent's own change that no AI could weigh is decided by code alone,
as ADR 0219 already does, or a workspace whose agents run only on plans would stop learning.

Saving waits for the evaluation for a few seconds and answers with how it ended; past that a job finishes it
(`skills.check`), so a restart or a busy plan loses nothing.

A suggestion is evaluated too. It changes nothing about who decides: the person responsible reads the result beside it.

### 4. What waits, and who decides

`skill_changes` holds each change by someone who isn't responsible: its text, its files, the version it was made on, the
evaluation and how it ended.

- **Decided by** the person responsible, or who manages agents. Never by who made it, whatever they manage: they would
  be approving their own change past the evaluation that held it.
- **Approve**, as it is or edited first; **refuse**, with a word on why or none. Its author hears either. Undo on an
  approval brings the choice back.
- Its author can take it back. A new one from the same person on the same skill takes the place of the one waiting.
- When someone else becomes responsible, by choice or because the one before left, they are asked about what waits.
- A skill made personal takes nothing others had sent with it: its waiting changes and their files are deleted.
- When the skill changed meanwhile, the two are joined line by line. Where both touched the same lines nothing is
  overwritten: the change waits, and who decides edits it.

Files of a waiting change are rows of `skill_files` under a negative version, so moving storage or counting its use
sees them, and nothing that reads a skill's version does.

### 5. Agents

An agent's change to a team skill goes through the same evaluation and the same queue as a person's. The proposals of
ADR 0219 stay for personal skills, and for what was already waiting there.

- An agent that edits: its change is evaluated in the call, then live with its receipt, as before. A file that runs waits
  apart from the rest, so it holds nothing else back.
- One that suggests: it waits, and the agent is told who for. One that only uses the skill is refused.
- Asked by a person in their own words, the higher of the two levels counts, and when that is the person's the change is
  theirs. The person responsible asking has it at once, files that run included, whatever the agents' level.
- After reading outside content, code alone never lets an agent's change in: without an AI to read it, it waits.
- An agent changes another agent's skill only by suggesting, unless the person who asked edits it.
- A fix to a skill the agent made itself tells nobody: its page has it.

### 6. Versions are kept

`skill_versions` keeps the text each new version replaced (the last 50), so each one shows what it changed and the skill
goes back to any of them, files included. Going back is a change like another. An agent always follows the version in
use: to keep an old one for one agent, the skill is copied.

### What doesn't change

- **An update from its link** (ADR 0020): text at once, what runs or would replace an agent's change waits, now for the
  person responsible.
- **Which agents have a skill** is who edits the agent (ADR 0085).
- **A workspace of one person**: they are responsible for every skill.

### 7. AI apps connected to the workspace

They act as the person (ADR 0119), so they read what waits (`list_skills`), and `knowledge` decides it, sets who sees and
edits a skill and brings a version back, with that person's level. `update_skill` says when a change isn't live.

## Existing skills

The migration makes the creator responsible while they are still in the workspace, else the owner of the agent that
learned the skill, else nobody. Everyone suggests. A locked skill, or one with its own switch off, has agents that only
use it; one with its switch on has agents that edit. Installed apps that send the lock or the switch keep working: both
write the level.

## Consequences

- One more model call per change by someone who isn't responsible, recorded with the workspace.
- A person who manages agents no longer changes someone else's skill unseen: it is evaluated and its responsible told.
- Closing a skill closes the skill, not what was made with it: a reply an agent wrote in a channel for someone who sees
  it stays there, and a script it copied to its computer stays in the agent's folder, as with a personal skill.
- Someone without permission over agents can now improve a skill they rely on, and its creator can always edit it.
