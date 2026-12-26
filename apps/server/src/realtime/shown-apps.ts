import { type Adapters, createMemoryRateLimiter, withTimeout } from "@agenteschat/adapters";
import type { Config } from "@agenteschat/config";
import type { Database } from "@agenteschat/db";
import {
  APP_COOKIE,
  type AppRoad,
  appOrigin,
  appsAreOn,
  liveAppNamed,
  requestLocale,
  type ShownApp,
  type ShownApps,
} from "@agenteschat/engine";
import { appNameHeaders, cookiesIn, cookiesToApp, headersFromApp } from "../http/app-headers";
import { APP_NAME, appPage, appPageOrigin, ENTER_PATH, enteredPage, openingPage, SEEN_PATH } from "../http/app-page";
import { type AppPass, COOKIE_MS, openedBy, readPass, secretHash, signPass, TICKET_MS } from "../http/app-pass";
import { contentOrigin, nameUnderContentHost } from "../http/content-host";
import { isPageRequest } from "../http/error-page";
import type { Logger } from "../logger";
import { reportsTo, tooMany } from "../routes/drive-links";

/**
 * The names under the content origin's where agents' apps answer (ADR 0344): `open.<it>`, the page that holds one, and
 * each app's own. Nothing of the app's routes or sockets is reached there. Served where the computers' sockets are.
 */

/** Requests of one app's visitors answered at once, and its WebSockets. Past the first, a request waits its turn. */
const AT_ONCE = { person: 50, workspace: 200, process: 500 };
const SOCKETS = { person: 20, workspace: 100, process: 1000 };
const TURN_MS = 30_000;
/** What one person may ask of one app in a minute. */
const REQUESTS = { limit: 3000, windowMs: 60_000 };
/** Each WebSocket may bring 20,000 frames before the road cuts it: more openings would pass what 20 open ones may bring. */
const SOCKET_OPENS = { limit: 120, windowMs: 60_000 };
/** How often whoever is in is looked at again: with the 10 seconds a round may take, what is open is cut within 30. */
const LOOK_MS = 20_000;
const CHECK_MS = 5_000;
const CHECKS_AT_ONCE = 8;
/** An app this far behind on what its visitor sends on a WebSocket is let go, as Bun lets go of a visitor. */
const BEHIND_BYTES = 16 * 1024 * 1024;
/** Our own two calls hold a ticket and a secret. */
const CALL_BYTES = 4096;

type Limits = typeof AT_ONCE;

/** Counts what is open for a person in an app, a workspace and this process; one too many waits, `waitMs` at most. */
export function createTurns(limits: Limits, waitMs: number) {
  const counts = new Map<string, number>();
  const waiting = new Set<{ keys: [string, number][]; go: () => void }>();
  const fits = (keys: [string, number][]) => keys.every(([key, limit]) => (counts.get(key) ?? 0) < limit);
  const add = (keys: [string, number][], n: number) => {
    for (const [key] of keys) {
      const count = (counts.get(key) ?? 0) + n;
      if (count > 0) counts.set(key, count);
      else counts.delete(key);
    }
  };
  /** A turn, as the function that gives it back; null when none came in time, or `signal` ended the wait. */
  return async (person: string, workspace: string, signal?: AbortSignal): Promise<(() => void) | null> => {
    const keys: [string, number][] = [
      [`person:${person}`, limits.person],
      [`workspace:${workspace}`, limits.workspace],
      ["process", limits.process],
    ];
    const take = () => {
      add(keys, 1);
      let given = false;
      return () => {
        if (given) return;
        given = true;
        add(keys, -1);
        for (const next of waiting) if (fits(next.keys)) next.go();
      };
    };
    if (fits(keys)) return take();
    if (waitMs === 0 || signal?.aborted) return null;
    return new Promise((resolve) => {
      const done = (turn: (() => void) | null) => {
        waiting.delete(waiter);
        clearTimeout(timer);
        signal?.removeEventListener("abort", left);
        resolve(turn);
      };
      const waiter = { keys, go: () => done(take()) };
      const left = () => done(null);
      const timer = setTimeout(left, waitMs);
      signal?.addEventListener("abort", left);
      waiting.add(waiter);
    });
  };
}

/** A visitor's WebSocket on an app: joined to the app's own, which was open first. */
export interface AppSocketData {
  kind: "app";
  open(ws: Bun.ServerWebSocket<AppSocketData>): void;
  message(raw: string | Buffer): void;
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
  road: Pick<AppRoad, "fetch" | "socket">;
  apps: Pick<ShownApps, "inFront">;
  log: Pick<Logger, "warn">;
  /** Tests. */
  lookMs?: number;
  turnMs?: number;
}) {
  const { db, config, road, log } = deps;
  const secret = config.AGENTES_SECRET;
  const lookMs = deps.lookMs ?? LOOK_MS;
  const visits = new Map<string, Visit>();
  const requestTurn = createTurns(AT_ONCE, deps.turnMs ?? TURN_MS);
  const socketTurn = createTurns(SOCKETS, 0);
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

  /** Who a request's cookie lets in, or null with none: a browser keeps one, so two mean someone else wrote one. */
  function visitOf(headers: Headers, name: string): Visit | null {
    const cookies = cookiesIn(headers.get("cookie")).filter(([key]) => key === APP_COOKIE);
    const token = cookies.length === 1 ? (cookies[0]?.[1] ?? "") : "";
    const pass = token ? readPass(secret, token, "cookie") : null;
    if (pass?.name !== name) return null;
    return kept({ token, pass, app: "ended", lookedAt: 0, looking: null, open: new Set() });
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
    const answer = ours(enteredPage());
    answer.headers.append(
      "set-cookie",
      `${APP_COOKIE}=${cookie}; Path=/; Secure; HttpOnly; SameSite=None; Max-Age=${COOKIE_MS / 1000}`,
    );
    return answer;
  }

  /** `POST /.agentes/seen`, from our page: how the app stands for whoever has it in front of them. */
  async function seen(req: Request, visit: Visit | null) {
    const answer = (state: string, title?: string) =>
      Response.json(
        { state, title },
        {
          headers: {
            "cache-control": "no-store",
            "access-control-allow-origin": appPageOrigin(),
            "access-control-allow-credentials": "true",
            vary: "origin",
          },
        },
      );
    if (!visit || visit.pass.hash !== secretHash(await req.text())) return answer("out");
    const app = await appOf(visit);
    if (app === "signed_out") return answer("out");
    if (app === "ended") return answer("ended");
    return answer(await deps.apps.inFront(app.id, visit.pass.userId), app.title);
  }

  /** One request to the app. What is open of it counts as the visit's until its last byte. */
  async function pass(req: Request, visit: Visit, app: ShownApp, path: string) {
    const framed = /^i?frame$/.test(req.headers.get("sec-fetch-dest") ?? "");
    const unreachable = () =>
      ours(
        framed && req.method === "GET"
          ? openingPage(requestLocale(req.headers.get("accept-language")) ?? "en")
          : plain(503, "Not available now", { "retry-after": "2" }),
      );
    const ending = new AbortController();
    const signal = AbortSignal.any([req.signal, ending.signal]);
    let body: ReadableStreamDefaultController<Uint8Array> | null = null;
    let turn: (() => void) | null = null;
    const over = () => {
      letGo?.();
      turn?.();
    };
    const cut = () => {
      ending.abort();
      over();
      // A visitor who reads slowly has no read under way for the abort to end.
      body?.error();
    };
    const letGo = hold(visit, cut);
    if (letGo) turn = await requestTurn(`${app.id}:${visit.pass.userId}`, app.orgId, signal);
    if (!turn || signal.aborted) {
      over();
      return unreachable();
    }
    const headers = new Headers(req.headers);
    headers.set("cookie", cookiesToApp(headers.get("cookie")));
    try {
      const answer = await road.fetch(app, path, { method: req.method, headers, body: req.body, signal });
      const asked = { cookie: req.headers.get("cookie"), framed };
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
      return unreachable();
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
    const person = `${app.id}:${visit.pass.userId}`;
    if (!(await inMemory.consume(`socket:${person}`, SOCKET_OPENS)).allowed) return plain(429, "Too many");
    const turn = await socketTurn(person, app.orgId);
    if (!turn) return plain(503, "Too many open connections");
    const headers = new Headers(req.headers);
    headers.set("cookie", cookiesToApp(headers.get("cookie")));
    const protocols = (headers.get("sec-websocket-protocol") ?? "").split(",").flatMap((p) => p.trim() || []);
    let theirs: WebSocket | null = null;
    let visitor: Bun.ServerWebSocket<AppSocketData> | null = null;
    let ended = false;
    const over = () => {
      ended = true;
      letGo?.();
      turn();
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
        // wait for a visitor who reads slowly. One lost message would leave the app's page wrong.
        if (!visitor || visitor.send(data) === 0) cut();
      };
      await new Promise<void>((resolve, reject) => {
        socket.onopen = () => resolve();
        socket.onclose = () => reject(new Error("closed"));
        socket.onerror = () => reject(new Error("failed"));
        req.signal.addEventListener("abort", () => reject(new Error("left")), { once: true });
      });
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
          if (socket.readyState !== WebSocket.OPEN) return;
          if (socket.bufferedAmount + raw.length > BEHIND_BYTES) return cut();
          socket.send(raw);
        },
        close(code, reason) {
          over();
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
      return plain(503, "Not available now");
    }
  }

  /**
   * One app's name. In this order: a name that is no app's is a plain 404, an app opened as a page of its own goes to
   * the page that holds it, and only the app's own page is answered, which is the lock between apps: another app of the
   * same person could otherwise call this one with their cookie. Then no service worker, and only who may open it now.
   */
  async function atApp(req: Request, server: Bun.Server<AppSocketData>, name: string): Promise<Response | undefined> {
    const { pathname, search } = new URL(req.url);
    const { headers, method } = req;
    const page = appPageOrigin();
    const visit = visitOf(headers, name);
    if (!visit) {
      const many = await tooMany(deps, headers, "app-visit");
      if (many) return many;
      if (!(await liveAppNamed(db, name))) return plain(404);
    }
    const socket = headers.get("upgrade")?.toLowerCase() === "websocket";
    const self = appOrigin({ name });
    if (pathname.startsWith("/.agentes/")) {
      if (pathname !== ENTER_PATH && pathname !== SEEN_PATH) return plain(404);
      if (method !== "POST" || headers.get("origin") !== page) return plain(403, "Refused");
      if (!(Number(headers.get("content-length") ?? Number.NaN) <= CALL_BYTES)) return plain(413, "Too large");
      if (pathname === ENTER_PATH) return enter(req, name);
      if (visit && !(await allowed(visit))) return plain(429, "Too many");
      return seen(req, visit);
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
    const app = visit ? await appOf(visit) : "signed_out";
    if (!visit || app === "signed_out") return ours(plain(401, "Open this app from its link"));
    if (app === "ended") return ours(plain(404));
    if (!(await allowed(visit))) return ours(plain(429, "Too many", { "retry-after": "60" }));
    // An app may stay quiet for as long as it likes, as a feed does.
    server.timeout(req, 0);
    return socket ? join(req, server, visit, app, pathname + search) : pass(req, visit, app, pathname + search);
  }
  const allowed = async ({ pass: { appId, userId } }: Visit) =>
    (await inMemory.consume(`request:${appId}:${userId}`, REQUESTS)).allowed;

  async function atPage(req: Request) {
    const name = new URL(req.url).pathname.slice(1);
    if (req.method !== "GET" || !APP_NAME.test(name)) return plain(404);
    const many = await tooMany(deps, req.headers, "app-visit");
    if (many) return many;
    return appPage({
      name,
      locale: requestLocale(req.headers.get("accept-language")) ?? "en",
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
        return plain(503, "Not available now", { "retry-after": "2" });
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
