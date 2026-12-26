import { APPS_PROTOCOL, type MachineReplies, type PubSub, type RateLimiter } from "@agenteschat/adapters";
import { type Database, type Executor, eq, schema } from "@agenteschat/db";
import type { AppRoad } from "./app-road";
import { recordAudit } from "./audit";
import { agentOf, holdsChanged } from "./machine-holds";
import { comingBack, computerBackSoon, type MachineCaller, MachineRequestError } from "./machine-hub";
import { MachineOfflineError } from "./machines";
import { getSandboxSettings } from "./sandbox";
import { SANDBOX_SCOPE } from "./sandbox-scope";
import {
  appAudit,
  appOnPort,
  appsOfAgent,
  type EndDeps,
  endApp,
  liveApp,
  lockAgentApps,
  MAX_APPS_PER_AGENT,
  newAppName,
  operatorEndOf,
  type ShownApp,
  type ShownAppEnd,
  stopCall,
  stopLateStart,
  stopProgram,
  whyNotLive,
} from "./shown-apps";
import { pauseRefusal } from "./standing";
import { asksNobodyNow } from "./tools/gateway";
import { grantedScopeKeys, isAllowed, toolAccess } from "./tools/scopes";
import type { ToolDefinition } from "./tools/types";

const { shownApps } = schema;

/** A person may keep a computer in use with one app's tab in front for this many minutes a day. */
export const APP_USE_MINUTES = 480;
/** Starts of one app that may fail in an hour before it isn't tried again for whoever opens it. */
export const APP_FAILED_STARTS = 3;
/** Asked again this often while it starts: the runner counts its five minutes only while someone asks (ADR 0342). */
const ASK_AGAIN_MS = 30_000;
/** How long `show_app` waits for the app to listen before it answers. */
const SHOW_WAIT_MS = 60_000;
/** One start, the check of what holds the port included. */
const START_MS = 45_000;

/** What `show_app` is to the approvals: a command the agent runs, exactly as `start_task`'s. */
export const showAppTool = (requireApproval: boolean) => ({
  name: "show_app",
  scope: SANDBOX_SCOPE,
  sensitive: requireApproval,
  rememberCommand: (input: Record<string, unknown>) =>
    typeof input.start === "string" ? input.start.trim() || null : null,
});

/**
 * An app as whoever has it in front of them finds it. `opening`: its computer or its program is on the way.
 * `failed`: it didn't start, or may not start with nobody asked. `unavailable`: its computer is off, paused, held or too
 * old. `closed`: this person's day is used up and the computer rests. `ended`: the app isn't live.
 */
export type AppSeen = "ready" | "opening" | "failed" | "unavailable" | "closed" | "ended";

export type AppStart = MachineReplies["app.start"];

export interface ShowAsk {
  orgId: string;
  agentId: string;
  machineId: string;
  channelId: string;
  runId: string | null;
  title: string;
  port: number;
  start: string;
  cwd: string | null;
}

export type Shown =
  | { full: true }
  /** The operator ended an app of this agent, for this reason. */
  | { refused: string }
  | {
      app: ShownApp;
      start: AppStart;
      /** Shown before in this conversation: the same address. */
      again: boolean;
      /** The app on that port whose link was in another conversation, ended now. */
      replaced: ShownApp | null;
      /** Why it ended while it started (a person's Stop, say), when that is why it isn't shown. */
      ended: ShownAppEnd | null;
    };

/** Showing and starting agents' apps (ADR 0343). */
export function createShownApps(deps: {
  db: Database;
  hub: Pick<MachineCaller, "call" | "status" | "wake">;
  road: Pick<AppRoad, "reaches">;
  rateLimiter: RateLimiter;
  pubsub?: PubSub;
  log?: { warn(message: string, data?: Record<string, unknown>): void };
  /** Tests. */
  askAgainMs?: number;
  now?: () => number;
}) {
  const { db, hub, road, rateLimiter } = deps;
  /** One look at an app at a time, whoever waits for it: two people opening it together start it once. */
  const looking = new Map<string, Promise<AppStart>>();
  const again = new Map<string, ReturnType<typeof setTimeout>>();

  const endDeps = (): EndDeps => ({ db, call: stopCall(hub), ...(deps.pubsub ? { pubsub: deps.pubsub } : {}) });

  /** Counted since it was last shown: shown again, it may well be repaired. */
  const failedKey = (app: ShownApp) => `app-failed:${app.id}:${app.updatedAt.getTime()}`;
  const FAILED = { limit: APP_FAILED_STARTS, windowMs: 3600_000 };

  /**
   * The program started unless it runs, and where it stands. Its row is read right before and right after: an app that
   * ended starts nothing, one shown again starts what was shown last, and one that ended meanwhile has its program
   * stopped, whether the start answered or not.
   */
  async function start(id: string): Promise<AppStart> {
    clearTimeout(again.get(id));
    again.delete(id);
    const app = await liveApp(db, id);
    if (!app) return { state: "failed" };
    const request = {
      op: "app.start" as const,
      agent: await agentOf(db, app),
      app: id,
      port: app.port,
      start: app.start,
      ...(app.cwd ? { cwd: app.cwd } : {}),
    };
    let live = false;
    let reply: AppStart;
    try {
      reply = await hub.call(app.machineId, request, { timeoutMs: START_MS });
    } finally {
      live = (await liveApp(db, id)) !== null;
      if (!live) await stopLateStart(endDeps(), app);
    }
    if (!live) return { state: "failed" };
    if (reply.state === "starting") {
      const timer = setTimeout(() => {
        void followed(id).catch((error) =>
          deps.log?.warn("app start not followed", { appId: id, error: String(error) }),
        );
      }, deps.askAgainMs ?? ASK_AGAIN_MS);
      timer.unref?.();
      again.set(id, timer);
    }
    return reply;
  }

  /** Asks again for a start under way, which starts it afresh if its program is gone: so only where nobody is asked. */
  async function followed(id: string) {
    const app = await liveApp(db, id);
    if (app && (await startsUnasked(app))) await lookedAt(app);
  }

  /** `start` for whoever has the app open: shared, its failures counted, and none tried past `APP_FAILED_STARTS`. */
  function lookedAt(app: ShownApp): Promise<AppStart> {
    const now = looking.get(app.id);
    if (now) return now;
    const look = (async (): Promise<AppStart> => {
      const { allowed } = await rateLimiter.consume(failedKey(app), FAILED);
      if (!allowed) return { state: (await road.reaches(app)) ? "ready" : "failed" };
      let failed = false;
      try {
        const reply = await start(app.id).catch((error: unknown) => {
          // The computer won't run that command: asking again gets the same answer.
          if (error instanceof MachineRequestError && REFUSED.has(error.code)) return { state: "failed" as const };
          throw error;
        });
        failed = reply.state === "failed";
        return reply;
      } finally {
        if (!failed) await rateLimiter.release(failedKey(app));
      }
    })().finally(() => looking.delete(app.id));
    looking.set(app.id, look);
    return look;
  }

  /** Whether `show_app` would be allowed now and would ask nobody: the only way a program starts unwatched. */
  async function startsUnasked(app: ShownApp): Promise<boolean> {
    const [keys, settings, paused] = await Promise.all([
      grantedScopeKeys(db, app.orgId, app.agentId),
      getSandboxSettings(db, app.orgId),
      pauseRefusal(db, app.orgId),
    ]);
    const tool = showAppTool(settings.requireApproval) as ToolDefinition;
    if (paused || !settings.enabled || !isAllowed(toolAccess(keys, tool))) return false;
    const input = { title: app.title, port: app.port, start: app.start };
    return asksNobodyNow(db, { orgId: app.orgId, agentId: app.agentId }, tool, input);
  }

  /**
   * One minute of this person with the app in front of them, counted once however often it is asked: whether today's
   * are left.
   */
  async function countUse(app: ShownApp, userId: string): Promise<boolean> {
    const who = `${app.id}:${userId}`;
    // By the clock's minute, not by a window of one: asked every minute, two asks a moment closer would share it.
    const at = Math.floor((deps.now?.() ?? Date.now()) / 60_000);
    const minute = await rateLimiter.consume(`app-minute:${who}:${at}`, { limit: 1, windowMs: 60_000 });
    const day = await rateLimiter.consume(`app-day:${who}`, {
      limit: APP_USE_MINUTES + (minute.allowed ? 0 : 1),
      windowMs: 24 * 3600_000,
    });
    if (!minute.allowed) await rateLimiter.release(`app-day:${who}`);
    else await db.update(shownApps).set({ lastOpenedAt: new Date() }).where(eq(shownApps.id, app.id));
    return day.allowed;
  }

  return {
    /**
     * `show_app`: the app's row, its program started afresh, and where it stands once it listens or `SHOW_WAIT_MS`
     * passed. An app shown for the first time that doesn't start ends at once: nobody has its link. Throws the
     * computer's refusal.
     */
    async show(ask: ShowAsk, signal?: AbortSignal): Promise<Shown> {
      const { orgId, agentId, port, runId } = ask;
      // The agent works on it now: asleep, it is woken here, since none of the requests below would.
      await computerBackSoon(hub, ask.machineId, { signal, canceled: () => signal?.aborted === true });
      const before = await appOnPort(db, orgId, agentId, port);
      const same =
        before && !before.notLive && before.app.channelId === ask.channelId && before.app.machineId === ask.machineId;
      const replaced = before && !same ? before.app : null;
      const now = new Date();
      const { title, start: command, cwd } = ask;
      const fields = { title, start: command, cwd, runId, lastOpenedAt: now, updatedAt: now };
      // The operator may have ended one while the computer woke: nothing is written then, nor the port's app replaced.
      const unlessRefused = <T>(write: (tx: Executor) => Promise<T>) =>
        db.transaction(async (tx) => {
          await lockAgentApps(tx, agentId);
          const refused = await operatorEndOf(tx, orgId, agentId);
          return refused === null ? write(tx) : { refused };
        });
      const updated = await unlessRefused(async (tx) =>
        same ? tx.update(shownApps).set(fields).where(eq(shownApps.id, before.app.id)).returning() : [],
      );
      if ("refused" in updated) return updated;
      if (replaced) await endApp(endDeps(), replaced, before?.notLive ?? "replaced", { runId });
      const rows = same
        ? updated
        : await unlessRefused(async (tx) => {
            // Under the lock: calls made at once would each count the same apps.
            if ((await appsOfAgent(tx, orgId, agentId)).length >= MAX_APPS_PER_AGENT) return null;
            return tx
              .insert(shownApps)
              .values({
                ...fields,
                orgId,
                agentId,
                machineId: ask.machineId,
                channelId: ask.channelId,
                port,
                name: newAppName(),
              })
              .onConflictDoNothing()
              .returning();
          });
      if (!rows) return { full: true };
      if ("refused" in rows) return rows;
      const [app] = rows;
      if (!app) throw new Error(`Port ${port} is being shown by another call of yours now`);
      try {
        // Its command may be another now, or its files: what runs is what was just shown.
        if (same && !(await stopProgram(endDeps(), app)))
          throw new Error("The app's program that ran before didn't end");
        const until = Date.now() + SHOW_WAIT_MS;
        let reply = await start(app.id);
        while (reply.state === "starting" && Date.now() < until && !signal?.aborted) {
          await Bun.sleep(1_000);
          reply = await start(app.id);
        }
        const shown = reply.state === "ready" || reply.state === "starting";
        const ended = shown ? null : await whyNotLive(db, app.id);
        if (shown) {
          await recordAudit(db, {
            ...appAudit(app),
            orgId,
            actor: { type: "agent", id: agentId },
            action: "app.shown",
            runId,
          }).catch(() => undefined);
          await holdsChanged(deps.pubsub, app);
        } else if (!same && !ended) await endApp(endDeps(), app, "failed", { runId });
        return { app, start: reply, again: Boolean(same), replaced, ended };
      } catch (error) {
        // A start that a Stop cut short is refused by the computer in words of its own.
        const ended = await whyNotLive(db, app.id);
        if (ended) return { app, start: { state: "failed" }, again: Boolean(same), replaced, ended };
        if (!same) await endApp(endDeps(), app, "failed", { runId });
        throw error;
      }
    },

    /**
     * `show_app` `stop`: ends the agent's app on this port, `programEnded` once its computer said so. Null when it
     * shows none there.
     */
    async end(orgId: string, agentId: string, port: number, runId: string | null): Promise<ShownApp | null> {
      const found = await appOnPort(db, orgId, agentId, port);
      return found && endApp(endDeps(), found.app, "ended_by_agent", { runId });
    },

    /**
     * Someone has the app in front of them: a visible tab, with the focus, of a person the caller found may open it now.
     * Asked again every few seconds while it opens and every minute after. Counts the minute, asks for the computer
     * while the person's day lasts, and starts the program where nobody has to be asked. Nothing else wakes the
     * computer or starts the program.
     */
    async inFront(appId: string, userId: string): Promise<AppSeen> {
      const app = await liveApp(db, appId);
      if (!app) return "ended";
      const left = await countUse(app, userId);
      const status = await hub.status(app.machineId);
      if (!status || status.paused || status.protocol < APPS_PROTOCOL || !status.execAllowed) return "unavailable";
      if (left) await hub.wake?.(app.machineId, "view");
      if (!status.online) return !left ? "closed" : status.standby || comingBack(status) ? "opening" : "unavailable";
      try {
        if (!(await startsUnasked(app))) return (await road.reaches(app)) ? "ready" : "failed";
        const { state } = await lookedAt(app);
        return state === "ready" ? "ready" : state === "starting" ? "opening" : "failed";
      } catch (error) {
        // It may have gone to sleep, or its link dropped, since its status was read: asked again in a moment.
        const passing = error instanceof MachineOfflineError || error instanceof MachineRequestError;
        return passing && !(error instanceof MachineRequestError && error.code === "unsupported")
          ? "opening"
          : "unavailable";
      }
    },

    stop() {
      for (const timer of again.values()) clearTimeout(timer);
      again.clear();
    },
  };
}

export type ShownApps = ReturnType<typeof createShownApps>;

/** The computer's refusals of a command, the same each time. */
const REFUSED = new Set(["not_allowed", "approval_needed", "bad_request", "exec_disabled"]);
