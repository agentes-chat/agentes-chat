import { and, type Database, eq, schema, sql } from "@agenteschat/db";
import { personalComputer } from "./devices";
import { type MachineRow, machineView } from "./machines";
import { DISK_WARN_USE } from "./notification-producers";
import { can, getMembership } from "./organizations";

/** What agents are told of their computer's disk (ADR 0115, addendum of 2026-12-29). */

/** The computer's row, as far as its disk goes. */
export type DiskMachine = Pick<
  MachineRow,
  "id" | "name" | "kind" | "pairedByUserId" | "belongsToWorkspace" | "executors" | "load"
>;

/** The share of the disk an agent's home holds from which it hears that the disk is full: who holds less can't fix it. */
export const DISK_HOLDER_SHARE = 0.05;

/**
 * The one standing sentence, in the cached prompt. `asks`: every command waits for a person's approval, so tidying up
 * would only pile up cards.
 */
export const diskHabit = (asks: boolean) =>
  asks
    ? "Check the free space before putting more than 1 GB there."
    : "Check the free space before putting more than 1 GB there, and when a task is over delete the copies, builds and downloads you made only to do it, never anything unsaved, unpushed or not yours.";

/**
 * Prints each copy of a repository that holds nothing its server lacks, and says nothing of the others. A failed step
 * keeps the copy: the server must answer now, since a copy nobody can clone again isn't a spare one. `$lent`: the
 * object folders other copies in this home borrow from. Containers' storage is never walked.
 */
export const SPARE_COPIES = String.raw`lent=$(find ~/ \( -name node_modules -o -path '*/share/containers' \) -prune -o -path '*/objects/info/alternates' -exec cat {} + 2>/dev/null | while read -r o; do cd "$o" 2>/dev/null && pwd -P; done)
spare() (
  export GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0
  d=$(cd "$1" && pwd -P) && [ "$(git -C "$d" rev-parse --show-toplevel)" = "$d" ] || exit 1
  case $d in */.worktrees/*) exit 1;; esac
  set --; n=1; [ -d "$d/.git" ] && set -- --all --reflog && n=$(git -C "$d" worktree list | wc -l)
  recent=$(find "$d" -mtime -3 -print -quit) && changed=$(git -C "$d" status --porcelain -unormal) &&
  ignored=$(git -C "$d" ls-files -oi --exclude-standard --directory) &&
  git -C "$d" remote get-url origin | grep -qE '^(https?|ssh)://|^[^/]+@[^/]+:' &&
  server=$(git -C "$d" ls-remote origin) &&
  unsent=$({ printf '%s\n' "$server" | cut -f1; git -C "$d" for-each-ref --format='%(objectname)' refs/remotes/origin; } | sed 's/^/^/' | git -C "$d" rev-list -1 --ignore-missing --stdin HEAD "$@") &&
  [ -z "$recent$changed$unsent" ] && [ "$n" -eq 1 ] && [ ! -d "$d/.git/modules" ] &&
  ! git -C "$d" ls-files -v | grep -q '^[[:lower:]S]' &&
  ! printf '%s\n' "$lent" | grep -qF "$d/.git/objects" &&
  ! printf '%s\n' "$ignored" | grep -qvE '^$|(^|/)(node_modules|dist|build|out|target|coverage|\.next|\.turbo|\.venv|venv|__pycache__|\.gradle|\.cache)/$' &&
  echo "$d"
)`;

const TIDY = [
  "If this turn is work on that computer, finish it, then clear what is left of your own finished tasks there: extra copies of repositories, builds, downloads, your own caches. Stop after 5 minutes: the rest can go on a later turn. Skip it if du shows little left.",
  "Delete a repository's copy only when the check below prints its path; the ones it leaves out stay. If the .git in it is a file, it is a linked worktree: use git worktree remove, never --force. Delete only exact paths you just listed, never a pattern, and a link itself, never what it points to.",
  "Never without a person's yes: anything a person or another agent made or asked you to keep, the shared folder, .worktrees, containers, images, volumes, databases, credentials, hidden folders that aren't caches. Never open a volume or a database to see what is in it: a container started only to look can delete the volume. In doubt, leave it.",
  `\`\`\`bash\n${SPARE_COPIES}\nfor d in <the copies you listed>; do spare "$d"; done\n\`\`\``,
].join("\n");

const NOT_NOW = "Don't bring the disk up with people unless they ask.";

/** The one suggestion's words: what it says, and who acts on a yes. */
const thisOnce = (says: string, onYes: string) =>
  `This once, you may raise it. After your answer, add one or two short sentences in this person's language: how full the computer's disk is, ${says}, as a question. Leave it out if your answer already asks them something or something urgent is going on. ${onYes} If they say no or don't answer, don't raise it again.`;

const SUGGEST = thisOnce(
  "what of yours takes the most, and what you suggest clearing",
  "Clear that only after they say yes, and only what they said yes to.",
);
const SUGGEST_ASKING_AGENTS = thisOnce(
  "which agent keeps the most, and an offer to ask it to tidy up",
  "Ask the agents only after they say yes.",
);

const gb = (n: number) => `${n >= 10 ? Math.round(n) : Math.round(n * 10) / 10} GB`;

const opening = (name: string, load: NonNullable<MachineRow["load"]>) =>
  `# Disk of "${name}"\nIt is ${Math.round((load.diskUse ?? 0) * 100)}% full${load.diskFreeGb === undefined ? "" : `, ${gb(load.diskFreeGb)} free`}.`;

/** Its disk is past the line its admins hear of, and it isn't one person's own computer, which is theirs to tidy. */
const fullDisk = (machine: DiskMachine) =>
  !personalComputer(machine) && (machine.load?.diskUse ?? 0) >= DISK_WARN_USE ? machine.load : null;

/**
 * Takes the one suggestion there is for this crossing (`load.diskAsked`): of runs that ask at once, one gets it. A run
 * that then fails or says nothing has spent it, since hearing it twice is worse than not at all.
 */
async function takeSuggestion(db: Database, orgId: string, machineId: string): Promise<boolean> {
  const { machines } = schema;
  const taken = await db
    .update(machines)
    .set({ load: sql`jsonb_set(${machines.load}, '{diskAsked}', to_jsonb(${new Date().toISOString()}::text))` })
    .where(
      and(
        eq(machines.orgId, orgId),
        eq(machines.id, machineId),
        sql`${machines.load}->'diskAsked' is null`,
        sql`(${machines.load}->>'diskUse')::float8 >= ${DISK_WARN_USE}`,
      ),
    )
    .returning({ id: machines.id });
  return taken.length > 0;
}

/**
 * What an agent reads of a full disk, once a run, out of the cached prompt; null when its own home holds little of it.
 * `person`: who just wrote to it in their own DM, the only place where it may suggest a clean-up, once a crossing, and
 * only the agent that keeps the most, to someone who may decide. `asks`: no tidying by itself (`diskHabit`).
 */
export async function agentDiskNote(
  db: Database,
  input: {
    orgId: string;
    agent: { id: string; ownerUserId: string | null };
    machine: DiskMachine;
    asks: boolean;
    person: string | null;
  },
): Promise<string | null> {
  const { orgId, agent, machine, person } = input;
  const load = fullDisk(machine);
  const home = load?.diskAgents?.[agent.id];
  if (!load?.diskGb || home === undefined || home < load.diskGb * DISK_HOLDER_SHARE) return null;
  const suggests =
    person !== null &&
    !load.diskAsked &&
    home >= Math.max(...Object.values(load.diskAgents ?? {})) &&
    (agent.ownerUserId === person || can(await getMembership(db, person, orgId), "configure")) &&
    (await takeSuggestion(db, orgId, machine.id));
  if (input.asks && !suggests) return null;
  return [
    `${opening(machine.name, load)} Your home there held ${gb(home)} when it was last measured (every 6 hours).`,
    input.asks ? "" : TIDY,
    suggests ? SUGGEST : NOT_NOW,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * What the right hand reads of it, in its own DM with someone who may see that computer's disk (`machineView`): who
 * keeps the most, so a clean-up they ask for goes to those agents. `wrote`: that person just wrote there, so it may
 * take the one suggestion.
 */
export async function rightHandDiskNote(
  db: Database,
  input: { orgId: string; agentId: string; machine: DiskMachine; person: string; wrote: boolean },
): Promise<string | null> {
  const { orgId, machine, person } = input;
  const load = fullDisk(machine);
  if (!load) return null;
  const { disk, agents } = await machineView(db, person, orgId, machine.id);
  if (!disk) return null;
  const least = (load.diskGb ?? Number.POSITIVE_INFINITY) * DISK_HOLDER_SHARE;
  const most = agents
    .filter((a) => a.id !== input.agentId)
    .map((a) => ({ handle: a.handle, holds: disk.agents?.[a.id] ?? 0 }))
    .filter((a) => a.holds >= least)
    .sort((a, b) => b.holds - a.holds)
    .slice(0, 3);
  const suggests = input.wrote && !load.diskAsked && (await takeSuggestion(db, orgId, machine.id));
  return [
    `${opening(machine.name, load)}${
      most.length > 0
        ? ` The agents keeping the most: ${most.map((a) => `@${a.handle} ${gb(a.holds)}`).join(", ")}.`
        : ""
    } Each agent can clear only its own files there, and you only yours. When this person asks to free up space, hand it to ${
      most.length > 0 ? "those agents" : "the agents that work there"
    } with tell_agent: clear what is left of their finished tasks with nothing unsaved or unpushed, and list the rest with sizes, without opening a volume or a database. Then tell this person what was freed and what needs their yes.`,
    suggests ? SUGGEST_ASKING_AGENTS : "Don't bring the disk up unless they ask.",
  ].join("\n");
}
