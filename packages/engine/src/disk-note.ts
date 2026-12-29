import { and, type Database, eq, inArray, isNull, ne, schema, sql } from "@agenteschat/db";
import { listsAgentSql } from "./audience";
import { personalComputer } from "./devices";
import type { MachineRow } from "./machines";
import { DISK_WARN_USE } from "./notification-producers";
import { can, getMembership } from "./organizations";
import { fresh } from "./telemetry";

/** What agents are told of their computer's disk (ADR 0115, addendum of 2026-12-29). */

/** The computer's row, as far as its disk goes. */
type DiskMachine = Pick<
  MachineRow,
  "id" | "name" | "kind" | "pairedByUserId" | "belongsToWorkspace" | "executors" | "load"
>;

/** The share of the disk an agent's home holds from which it hears that the disk is full: who holds less can't fix it. */
const DISK_HOLDER_SHARE = 0.05;

/**
 * The one standing sentence, in the cached prompt. `asks`: every command waits for a person's approval, so tidying up
 * would only pile up cards.
 */
export const diskHabit = (asks: boolean) =>
  asks
    ? "Check the free space before putting more than 1 GB there."
    : "Check the free space before putting more than 1 GB there, and when a task is over delete the copies, builds and downloads you made only to do it, never anything unsaved, unpushed or not yours.";

/**
 * Prints each copy of a repository whose every commit its server has now and whose files can all be made again, and
 * says nothing of the others; a failed step keeps the copy. What the server has is asked once an address (`sent`: the
 * commits of all its refs, without their files), never read from the copy's own `refs/remotes`, which may be another
 * server's or a folder's, or name branches since deleted; `ulimit` stops one that sends everything all the same, so the
 * asking never fills the disk. `$lent`: the object folders other copies in this home borrow from. `/proc`: a copy a
 * running program works in stays; only Linux computers measure each agent's home. One `readlink` a program: given them
 * all, some stop at the first they may not read.
 */
export const SPARE_COPIES = String.raw`export GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0
h=$(cd ~ && pwd -P); t=$(mktemp -d)
lent=$(find "$h" \( -name node_modules -o -path '*/share/containers' -o -path '*/objects/[0-9a-f][0-9a-f]' \) -prune -o -path '*/objects/info/alternates' -exec cat {} + 2>/dev/null | while read -r o; do cd "$o" 2>/dev/null && pwd -P; done)
sent() (
  ulimit -f 1000000; : > "$2"
  git init -q --bare "$2.git" && git -C "$2.git" fetch -q --filter=tree:0 "$1" '+refs/*:refs/*' && git -C "$2.git" rev-list --all | sort > "$2"
)
none() { o=$("$@") && [ -z "$o" ]; }
spare() (
  d=$(cd "$1" && pwd -P) && [ "$(git -C "$d" rev-parse --show-toplevel)" = "$d" ] || exit 1
  case $d in */.worktrees/*) exit 1;; "$h"/*) ;; *) exit 1;; esac
  if [ -d "$d/.git" ]; then set -- --all --reflog; else set -- $(git -C "$d" log -g --format=%H HEAD); fi
  none find "$d" -mtime -3 -print -quit && none find "$d" -name '*.git' ! -path "$d/.git" -print -quit &&
  none git -C "$d" status --porcelain -unormal && ! git -C "$d" ls-files -v | grep -q '^[[:lower:]S]' &&
  ignored=$(git -C "$d" ls-files -oi --exclude-standard --directory) &&
  ! printf '%s\n' "$ignored" | grep -qvE '^$|(^|/)(node_modules|dist|build|target|coverage|\.next|\.turbo|\.venv|venv|__pycache__|\.gradle|\.cache)/$' &&
  { [ -f "$d/.git" ] || [ "$(git -C "$d" worktree list | wc -l)" -eq 1 ]; } && [ ! -d "$d/.git/modules" ] &&
  ! for p in /proc/[0-9]*/cwd; do readlink "$p"; done 2>/dev/null | sed 's|$|/|' | grep -qF "$d/" &&
  ! printf '%s\n' "$lent" | grep -qF "$d/.git/objects" &&
  url=$(git -C "$d" remote get-url origin) && printf '%s\n' "$url" | grep -qE '^(https?|ssh)://|^[^/]+@[^/]+:' &&
  s=$t/$(printf '%s' "$url" | cksum | tr -d ' ') && { [ -e "$s" ] || sent "$url" "$s"; } && [ -s "$s" ] &&
  commits=$(git -C "$d" rev-list HEAD "$@") && unsent=$(printf '%s\n' "$commits" | sort | comm -23 - "$s") &&
  [ -z "$unsent" ] && echo "$d"
)`;

/** Prints `done` when this home was tidied in the last day, and otherwise says that it is being tidied now. */
export const TIDIED_TODAY = `[ -n "$(find ~/.disk-tidied -mtime -1 2>/dev/null)" ] && echo done || touch ~/.disk-tidied`;

const TIDY = [
  `If this turn is work on that computer, finish it, then clear what is left of your own finished tasks there: extra copies of repositories, builds, downloads, your own caches. At most once a day: first run \`${TIDIED_TODAY}\`, and if it prints done, leave it all for another day, unless you were asked to clear. Stop after 5 minutes.`,
  "Clear nothing another conversation or a running program of yours may be using, and nothing that changed in the last 3 days.",
  "Delete a repository's copy only when the check below prints its path; the ones it leaves out stay. If the .git in it is a file, it is a linked worktree: use git worktree remove, never --force. Delete only exact paths you just listed, never a pattern, and a link itself, never what it points to.",
  "Never without a person's yes: anything a person or another agent made or asked you to keep, the shared folder, .worktrees, containers, images, volumes, databases, credentials, hidden folders that aren't caches. Never open a volume or a database to see what is in it: a container started only to look can delete the volume. In doubt, leave it.",
  `\`\`\`bash\n${SPARE_COPIES}\nfor d in <the copies you listed>; do spare "$d"; done; rm -rf "$t"\n\`\`\``,
].join("\n");

const NOT_NOW = "Don't bring the disk up with people unless they ask";

/** The one suggestion's words: what it says, and who acts on a yes. */
const thisOnce = (says: string, onYes: string) =>
  `This once, you may raise it. After your answer, add one or two short sentences in this person's language: how full the computer's disk is, ${says}, as a question. Leave it out if your answer already asks them something or something urgent is going on. ${onYes} If they say no or don't answer, don't raise it again.`;

const SUGGEST = thisOnce(
  "what of yours takes the most, and what you suggest clearing",
  "Clear that only after they say yes, and only what they said yes to.",
);
/** The right hand's: `named` when it was told who keeps the most. */
const suggestAsking = (named: boolean) =>
  thisOnce(
    named
      ? "which agent keeps the most, and an offer to ask it to tidy up"
      : "and an offer to ask the agents that work there what of theirs could go",
    "Ask the agents only after they say yes.",
  );

const gb = (n: number) => `${n >= 10 ? Math.round(n) : Math.round(n * 10) / 10} GB`;

const title = (name: string) => `# Disk of "${name}"`;

const figures = (load: Pick<NonNullable<MachineRow["load"]>, "diskUse" | "diskFreeGb">) =>
  `It is ${Math.round((load.diskUse ?? 0) * 100)}% full${load.diskFreeGb === undefined ? "" : `, ${gb(load.diskFreeGb)} free`}.`;

/**
 * Its disk as last told, while that is of the last day and past the line its admins hear of, and it isn't one person's
 * own computer, which is theirs to tidy.
 */
const fullDisk = (machine: DiskMachine) => {
  const load = personalComputer(machine) ? null : fresh(machine.load, new Date());
  return load && (load.diskUse ?? 0) >= DISK_WARN_USE ? load : null;
};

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
 * `person`: who just wrote to it in their own DM. Only there, and only for someone who may decide (its owner, or who
 * configures the workspace), does it read the figures, and the agent that keeps the most may suggest a clean-up once a
 * crossing. `asks`: no tidying by itself (`diskHabit`).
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
  const decides =
    person !== null && (agent.ownerUserId === person || can(await getMembership(db, person, orgId), "configure"));
  const suggests =
    decides &&
    !load.diskAsked &&
    home >= Math.max(...Object.values(load.diskAgents ?? {})) &&
    (await takeSuggestion(db, orgId, machine.id));
  if (input.asks && !suggests) return null;
  return [
    title(machine.name),
    decides
      ? `${figures(load)} Your home there held ${gb(home)} when it was last measured (every 6 hours).`
      : "It is almost full, and your home there holds a good part of it.",
    ...(input.asks ? [] : [TIDY]),
    suggests ? SUGGEST : `${NOT_NOW}, and tell its figures only to an owner, an admin or your own owner.`,
  ].join("\n");
}

/**
 * What the right hand reads of it, in its own DM with someone the apps show that computer's disk to (`machineView`):
 * who keeps the most, so a clean-up they ask for goes to those agents. With nobody to name (every agent one user there,
 * or something else fills it) the agents have no check to go by, so they are only asked what could go. `wrote`: that
 * person just wrote there, so it may take the one suggestion.
 */
export async function rightHandDiskNote(
  db: Database,
  input: { orgId: string; agentId: string; machine: DiskMachine; person: string; wrote: boolean },
): Promise<string | null> {
  const { orgId, machine, person } = input;
  const { agents } = schema;
  const load = fullDisk(machine);
  if (!load) return null;
  const membership = await getMembership(db, person, orgId);
  if (!membership || !(can(membership, "configure") || machine.pairedByUserId === person)) return null;
  const least = (load.diskGb ?? Number.POSITIVE_INFINITY) * DISK_HOLDER_SHARE;
  const holds = new Map(Object.entries(load.diskAgents ?? {}).filter(([, n]) => n >= least));
  const holders = holds.size
    ? await db
        .select({ id: agents.id, handle: agents.handle })
        .from(agents)
        .where(
          and(
            eq(agents.orgId, orgId),
            eq(agents.machineId, machine.id),
            inArray(agents.id, [...holds.keys()]),
            ne(agents.id, input.agentId),
            isNull(agents.archivedAt),
            listsAgentSql("agents", sql`${person}::text`, membership),
          ),
        )
    : [];
  const most = holders
    .map((a) => ({ handle: a.handle, holds: holds.get(a.id) ?? 0 }))
    .sort((a, b) => b.holds - a.holds)
    .slice(0, 3);
  const suggests = input.wrote && !load.diskAsked && (await takeSuggestion(db, orgId, machine.id));
  return [
    title(machine.name),
    most.length > 0
      ? `${figures(load)} The agents keeping the most: ${most.map((a) => `@${a.handle} ${gb(a.holds)}`).join(", ")}. Each agent can clear only its own files there, and you only yours. When this person asks to free up space, hand it to those agents with tell_agent: clear what is left of their finished tasks with nothing unsaved or unpushed, and list the rest with sizes, without opening a volume or a database. Then tell this person what was freed and what needs their yes.`
      : `${figures(load)} When this person asks to free up space, ask the agents that work there with tell_agent to list what of theirs could go, with sizes, deleting nothing and without opening a volume or a database. Then tell this person what needs their yes.`,
    suggests ? suggestAsking(most.length > 0) : `${NOT_NOW}.`,
  ].join("\n");
}
