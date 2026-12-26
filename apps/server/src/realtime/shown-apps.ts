import { type Adapters, createMemoryRateLimiter, withTimeout } from "@agenteschat/adapters";
import type { Config } from "@agenteschat/config";
import type { Database } from "@agenteschat/db";
import {
  APP_COOKIE,
  type AppRoad,
  type AppSeen,
  appOrigin,
  appsAreOn,
  framesFit,
  requestLocale,
  type ShownApp,
  type ShownApps,
} from "@agenteschat/engine";
import { appNameHeaders, cookiesIn, cookiesToApp, forgetApp, headersFromApp } from "../http/app-headers";
import {
  APP_NAME,
  appPage,
  appPageOrigin,
  ENTER_PATH,
  enteredPage,
  openingPage,
  SEEN_PATH,
  unsentPage,
} from "../http/app-page";
import { type AppPass, COOKIE_MS, openedBy, readPass, secretHash, signPass, TICKET_MS } from "../http/app-pass";
import { contentOrigin, nameUnderContentHost } from "../http/content-host";
import { isPageRequest } from "../http/error-page";
import type { Logger } from "../logger";
import { reportsTo, tooMany } from "../routes/drive-links";

/**
 * The names under the content origin's where agents' apps answer (ADR 0344): `open.<it>`, the page that holds one, and
 * each app's own. Nothing of the app's routes or sockets is reached there. Served where the computers' sockets are.
 */

/**
 * Requests answered at once, and WebSockets open: of a person in one app (`visit`), of a person in all, of an app, of a
 * workspace. None may use up the next one's: an app that never answers would stop the others. Past the first, a request
 * waits its turn.
 */
const AT_ONCE = { visit: 50, person: 80, app: 150, workspace: 200, process: 500 };
const SOCKETS = { visit: 20, person: 40, app: 80, workspace: 100, process: 1000 };
const TURN_MS = 30_000;
/** Those that wait: past any of these a request is refused at once, or one person's script fills the line. */
const IN_LINE = { person: 100, workspace: 200, process: 500 };
/** A form sent while the app can't answer waits this long for it, under what a proxy lets an answer stay quiet. */
const FORM_MS = 90_000;
/** The server's usual idle timeout, in seconds: back once an app's answer, which may stay quiet, ended. */
export const IDLE_SECONDS = 120;
/** What one person may ask of one app in a minute. */
const REQUESTS = { limit: 3000, windowMs: 60_000 };
/** Our page asks how an app stands every 2 seconds at most, in one tab at a time: each answer reads and counts a lot. */
const SEEN = { limit: 120, windowMs: 60_000 };
/**
 * Each WebSocket may bring 20,000 frames before it is cut (`framesFit`): opened again and again, they bring as many. Only
 * those the app opened count here: a page tries once a second while its server restarts.
 */
const SOCKET_OPENS = { limit: 30, windowMs: 60_000 };
/** Every try counts here: one in vain takes a connection to the computer, and may bring as many frames with its answer. */
const SOCKET_TRIES = { limit: 120, windowMs: 60_000 };
/** How often whoever is in is looked at again: with the 10 seconds a round may take, what is open is cut within 30. */
const LOOK_MS = 20_000;
const CHECK_MS = 5_000;
const CHECKS_AT_ONCE = 8;
/** An app this far behind on what its visitor sends on a WebSocket is let go, as Bun lets go of a visitor. */
const BEHIND_BYTES = 16 * 1024 * 1024;
/** What may wait in memory, both ways, for whoever reads their WebSockets slowly: past it the one that adds is cut. */
const WAITING = { person: 32 * 1024 * 1024, app: 64 * 1024 * 1024, process: 256 * 1024 * 1024 };
/** One that holds less than this is never cut for what the others hold. */
const LITTLE_BYTES = 64 * 1024;
/** Our own two calls hold a ticket and a secret. */
const CALL_BYTES = 4096;

/** Whose a request or a WebSocket is. */
type Whose = { person: string; app: string; workspace: string };
type Limits = Partial<Record<"visit" | keyof Whose | "process", number>>;

/** Counts by whose it is, under each of `limits`. */
function createCounts(limits: Limits) {
  const counts = new Map<string, number>();
  const keysOf = (whose: Whose) => {
    const of: Record<string, string> = { ...whose, visit: `${whose.app}:${whose.person}` };
    return Object.entries(limits).map(([scope, limit]) => [`${scope}:${of[scope] ?? ""}`, limit] as const);
  };
  return {
    fits: (whose: Whose) => keysOf(whose).every(([key, limit]) => (counts.get(key) ?? 0) < limit),
    add(whose: Whose, n: number) {
      for (const [key] of keysOf(whose)) {
        const count = (counts.get(key) ?? 0) + n;
        if (count > 0) counts.set(key, count);
        else counts.delete(key);
      }
    },
  };
}

/** Counts what is open; one too many waits, `waitMs` at most, while those that wait are within `inLine`. */
export function createTurns(limits: Limits, waitMs: number, inLine: Limits = {}) {
  const open = createCounts(limits);
  const line = createCounts(inLine);
  const waiting = new Set<{ whose: Whose; go: () => void }>();
  /** A turn, as the function that gives it back; null when none came in time, the line is full or `signal` ended it. */
  return async (whose: Whose, signal?: AbortSignal): Promise<(() => void) | null> => {
    const take = () => {
      open.add(whose, 1);
      let given = false;
      return () => {
        if (given) return;
        given = true;
        open.add(whose, -1);
        for (const next of waiting) if (open.fits(next.whose)) next.go();
      };
    };
    if (open.fits(whose)) return take();
    if (waitMs === 0 || signal?.aborted || !line.fits(whose)) return null;
    return new Promise((resolve) => {
      line.add(whose, 1);
      const done = (turn: (() => void) | null) => {
        waiting.delete(waiter);
        line.add(whose, -1);
        clearTimeout(timer);
        signal?.removeEventListener("abort", left);
        resolve(turn);
      };
      const waiter = { whose, go: () => done(take()) };
      const left = () => done(null);
      const timer = setTimeout(left, waitMs);
      signal?.addEventListener("abort", left);
      waiting.add(waiter);
    });
  };
}

/**
 * What waits for slow readers. `watch` gives one WebSocket's look, to call after each thing sent on it: whether it must
 * be cut. Nothing tells when one drains, so all are measured again before any is found too much.
 */
export function createWaiting(limits: Limits, little = LITTLE_BYTES) {
  const waiting = createCounts(limits);
  const all = new Set<() => number>();
  return (whose: Whose, bytes: () => number) => {
    let held = 0;
    const measure = () => {
      const now = all.has(measure) ? bytes() : 0;
      waiting.add(whose, now - held);
      held = now;
      return now;
    };
    all.add(measure);
    return {
      tooMuch() {
        if (measure() <= little || waiting.fits(whose)) return false;
        for (const again of all) again();
        return !waiting.fits(whose);
      },
      over() {
        all.delete(measure);
        measure();
      },
    };
  };
}

/** A visitor's WebSocket on an app: joined to the app's own, which was open first. */
export interface AppSocketData {
  kind: "app";
  open(ws: Bun.ServerWebSocket<AppSocketData>): void;
  message(raw: string | Buffer): void;
  /** A ping or a pong, which Bun answers by itself. */
  beat(): void;
  close(code: number, reason: string): void;
}

/** One browser's cookie for one app: whom it let in, and what is open for it. */
interface Visit {
  token: string;
  pass: AppPass;
  app: Awaited<ReturnType<typeof openedBy>>;
  lookedAt: number;
  looking: Promise<Visit["app"]> | null;
  /** Its answers, uploads and WebSockets: what cuts each. */
  open: Set<() => void>;
}

export function createAppNames(deps: {
  db: Database;
  config: Config;
  adapters: Pick<Adapters, "rateLimiter" | "email">;
  road: Pick<AppRoad, "fetch" | "socket" | "reaches">;
  apps: Pick<ShownApps, "inFront">;
  log: Pick<Logger, "warn">;
  /** Why this process is overloaded now (`watchLoad`), or null: apps' requests and WebSockets are turned away meanwhile. */
  overloaded?: () => string | null;
  /** Tests. */
  lookMs?: number;
  formMs?: number;
}) {
  const { db, config, road, log } = deps;
  const secret = config.AGENTES_SECRET;
  const lookMs = deps.lookMs ?? LOOK_MS;
  const visits = new Map<string, Visit>();
  const requestTurn = createTurns(AT_ONCE, TURN_MS, IN_LINE);
  const socketTurn = createTurns(SOCKETS, 0);
  const watchWaiting = createWaiting(WAITING);
  // Counted here alone: one app's names are all served by one process, and a count in the database would be a write for
  // each picture of a page.
  const inMemory = createMemoryRateLimiter();
  let timer: ReturnType<typeof setInterval> | null = null;

  const plain = (status: number, text = "Not found", headers: Record<string, string> = {}) =>
    new Response(text, { status, headers: { "cache-control": "no-store", ...headers } });
  const ours = (answer: Response) => {
    appNameHeaders(answer.headers, appPageOrigin());
    return answer;
  };
  const localeOf = (req: Request) => requestLocale(req.headers.get("accept-language")) ?? "en";
  const framed = (req: Request) => /^i?frame$/.test(req.headers.get("sec-fetch-dest") ?? "");
  const whoseIs = (visit: Visit, app: ShownApp): Whose => ({
    person: visit.pass.userId,
    app: app.id,
    workspace: app.orgId,
  });
  /**
   * What a request gets in place of the app's answer. In the frame it is a page: one that asks again by itself, or
   * after a form, whose body is gone, one that says why (`words`) and leads back to it.
   */
  function unanswered(
    req: Request,
    words: "shownApp.unavailable" | "common.ourSide" | "common.tooMany",
    [status, text, retryAfter]: [status: number, text: string, retryAfter: string] = [503, "Not available now", "2"],
  ) {
    if (!framed(req)) return ours(plain(status, text, { "retry-after": retryAfter }));
    return ours(req.method === "GET" ? openingPage(localeOf(req), status) : unsentPage(localeOf(req), status, words));
  }

  /** Reads again whether a visit's person may still open its app. Throws when that can't be told now. */
  function look(visit: Visit) {
    visit.looking ??= withTimeout(openedBy(db, visit.pass), CHECK_MS)
      .then((app) => {
        visit.lookedAt = Date.now();
        visit.app = app;
        return app;
      })
      .finally(() => {
        visit.looking = null;
      });
    return visit.looking;
  }

  /**
   * Cuts what is open for whoever may no longer open the app, or can't be checked, and forgets who has nothing open. A
   * few at a time, to leave the database to everyone else, and all within twice `CHECK_MS`.
   */
  async function lookAgain() {
    const by = Date.now() + CHECK_MS;
    const left = [...visits];
    const some = async () => {
      for (let next = left.pop(); next; next = left.pop()) {
        const [token, visit] = next;
        const app = visit.open.size > 0 && Date.now() < by ? await look(visit).catch(() => null) : null;
        if (typeof app === "object" && app) continue;
        visits.delete(token);
        for (const cut of [...visit.open]) cut();
      }
    };
    await Promise.all(Array.from({ length: CHECKS_AT_ONCE }, some));
    if (visits.size > 0 || !timer) return;
    clearInterval(timer);
    timer = null;
  }

  /** The pass in a request's cookie, or null with none: a browser keeps one, so two mean someone else wrote one. */
  function passIn(headers: Headers, name: string) {
    const cookies = cookiesIn(headers.get("cookie")).filter(([key]) => key === APP_COOKIE);
    const token = cookies.length === 1 ? (cookies[0]?.[1] ?? "") : "";
    const pass = token ? readPass(secret, token, "cookie") : null;
    return pass?.name === name ? { token, pass } : null;
  }
  /** Who that lets in. */
  function visitOf(headers: Headers, name: string): Visit | null {
    const has = passIn(headers, name);
    return has && kept({ ...has, app: "ended", lookedAt: 0, looking: null, open: new Set() });
  }
  /** The visit of this cookie that is looked at again, which is this one when none was. */
  function kept(visit: Visit): Visit {
    const known = visits.get(visit.token);
    if (known) return known;
    visits.set(visit.token, visit);
    timer ??= setInterval(() => void lookAgain().catch(() => {}), lookMs);
    timer.unref?.();
    return visit;
  }
  /**
   * What cuts one answer or WebSocket, on the list of its visit; the function that takes it off. Null: the visit ended
   * since it was read.
   */
  function hold(visit: Visit, cut: () => void): (() => void) | null {
    // It may have been forgotten while this request was checked: off the list, what opens now would never be cut.
    const on = kept(visit);
    if (typeof visit.app === "string" || typeof on.app === "string") return null;
    on.open.add(cut);
    return () => void on.open.delete(cut);
  }
  const appOf = (visit: Visit) => (Date.now() - visit.lookedAt < lookMs ? visit.app : look(visit));

  /** `POST /.agentes/enter`, from our page into its frame: a ticket and the secret it fits become the app's cookie. */
  async function enter(req: Request, name: string) {
    const form = new URLSearchParams(await req.text());
    const ticket = readPass(secret, form.get("ticket") ?? "", "ticket");
    const fits = ticket?.name === name && ticket.hash === secretHash(form.get("secret") ?? "");
    const spent = { limit: 1, windowMs: 2 * TICKET_MS };
    if (!fits || !(await deps.adapters.rateLimiter.consume(`app-ticket:${ticket.id}`, spent)).allowed)
      return ours(plain(403, "Refused"));
    const cookie = signPass(secret, { ...ticket, kind: "cookie", until: Date.now() + COOKIE_MS });
    const answer = ours(enteredPage(localeOf(req)));
    // Someone else of this browser was in before: the app would show this person the other's sign-in in it.
    const before = passIn(req.headers, name);
    if (before && before.pass.userId !== ticket.userId) forgetApp(answer.headers, req.headers.get("cookie"));
    answer.headers.append(
      "set-cookie",
      `${APP_COOKIE}=${cookie}; Path=/; Secure; HttpOnly; SameSite=None; Max-Age=${COOKIE_MS / 1000}`,
    );
    return answer;
  }

  /** How an app stands for a person (`inFront`): calls that come together share one answer. */
  const asking = new Map<string, Promise<AppSeen>>();
  function standing(appId: string, userId: string) {
    const key = `${appId}:${userId}`;
    const now = asking.get(key) ?? deps.apps.inFront(appId, userId).finally(() => asking.delete(key));
    asking.set(key, now);
    return now;
  }

  /**
   * `POST /.agentes/seen`, from our page: how the app stands for whoever has it in front of them. `refused`: the door just
   * said no, so nobody has, and it only asks whether the app ended for whoever this browser let in.
   */
  async function seen(req: Request, visit: Visit | null, refused: boolean) {
    const answer = (state: AppSeen | "out" | "later", title?: string, status = 200) => {
      const said = Response.json(
        { state, title },
        {
          status,
          headers: {
            "cache-control": "no-store",
            "access-control-allow-origin": appPageOrigin(),
            "access-control-allow-credentials": "true",
            vary: "origin",
          },
        },
      );
      if (state === "ended") forgetApp(said.headers, req.headers.get("cookie"));
      return said;
    };
    if (!visit || visit.pass.hash !== secretHash(await req.text())) return answer("out");
    const { appId, userId } = visit.pass;
    // Apart from the app's own requests: one that asks for a lot would shut out the call that keeps it open.
    if (!(await inMemory.consume(`seen:${appId}:${userId}`, SEEN)).allowed) return answer("later", undefined, 429);
    try {
      const app = await (refused ? look(visit) : appOf(visit));
      if (app === "signed_out") return answer("out");
      if (app === "ended") return answer("ended");
      if (refused) return answer("later");
      return answer(await standing(app.id, userId), app.title);
    } catch (error) {
      // Told readably: from no answer at all our page takes it that the frame got none either, and loads it again.
      log.warn("how an agent's app stands couldn't be told", { appId, error: String(error) });
      return answer("later", undefined, 503);
    }
  }

  /** One request to the app. What is open of it counts as the visit's until its last byte. */
  async function pass(req: Request, server: Bun.Server<AppSocketData>, visit: Visit, app: ShownApp, path: string) {
    // An app may stay quiet for as long as it likes, as a feed does. The connection outlives this answer.
    server.timeout(req, 0);
    const ending = new AbortController();
    const signal = AbortSignal.any([req.signal, ending.signal]);
    let body: ReadableStreamDefaultController<Uint8Array> | null = null;
    let turn: (() => void) | null = null;
    const over = () => {
      letGo?.();
      turn?.();
      server.timeout(req, IDLE_SECONDS);
    };
    const cut = () => {
      ending.abort();
      over();
      // A visitor who reads slowly has no read under way for the abort to end.
      body?.error();
    };
    const letGo = hold(visit, cut);
    if (letGo) turn = await requestTurn(whoseIs(visit, app), signal);
    if (!turn || signal.aborted) {
      over();
      return unanswered(req, "shownApp.unavailable");
    }
    const headers = new Headers(req.headers);
    headers.set("cookie", cookiesToApp(headers.get("cookie")));
    try {
      // A form's body can be passed on once, so it waits here, unread, for the computer our page asked for.
      const by = Date.now() + (deps.formMs ?? FORM_MS);
      while (framed(req) && req.method !== "GET" && !(await road.reaches(app))) {
        if (Date.now() > by) throw new Error("The app didn't answer");
        await Bun.sleep(1000);
        signal.throwIfAborted();
      }
      const answer = await road.fetch(app, path, { method: req.method, headers, body: req.body, signal });
      const asked = { cookie: req.headers.get("cookie"), framed: framed(req) };
      const init = { status: answer.status, headers: headersFromApp(answer.headers, asked, appPageOrigin()) };
      const reader = answer.body?.getReader();
      if (!reader) {
        over();
        return new Response(null, init);
      }
      // Read only as the visitor reads: the computer is told to stop meanwhile.
      const stream = new ReadableStream<Uint8Array>(
        {
          start(controller) {
            body = controller;
          },
          async pull(controller) {
            try {
              const { done, value } = await reader.read();
              if (!done) return controller.enqueue(value);
              over();
              controller.close();
            } catch {
              over();
              if (!ending.signal.aborted) controller.error();
            }
          },
          cancel(reason) {
            over();
            return reader.cancel(reason);
          },
        },
        { highWaterMark: 0 },
      );
      return new Response(stream, init);
    } catch {
      ending.abort();
      over();
      return unanswered(req, "shownApp.unavailable");
    }
  }

  /** A WebSocket to the app, open before the visitor's is, so both speak the protocol the app chose. */
  async function join(
    req: Request,
    server: Bun.Server<AppSocketData>,
    visit: Visit,
    app: ShownApp,
    path: string,
  ): Promise<Response | undefined> {
    const whose = whoseIs(visit, app);
    const opens = `socket:${whose.app}:${whose.person}`;
    if (!(await inMemory.consume(`try-${opens}`, SOCKET_TRIES)).allowed) return plain(429, "Too many");
    if (!(await inMemory.consume(opens, SOCKET_OPENS)).allowed) return plain(429, "Too many");
    const turn = await socketTurn(whose);
    if (!turn) {
      await inMemory.release(opens);
      return plain(503, "Too many open connections");
    }
    const headers = new Headers(req.headers);
    headers.set("cookie", cookiesToApp(headers.get("cookie")));
    const protocols = (headers.get("sec-websocket-protocol") ?? "").split(",").flatMap((p) => p.trim() || []);
    let theirs: WebSocket | null = null;
    let visitor: Bun.ServerWebSocket<AppSocketData> | null = null;
    let ended = false;
    let opened = false;
    const fits = framesFit();
    const waiting = watchWaiting(whose, () => (visitor?.getBufferedAmount() ?? 0) + (theirs?.bufferedAmount ?? 0));
    const over = () => {
      ended = true;
      letGo?.();
      turn();
      waiting.over();
    };
    const cut = () => {
      over();
      theirs?.terminate();
      visitor?.terminate();
    };
    const letGo = hold(visit, cut);
    try {
      if (!letGo) throw new Error("no longer let in");
      const socket = await road.socket(app, path, headers, protocols);
      theirs = socket;
      socket.binaryType = "nodebuffer";
      socket.onmessage = ({ data }: MessageEvent<string | Buffer>) => {
        // The visitor's socket opens in the turn the app's does, before its first message. 0: dropped, past what may
        // wait for a visitor who reads slowly, or an empty message sent. One lost would leave the app's page wrong.
        if (!visitor || (visitor.send(data) === 0 && data.length > 0) || waiting.tooMuch()) cut();
      };
      await new Promise<void>((resolve, reject) => {
        socket.onopen = () => resolve();
        socket.onclose = () => reject(new Error("closed"));
        socket.onerror = () => reject(new Error("failed"));
        req.signal.addEventListener("abort", () => reject(new Error("left")), { once: true });
      });
      opened = true;
      if (ended) throw new Error("cut");
      socket.onerror = null;
      socket.onclose = ({ code, reason }) => {
        over();
        // Codes that only say how a connection ended are never sent.
        if (code === 1000 || (code >= 3000 && code <= 4999)) visitor?.close(code, reason);
        else if (code === 1005) visitor?.close();
        else visitor?.terminate();
      };
      const data: AppSocketData = {
        kind: "app",
        open(ws) {
          visitor = ws;
          if (socket.readyState !== WebSocket.OPEN) cut();
        },
        message(raw) {
          if (!fits()) return cut();
          if (socket.readyState !== WebSocket.OPEN) return;
          if (socket.bufferedAmount + raw.length > BEHIND_BYTES) return cut();
          socket.send(raw);
          if (waiting.tooMuch()) cut();
        },
        beat() {
          if (!fits()) cut();
        },
        // Over once the app's side is: one that never says goodbye still holds what it held.
        close(code, reason) {
          if (code === 1000 || (code >= 3000 && code <= 4999)) socket.close(code, reason);
          else socket.close();
        },
      };
      const chosen = socket.protocol ? { "sec-websocket-protocol": socket.protocol } : undefined;
      if (server.upgrade(req, { data, ...(chosen ? { headers: chosen } : {}) })) return undefined;
      cut();
      return plain(400, "WebSocket upgrade failed");
    } catch {
      cut();
      if (!opened) await inMemory.release(opens);
      return plain(503, "Not available now");
    }
  }

  /**
   * One app's name, or one no app has: whoever isn't let in can't tell. In this order: an app opened as a page of its own
   * goes to the page that holds it, and only the app's own page is answered, which is the lock between apps: another app
   * of the same person could otherwise call this one with their cookie. Then no service worker, and only who may open it
   * now. Up to there nothing is read or counted for whoever has no pass of ours, so no page can use up anyone's visits.
   */
  async function atApp(req: Request, server: Bun.Server<AppSocketData>, name: string): Promise<Response | undefined> {
    const { pathname, search } = new URL(req.url);
    const { headers, method } = req;
    const page = appPageOrigin();
    const socket = headers.get("upgrade")?.toLowerCase() === "websocket";
    const self = appOrigin({ name });
    if (pathname.startsWith("/.agentes/")) {
      if (pathname !== ENTER_PATH && pathname !== SEEN_PATH) return plain(404);
      if (method !== "POST" || headers.get("origin") !== page) return plain(403, "Refused");
      if (!(Number(headers.get("content-length") ?? Number.NaN) <= CALL_BYTES)) return plain(413, "Too large");
      return pathname === ENTER_PATH ? enter(req, name) : seen(req, visitOf(headers, name), search === "?refused");
    }
    const site = headers.get("sec-fetch-site");
    // Safari says nothing of where a `download` link's request comes from, and a browser's `Referer` can't be another
    // site's choice.
    const download = !socket && !site && method === "GET" && headers.get("referer")?.startsWith(`${self}/`);
    if (!socket && !download && (headers.get("sec-fetch-dest") === "document" || isPageRequest(headers, method)))
      return plain(303, "", { location: `${page}/${name}` });
    if (socket ? headers.get("origin") !== self : site !== "same-origin" && !download)
      return ours(plain(403, "Refused"));
    if (headers.get("service-worker") === "script" || headers.get("sec-fetch-dest") === "serviceworker")
      return ours(plain(404));
    // As chat's own: a full socket count turns new sockets away only.
    const why = deps.overloaded?.();
    if (why && (socket || why !== "sockets")) return unanswered(req, "shownApp.unavailable");
    const visit = visitOf(headers, name);
    const app = visit ? await appOf(visit) : "signed_out";
    if (!visit || app === "signed_out") return ours(plain(401, "Open this app from its link"));
    if (app === "ended") return ours(plain(404));
    if (!(await inMemory.consume(`request:${app.id}:${visit.pass.userId}`, REQUESTS)).allowed)
      return unanswered(req, "common.tooMany", [429, "Too many", "60"]);
    const path = pathname + search;
    return socket ? join(req, server, visit, app, path) : pass(req, server, visit, app, path);
  }

  async function atPage(req: Request) {
    const name = new URL(req.url).pathname.slice(1);
    // Counted only as a person's own opening: another site's images and fetches, or its rules for what the browser reads
    // ahead, would use up the visits of everyone behind that address.
    if (!isPageRequest(req.headers, req.method) || req.headers.has("sec-purpose") || !APP_NAME.test(name))
      return plain(404);
    const many = await tooMany(deps, req.headers, "app-visit");
    if (many) return many;
    return appPage({
      name,
      locale: localeOf(req),
      publicUrl: config.PUBLIC_URL.replace(/\/+$/, ""),
      report: reportsTo(deps) ? `${contentOrigin(config)}/report` : null,
    });
  }

  return {
    /** Whether a request came to one of these names, which nothing else may answer then. */
    owns: (req: Request) => {
      const name = appsAreOn() ? nameUnderContentHost(config, req) : null;
      return name === "open" || (name !== null && APP_NAME.test(name));
    },
    async fetch(req: Request, server: Bun.Server<AppSocketData>): Promise<Response | undefined> {
      const name = nameUnderContentHost(config, req) ?? "";
      try {
        return name === "open" ? await atPage(req) : await atApp(req, server, name);
      } catch (error) {
        // Never the path or the query, which may hold what a person typed.
        const appId = visitOf(req.headers, name)?.pass.appId;
        log.warn("a request for an agent's app failed", { appId, error: String(error) });
        return unanswered(req, "common.ourSide");
      }
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
      for (const visit of visits.values()) for (const cut of [...visit.open]) cut();
      visits.clear();
    },
  };
}

export type AppNames = ReturnType<typeof createAppNames>;
