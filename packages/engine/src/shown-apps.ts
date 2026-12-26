import { APP_SHARE, APPS_PROTOCOL, type MachineReplies, type MachineRequest, type PubSub } from "@agenteschat/adapters";
import {
  and,
  type Database,
  desc,
  type Executor,
  eq,
  gt,
  gte,
  isNotNull,
  isNull,
  lte,
  not,
  or,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import { recordAudit } from "./audit";
import { agentOf, ENDED_TOLD_MS, type HoldView, holdsChanged } from "./machine-holds";
import type { MachineCaller } from "./machine-hub";
import { openOrg } from "./standing";

const { agents, channels, machines, organizations, shownApps } = schema;

/**
 * Web apps agents run on their computers and show to a conversation's people (`show_app`, ADR 0344): which are live,
 * and how each ends. An app is one row and one program, known to its computer by the row's id.
 */

/** Live apps an agent may have at once. */
export const MAX_APPS_PER_AGENT = 10;
/** An app nobody opened for this long ends. */
export const APP_KEEP_MS = 7 * 24 * 3600_000;
/** How long the sweep goes on telling a computer that is on to end a program. After that only its hellos do. */
const STOP_AGAIN_MS = 3 * 24 * 3600_000;
/**
 * An app opened or shown this lately isn't ended for apps being off here: while a new release takes over, the server
 * before it, with the old `SHOW_APPS`, still sweeps. Its link is dead at once wherever they are off.
 */
const SWITCH_SETTLES_MS = 10 * 60_000;

export type ShownApp = typeof shownApps.$inferSelect;
export type ShownAppEnd = NonNullable<ShownApp["endReason"]>;

/**
 * Where apps answer (`host`, with its port if it has one) and which workspaces' agents may show them; null: none. Set
 * at boot from `SHOW_APPS`.
 */
export interface AppsOn {
  host: string;
  /** Workspace ids, or `all`. */
  orgs: readonly string[];
}
let on: AppsOn | null = null;
export function setShownApps(next: AppsOn | null) {
  on = next;
}

/** Whether any workspace's agents may show apps on this server now. */
export const appsAreOn = () => on !== null;

/** Whether this workspace's agents may show apps. Off, none is offered, listed or reached, and those shown end. */
export const showsApps = (orgId: string) => on !== null && (on.orgs.includes("all") || on.orgs.includes(orgId));

/** The link an agent gives: the page with the bar, which holds the app (ADR 0344). */
export const appLink = (app: Pick<ShownApp, "name">) => `https://open.${on?.host}/${app.name}`;
/** The origin the app itself answers at, inside that page. */
export const appOrigin = (app: Pick<ShownApp, "name">) => `https://${app.name}.${on?.host}`;

const NAME_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";
/** 26 random letters and digits: bytes past the last whole 36 are drawn again, so each is as likely. */
export function newAppName() {
  let name = "";
  while (name.length < 26)
    for (const byte of crypto.getRandomValues(new Uint8Array(32)))
      if (byte < 252 && name.length < 26) name += NAME_CHARS[byte % 36];
  return name;
}

const lookAt = (db: Executor, where: SQL | undefined) =>
  db
    .select({
      app: shownApps,
      archivedAt: agents.archivedAt,
      heldAt: agents.operatorHoldAt,
      machineId: agents.machineId,
      open: openOrg,
      channelId: channels.id,
      channelArchivedAt: channels.archivedAt,
    })
    .from(shownApps)
    .innerJoin(agents, and(eq(agents.orgId, shownApps.orgId), eq(agents.id, shownApps.agentId)))
    .innerJoin(organizations, eq(organizations.id, shownApps.orgId))
    .leftJoin(channels, and(eq(channels.orgId, shownApps.orgId), eq(channels.id, shownApps.channelId)))
    .where(where)
    .orderBy(shownApps.createdAt);

/** Why an app isn't live now, or null while it is. Read fresh, so each of these reaches it at once. */
function endOf(r: Awaited<ReturnType<typeof lookAt>>[number]): ShownAppEnd | null {
  const { app } = r;
  if (app.endedAt) return app.endReason ?? "ended_by_agent";
  if (r.archivedAt) return "agent_archived";
  if (r.machineId !== app.machineId) return "moved";
  if (!r.channelId || r.channelArchivedAt) return "conversation_gone";
  if (r.heldAt || !r.open) return "held";
  if (!showsApps(app.orgId)) return "switched_off";
  return app.lastOpenedAt.getTime() <= Date.now() - APP_KEEP_MS ? "unopened" : null;
}

/** The live apps `where` finds, oldest first. */
export const liveApps = async (db: Executor, where: SQL | undefined): Promise<ShownApp[]> =>
  (await lookAt(db, and(where, isNull(shownApps.endedAt)))).flatMap((r) => (endOf(r) ? [] : [r.app]));

export const liveApp = async (db: Database, id: string) => (await liveApps(db, eq(shownApps.id, id)))[0] ?? null;

/** Why an app isn't live, or null while it is. */
export async function whyNotLive(db: Database, id: string): Promise<ShownAppEnd | null> {
  const [row] = await lookAt(db, eq(shownApps.id, id));
  // Its workspace, agent or computer was deleted, and its row with them.
  return row ? endOf(row) : "agent_archived";
}

/** The live app of an address, for the page and the app's own name. */
export const liveAppNamed = async (db: Database, name: string) =>
  (await liveApps(db, eq(shownApps.name, name)))[0] ?? null;

/** The app an address names, for a report: alone, or in the address of its page or its own, whichever domain it is on. */
export function shownAppIn(address: string) {
  // As a browser reads it: the host in any case, and nothing before an `@` is part of it. `blob:` is what the address of
  // a tab an app opened for itself begins with.
  const read = address
    .trim()
    .replace(/^blob:/i, "")
    .replace(/^https:\/\/(?:[^/?#]*@)?([^/?#]*)/i, (_, host: string) => `https://${host.toLowerCase()}`);
  return /^(?:https:\/\/(?:open\.[^/]+\/)?)?([a-z0-9]{26})(?![a-z0-9])/.exec(read)?.[1] ?? null;
}

/** That app, ended or not: whoever saw it may report it later. One the operator ended is as one that never was. */
export async function reportedApp(db: Database, name: string) {
  const [app] = await db.select().from(shownApps).where(eq(shownApps.name, name));
  return app && !app.endedNote ? app : null;
}

const ofAgent = (orgId: string, agentId: string) => and(eq(shownApps.orgId, orgId), eq(shownApps.agentId, agentId));

/** One at a time for each agent: showing a new app and the operator ending one never cross. */
export const lockAgentApps = (tx: Executor, agentId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`shown-apps:${agentId}`}))`);

/** Why the operator ended an app of this agent, the last one's; null when they ended none. While one is, it shows no other. */
export async function operatorEndOf(db: Executor, orgId: string, agentId: string): Promise<string | null> {
  const [row] = await db
    .select({ reason: shownApps.endedNote })
    .from(shownApps)
    .where(and(ofAgent(orgId, agentId), isNotNull(shownApps.endedNote)))
    .orderBy(desc(shownApps.endedAt))
    .limit(1);
  return row?.reason ?? null;
}

export const appsOfAgent = (db: Executor, orgId: string, agentId: string) => liveApps(db, ofAgent(orgId, agentId));

/**
 * Whether an app of this agent may start again with nobody asked: one that hasn't ended, or whose end is the operator's,
 * which they may undo.
 */
export async function mayStartAgain(db: Executor, orgId: string, agentId: string): Promise<boolean> {
  if (!showsApps(orgId)) return false;
  const rows = await db
    .select({ id: shownApps.id })
    .from(shownApps)
    .where(
      and(
        ofAgent(orgId, agentId),
        or(isNull(shownApps.endedAt), eq(shownApps.endReason, "operator")),
        gt(shownApps.lastOpenedAt, new Date(Date.now() - APP_KEEP_MS)),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** The agent's app on this port that hasn't ended, live or not: it holds the port's one place. */
export const appOnPort = async (db: Database, orgId: string, agentId: string, port: number) => {
  const [row] = await lookAt(db, and(ofAgent(orgId, agentId), eq(shownApps.port, port), isNull(shownApps.endedAt)));
  return row ? { app: row.app, notLive: endOf(row) } : null;
};

/** Apps of the agent that ended lately, newest first. */
export const endedApps = (db: Database, orgId: string, agentId: string, limit = 10) =>
  db
    .select()
    .from(shownApps)
    .where(and(ofAgent(orgId, agentId), gt(shownApps.endedAt, new Date(Date.now() - ENDED_TOLD_MS))))
    .orderBy(desc(shownApps.endedAt))
    .limit(limit);

/** An app in the list of what its agent keeps running, beside the holds: until when, if nobody opens it again. */
export const appHoldView = (app: ShownApp): HoldView => ({
  id: app.id,
  agentId: app.agentId,
  machineId: app.machineId,
  what: app.title,
  why: "",
  kind: "program",
  since: app.createdAt.toISOString(),
  until: new Date(app.lastOpenedAt.getTime() + APP_KEEP_MS).toISOString(),
});

export const appAudit = (app: ShownApp) => ({
  target: { type: "machine", id: app.machineId },
  channelId: app.channelId,
  details: { appId: app.id, agentId: app.agentId, port: app.port, title: app.title },
});

/** `hub.call`, or a socket's own while its hello is served. Never wakes a computer (`MachineHub.call`). */
type StopCall = (
  machineId: string,
  request: Extract<MachineRequest, { op: "app.stop" }>,
) => Promise<MachineReplies["app.stop"]>;

/** A computer has this long to say an app ended: one that ignores the signal is killed after `APP_SHARE.stopMs`. */
const STOP_MS = APP_SHARE.stopMs + 15_000;
export const stopCall =
  (hub: Pick<MachineCaller, "call">): StopCall =>
  (machineId, request) =>
    hub.call(machineId, request, { timeoutMs: STOP_MS });

export interface EndDeps {
  db: Database;
  pubsub?: PubSub;
  /** Without it the computer hears at its next hello, or from the sweep. */
  call?: StopCall;
}

/** Tells the app's computer to end its program; one that is away, or can't yet, is told again later. */
export async function stopProgram(deps: EndDeps, app: ShownApp): Promise<boolean> {
  const reply = await deps
    .call?.(app.machineId, { op: "app.stop", agent: await agentOf(deps.db, app), app: app.id })
    .catch(() => null);
  return reply?.stopped === true;
}

/**
 * Ends an app: its link at once, then its program where its computer answers (`programEnded` of what it returns). Null
 * when it had ended already.
 */
export async function endApp(
  deps: EndDeps,
  app: ShownApp,
  reason: ShownAppEnd,
  by: { userId?: string; runId?: string | null } = {},
): Promise<ShownApp | null> {
  const [ended] = await deps.db
    .update(shownApps)
    .set({
      endedAt: new Date(),
      endReason: reason,
      endedByUserId: by.userId ?? null,
      // `stopLateStart` may have confirmed one that was only not live for a while.
      programEnded: false,
      updatedAt: new Date(),
    })
    .where(and(eq(shownApps.id, app.id), isNull(shownApps.endedAt)))
    .returning();
  if (!ended) return null;
  const agentDid = reason === "ended_by_agent" || reason === "replaced" || reason === "failed";
  await recordAudit(deps.db, {
    ...appAudit(app),
    orgId: app.orgId,
    actor: by.userId
      ? { type: "person", id: by.userId }
      : agentDid
        ? { type: "agent", id: app.agentId }
        : { type: "system", id: null },
    action: reason === "stopped_by_person" || reason === "ended_by_agent" ? "app.stopped" : "app.ended",
    details: { ...appAudit(app).details, reason },
    runId: by.runId ?? null,
  }).catch(() => undefined);
  await holdsChanged(deps.pubsub, app);
  return { ...ended, programEnded: await confirmStopped(deps, ended) };
}

async function confirmStopped(deps: EndDeps, app: ShownApp) {
  const stopped = await stopProgram(deps, app);
  if (stopped) await deps.db.update(shownApps).set({ programEnded: true }).where(eq(shownApps.id, app.id));
  return stopped;
}

/**
 * The app an address stands for to the operator. Where that one ended by itself, the same program shown again since: in
 * another conversation it has another address, and ending the old one would leave it open. Only by the same command in
 * the same folder on the same port, or an old address would end whatever honest program took its port. One that went on
 * otherwise is counted in `othersOpen`.
 */
async function appForOperator(db: Executor, name: string) {
  const [app] = await db.select().from(shownApps).where(eq(shownApps.name, name));
  if (!app?.endedAt || app.endedNote) return app;
  const [since] = await db
    .select()
    .from(shownApps)
    .where(
      and(
        ofAgent(app.orgId, app.agentId),
        eq(shownApps.port, app.port),
        eq(shownApps.start, app.start),
        sql`${shownApps.cwd} is not distinct from ${app.cwd}`,
        gt(shownApps.createdAt, app.createdAt),
        or(isNull(shownApps.endedAt), isNotNull(shownApps.endedNote)),
      ),
    )
    .orderBy(desc(shownApps.createdAt))
    .limit(1);
  return since ?? app;
}

/** What the operator reads of an app: whose it is, in ids. Never its title, its command or anything it shows. */
const operatorView = async (db: Executor, app: ShownApp) => ({
  orgId: app.orgId,
  appId: app.id,
  agentId: app.agentId,
  createdAt: app.createdAt,
  endedAt: app.endedNote ? app.endedAt : null,
  reason: app.endedNote,
  othersOpen: (await appsOfAgent(db, app.orgId, app.agentId)).filter(({ id }) => id !== app.id).length,
});

/** For the operator API alone: whose app this address is. Null when there is none. */
export async function findShownApp(db: Executor, name: string) {
  const app = await appForOperator(db, name);
  return app ? operatorView(db, app) : null;
}

/**
 * Ends one app, or undoes that (the operator API). Ended, its link opens nothing and its agent shows no app until it is
 * undone. One that had ended by itself keeps its own reason beside the operator's, so undoing never opens it again.
 * What changes goes into the workspace's audit log with the reason, setting it again doesn't. Null when there is no
 * such app.
 */
export async function setShownAppEnded(
  deps: EndDeps,
  name: string,
  change: { ended: true; reason: string } | { ended: false; reason: string | null },
) {
  const done = await deps.db.transaction(async (tx) => {
    const found = await appForOperator(tx, name);
    if (!found) return null;
    await lockAgentApps(tx, found.agentId);
    // Read again under the lock, by what was asked: its agent may have shown it anew meanwhile.
    const id = (await appForOperator(tx, name))?.id ?? found.id;
    const [before] = await tx.select().from(shownApps).where(eq(shownApps.id, id)).for("update");
    if (!before) return null;
    const now = new Date();
    const moved = change.ended !== (before.endedNote !== null);
    if (!moved && (!change.ended || before.endedNote === change.reason)) return { app: before, moved };
    const [after] = await tx
      .update(shownApps)
      .set({
        endedNote: change.ended ? change.reason : null,
        updatedAt: now,
        ...(!moved
          ? {}
          : change.ended
            ? { endedAt: now, endReason: before.endedAt ? before.endReason : "operator", programEnded: false }
            : before.endReason === "operator"
              ? { endedAt: null, endReason: null }
              : {}),
      })
      .where(eq(shownApps.id, id))
      .returning();
    if (!after) return null;
    await recordAudit(tx, {
      ...appAudit(after),
      orgId: after.orgId,
      actor: { type: "system", id: null },
      action: change.ended ? "app.ended_by_operator" : "app.restored",
      details: { ...appAudit(after).details, reason: change.reason },
    });
    return { app: after, moved };
  });
  if (!done) return null;
  if (done.moved) {
    await holdsChanged(deps.pubsub, done.app);
    // Not waited for: a computer may take longer to answer than the caller waits, and the sweep asks it again.
    if (change.ended) void confirmStopped(deps, done.app).catch(() => undefined);
  }
  return operatorView(deps.db, done.app);
}

/**
 * Stops the program of an app that ended while its computer was asked to start it: the start may have come after the
 * stop that was confirmed, so that one no longer counts.
 */
export async function stopLateStart(deps: EndDeps, app: ShownApp): Promise<void> {
  await deps.db.update(shownApps).set({ programEnded: false }).where(eq(shownApps.id, app.id));
  await confirmStopped(deps, app);
}

/**
 * The programs of ended apps that their computers haven't confirmed gone: of the computer that said hello, or, from the
 * sweep, of each one that is on, while they ended lately. The newest of each agent alone: a computer may never confirm
 * one, and its agent leaves another with each app it shows.
 */
export async function stopEndedPrograms(deps: EndDeps, machineId?: string): Promise<void> {
  const nth = sql<number>`row_number() over (partition by ${shownApps.machineId}, ${shownApps.agentId} order by ${shownApps.endedAt} desc)`;
  const waiting = deps.db
    .select({ id: shownApps.id, nth: nth.as("nth") })
    .from(shownApps)
    .innerJoin(machines, eq(machines.id, shownApps.machineId))
    .where(
      and(
        not(shownApps.programEnded),
        sql`${shownApps.endedAt} is not null`,
        machineId
          ? eq(shownApps.machineId, machineId)
          : and(machines.online, gt(shownApps.endedAt, new Date(Date.now() - STOP_AGAIN_MS))),
        // An older runner never answers, and has run none.
        gte(machines.protocol, APPS_PROTOCOL),
        isNull(machines.deletedAt),
      ),
    )
    .as("waiting");
  const rows = await deps.db
    .select({ app: shownApps })
    .from(shownApps)
    .innerJoin(waiting, eq(waiting.id, shownApps.id))
    .where(lte(waiting.nth, MAX_APPS_PER_AGENT));
  await Promise.all(rows.map(({ app }) => confirmStopped(deps, app)));
}

/**
 * Ends the apps that aren't live any more, every workspace's or one's, and tells their computers. It never wakes one:
 * one that is away hears at its next hello.
 */
export async function sweepShownApps(deps: EndDeps, orgId?: string): Promise<number> {
  // ponytail: reads every app that hasn't ended; the rule in SQL (`endOf`) once they are many thousands.
  const rows = await lookAt(deps.db, and(isNull(shownApps.endedAt), orgId ? eq(shownApps.orgId, orgId) : undefined));
  const ended = await Promise.all(
    rows.map((row) => {
      const reason = endOf(row);
      const settling = reason === "switched_off" && Date.now() - row.app.lastOpenedAt.getTime() < SWITCH_SETTLES_MS;
      return reason !== null && !settling && endApp(deps, row.app, reason);
    }),
  );
  if (!orgId) await stopEndedPrograms(deps);
  return ended.filter(Boolean).length;
}
