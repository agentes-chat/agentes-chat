import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import { and, eq, schema } from "@agenteschat/db";
import { APP_COOKIE, caches, endApp, type ShownApp, setShownApps } from "@agenteschat/engine";
import { STRINGS, serverText } from "@agenteschat/i18n";
import type { AppLocale } from "@agenteschat/i18n/locale";
import { cookiesFromApp, cookiesToApp, headersFromApp } from "../src/http/app-headers";
import { openedBy, readPass, secretHash, signPass } from "../src/http/app-pass";
import { createLogger } from "../src/logger";
import { createOperatorApp } from "../src/operator/app";
import { createTurns, createWaiting, IDLE_SECONDS } from "../src/realtime/shown-apps";
import type { SocketData } from "../src/realtime/ws";
import { appWorld, CONTENT_HOST } from "./app-world";
import { type Browser, createTestServer, joinByInvitation, listen, signUp, type TestServer } from "./harness";

const PAGE = `https://open.${CONTENT_HOST}`;
const hostOf = (app: Pick<ShownApp, "name">) => `${app.name}.${CONTENT_HOST}`;
/** What a browser says of a request the app's own page makes. */
const OWN = { "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" };
const FRAMED = { "sec-fetch-site": "same-origin", "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe" };
const UPGRADE = {
  connection: "Upgrade",
  upgrade: "websocket",
  "sec-websocket-version": "13",
  "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
};
const TAB = { "sec-fetch-site": "none", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };

describe("an app's cookies", () => {
  test("hidden ones get a name no neighbour can plant, readable ones keep theirs, and no line goes past the app's own name", () => {
    const out = (...lines: string[]) => cookiesFromApp(lines, null);
    expect(out("sid=a=b; Path=/x; Domain=files.example.net; HttpOnly; SameSite=Lax; Max-Age=60")).toEqual([
      "__Host-app-sid=a=b; Path=/; Secure; HttpOnly; SameSite=None; Max-Age=60",
    ]);
    expect(
      out("theme=dark; Domain=.example.net; path=/other; samesite=Lax; Partitioned; Expires=Wed, 01 Jan 2031"),
    ).toEqual(["theme=dark; path=/other; Secure; samesite=Lax; Expires=Wed, 01 Jan 2031"]);
    expect(out("plain=1")).toEqual(["plain=1; Secure"]);
    // Ours, in any spelling, and what no browser would name.
    expect(out(`${APP_COOKIE}=x; HttpOnly`, "__host-Agentes-app=x", "=x", "novalue")).toEqual([]);
  });

  test("set one way, a cookie ends the other the visitor holds: a server signs out however it writes it", () => {
    expect(cookiesFromApp(["sid=; Path=/; Max-Age=0"], "__Host-app-sid=ana; other=1")).toEqual([
      "sid=; Path=/; Secure; Max-Age=0",
      "__Host-app-sid=; Path=/; Secure; Max-Age=0",
    ]);
    expect(cookiesFromApp(["tok=1; Path=/a; HttpOnly"], "tok=page")).toEqual([
      "__Host-app-tok=1; Path=/; Secure; HttpOnly; SameSite=None",
      "tok=; Path=/a; Secure; Max-Age=0",
    ]);
  });

  test("the app reads its own names, a hidden one before a planted one, and never ours", () => {
    expect(cookiesToApp(`sid=evil; ${APP_COOKIE}=ours; theme=dark; __Host-app-sid=ana`)).toBe("sid=ana; theme=dark");
    expect(cookiesToApp(null)).toBe("");
  });
});

describe("an app's answer", () => {
  const from = (headers: Record<string, string>, framed = false) =>
    Object.fromEntries(headersFromApp(new Headers(headers), { cookie: null, framed }, PAGE));
  const ALWAYS = {
    "cross-origin-resource-policy": "same-origin",
    "origin-agent-cluster": "?1",
    "referrer-policy": "same-origin",
    "x-robots-tag": "noindex, nofollow, noarchive",
    "cdn-cache-control": "no-store",
  };

  test("the exact headers a visitor receives", () => {
    const taken = [
      "x-frame-options",
      "clear-site-data",
      "access-control-allow-origin",
      "access-control-allow-credentials",
      "strict-transport-security",
      "service-worker-allowed",
      "alt-svc",
      "nel",
      "report-to",
      "x-accel-redirect",
      "x-accel-buffering",
      "x-sendfile",
      "surrogate-control",
      "cloudflare-cdn-cache-control",
      "cache-tag",
      "cf-cache-status",
      "keep-alive",
      "proxy-authenticate",
      "transfer-encoding",
      "upgrade",
    ];
    expect(
      from({
        ...Object.fromEntries(taken.map((name) => [name, "x"])),
        "content-type": "text/html; charset=utf-8",
        "content-encoding": "gzip",
        "content-length": "12",
        "cache-control": "public, max-age=60",
        "content-security-policy": "default-src 'self'; Frame-Ancestors *; img-src *, frame-ancestors 'none'",
        "referrer-policy": "unsafe-url",
        etag: '"1"',
      }),
    ).toEqual({
      ...ALWAYS,
      "content-type": "text/html; charset=utf-8",
      "content-encoding": "gzip",
      "content-length": "12",
      "cache-control": "no-store",
      "content-security-policy": `default-src 'self'; img-src *, frame-ancestors 'self' ${PAGE}`,
      etag: '"1"',
    });
  });

  test("a browser keeps nothing it would open without asking here again, whatever its type or the app says", () => {
    const kept = (value?: string, type = "text/css") =>
      from({ "content-type": type, ...(value ? { "cache-control": value } : {}) })["cache-control"];
    expect(kept()).toBe("private, no-cache");
    for (const type of ["text/css", "application/xml", "image/svg+xml", "unknown/unknown", ""])
      for (const said of ["max-age=60", "public, max-age=31536000, s-maxage=9, immutable, stale-while-revalidate=9"])
        expect([type, kept(said, type)]).toEqual([type, "private, no-cache"]);
    expect(kept("private, No-Store, max-age=60")).toBe("no-store");
    // Whatever its type says, or doesn't: it was asked for as a page.
    expect(from({ "cache-control": "max-age=60" }, true)["cache-control"]).toBe("no-store");
  });
});

test("turns: no more at once than each limit, and the rest wait, but not for ever", async () => {
  const take = createTurns({ visit: 1, workspace: 2, process: 3 }, 60);
  const turns = (person: string, workspace: string, signal?: AbortSignal) =>
    take({ person, app: "board", workspace }, signal);
  const ana = await turns("ana", "acme");
  let second: unknown = "waiting";
  const waiting = turns("ana", "acme").then((turn) => (second = turn));
  await Bun.sleep(10);
  expect(second).toBe("waiting");
  // Someone else's turn isn't held by hers.
  const bia = await turns("bia", "acme");
  expect(bia).toBeFunction();
  ana?.();
  ana?.();
  await waiting;
  expect(second).toBeFunction();
  // The workspace is full, then the process, and nobody waits past the time or once they left.
  expect(await turns("caio", "acme")).toBeNull();
  expect(await turns("davi", "umbra")).toBeFunction();
  expect(await turns("eva", "other")).toBeNull();
  const left = new AbortController();
  const gone = turns("eva", "other", left.signal);
  left.abort();
  expect(await gone).toBeNull();
});

test("turns: the line has an end, for a person, a workspace and all", async () => {
  const take = createTurns({ process: 1 }, 60, { person: 1, workspace: 2, process: 3 });
  const waits = async (person: string, workspace: string) => {
    const first = await Promise.race([take({ person, app: "board", workspace }), Bun.sleep(5).then(() => "waiting")]);
    return first === "waiting";
  };
  const only = await take({ person: "ana", app: "board", workspace: "acme" });
  expect([await waits("ana", "acme"), await waits("ana", "acme")]).toEqual([true, false]);
  expect([await waits("bia", "acme"), await waits("caio", "acme")]).toEqual([true, false]);
  expect([await waits("davi", "umbra"), await waits("eva", "other")]).toEqual([true, false]);
  // Out of the line, whoever left it leaves a place.
  await Bun.sleep(80);
  expect(await waits("ana", "acme")).toBe(true);
  only?.();
});

test("turns: a person has some in each app and more in all, and an app only part of its workspace's", async () => {
  const take = createTurns({ visit: 2, person: 3, app: 4, workspace: 5 }, 0);
  const got = async (person: string, app: string) => (await take({ person, app, workspace: "acme" })) !== null;
  expect([await got("ana", "a"), await got("ana", "a"), await got("ana", "a")]).toEqual([true, true, false]);
  expect([await got("ana", "b"), await got("ana", "b")]).toEqual([true, false]);
  expect([await got("bia", "a"), await got("bia", "a"), await got("caio", "a")]).toEqual([true, true, false]);
  expect([await got("caio", "b"), await got("davi", "b")]).toEqual([false, false]);
});

test("what waits for slow readers is counted for a person, an app and all, and one that holds little is never cut", () => {
  const watch = createWaiting({ person: 100, app: 150, process: 200 }, 10);
  const socket = (person: string, app: string) => {
    const s = { bytes: 0 };
    return Object.assign(s, { look: watch({ person, app, workspace: "acme" }, () => s.bytes) });
  };
  const [one, two, other] = [socket("ana", "a"), socket("ana", "b"), socket("bia", "a")];
  one.bytes = 60;
  expect(one.look.tooMuch()).toBe(false);
  two.bytes = 60;
  expect(two.look.tooMuch()).toBe(true);
  // Read since, which nothing tells.
  one.bytes = 0;
  expect(two.look.tooMuch()).toBe(false);
  one.bytes = 90;
  two.look.over();
  // Cut, it may still be asked once more, and holds nothing.
  expect([one.look.tooMuch(), two.look.tooMuch()]).toEqual([false, false]);
  const small = socket("ana", "c");
  one.bytes = 120;
  small.bytes = 10;
  expect([one.look.tooMuch(), small.look.tooMuch()]).toEqual([true, false]);
  one.bytes = 90;
  other.bytes = 70;
  expect(other.look.tooMuch()).toBe(true);
  other.bytes = 10;
  expect(other.look.tooMuch()).toBe(false);
  other.bytes = 50;
  const last = socket("caio", "c");
  last.bytes = 70;
  expect([other.look.tooMuch(), last.look.tooMuch()]).toEqual([false, true]);
});

test("a pass is good for its kind, until its time, with this server's signature", () => {
  const pass = { appId: "a", name: "n", userId: "u", sessionId: "s", hash: "h", id: "i" };
  const until = Date.now() + 1000;
  const ticket = signPass("secret", { ...pass, kind: "ticket", until });
  expect(readPass("secret", ticket, "ticket")).toMatchObject(pass);
  expect(readPass("secret", ticket, "cookie")).toBeNull();
  expect(readPass("other", ticket, "ticket")).toBeNull();
  expect(
    readPass("secret", signPass("secret", { ...pass, kind: "ticket", until: Date.now() - 1 }), "ticket"),
  ).toBeNull();
  // Characters base64url skips, and the other letters that hold the same last bits: one pass has one spelling.
  const last = ticket.slice(0, -1);
  const letters = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"];
  expect(letters.filter((letter) => readPass("secret", last + letter, "ticket"))).toEqual([ticket.at(-1) as string]);
  for (const bad of ["", ".", "a.b", `${ticket}x`, `${ticket}=`, `${ticket}!`, `${ticket}.x`, `x${ticket}`])
    expect(readPass("secret", bad, "ticket")).toBeNull();
});

test("our page's words are there in every language", () => {
  for (const locale of Object.keys(STRINGS) as AppLocale[])
    for (const key of [
      "tab",
      "tabNamed",
      "opening",
      "passwords",
      "failed",
      "unavailable",
      "closed",
      "ended",
      "tooOld",
    ]) {
      const words = serverText(locale, `shownApp.${key}`);
      expect(words).not.toBe(`shownApp.${key}`);
      if (locale !== "en" && !key.startsWith("tab")) expect(words).not.toBe(serverText("en", `shownApp.${key}`));
    }
});

describe("on real sockets", () => {
  let t: TestServer;
  let server: ReturnType<typeof listen>;
  let w: Awaited<ReturnType<typeof appWorld>>;
  const closers: (() => unknown)[] = [];
  let appLookMs = 300;
  let load: string | null = null;
  const FORM_MS = 2500;

  beforeEach(async () => {
    t = await createTestServer({
      env: {
        ALLOW_SIGNUP: "true",
        DRIVE_PUBLIC_URL: `https://${CONTENT_HOST}`,
        CONTENT_REPORT_EMAIL: "abuse@example.com",
      },
      appLookMs,
      overloaded: () => load,
      appFormMs: FORM_MS,
    });
    server = listen(t);
    w = await appWorld(t, server.port as number, closers);
  });
  afterEach(async () => {
    setShownApps(null);
    load = null;
    for (const close of closers.splice(0)) close();
    await Promise.race([server.stop(true), Bun.sleep(500)]);
    await t.close();
  });

  /** What an agent runs: `heard` keeps each request it got. */
  function program(
    answer: (req: Request, url: URL) => Response | Promise<Response> = () => new Response("ok"),
    port = 0,
  ) {
    const heard: Request[] = [];
    const running = Bun.serve({
      port,
      hostname: "127.0.0.1",
      idleTimeout: 0,
      fetch(req, srv) {
        heard.push(req.clone() as unknown as Request);
        const url = new URL(req.url);
        if (url.pathname === "/ws") {
          const asked = req.headers.get("sec-websocket-protocol");
          const headers = asked ? { "sec-websocket-protocol": asked.split(",").at(-1)?.trim() ?? "" } : undefined;
          return srv.upgrade(req, { headers }) ? (undefined as unknown as Response) : new Response("no");
        }
        return answer(req, url);
      },
      websocket: {
        open: (ws) => void ws.send("hello"),
        message(ws, raw) {
          if (raw === "bye") return ws.close(4001, "done");
          if (raw === "quiet") return;
          ws.send(raw);
        },
      },
    });
    closers.push(() => running.stop(true));
    return { port: running.port as number, heard, stop: () => running.stop(true) };
  }

  const at = (host: string, path = "/", init: RequestInit & { headers?: Record<string, string> } = {}) =>
    fetch(`http://127.0.0.1:${server.port}${path}`, {
      redirect: "manual",
      decompress: false,
      ...init,
      headers: { host, ...init.headers },
    } as RequestInit);
  const doorOf = (app: Pick<ShownApp, "name">, secret = "her-browser") =>
    `/api/app/shown-apps/${app.name}/open?h=${secretHash(secret)}`;
  const door = (person: Browser, app: Pick<ShownApp, "name">, secret?: string, headers: Record<string, string> = {}) =>
    person(doorOf(app, secret), { origin: null, headers: { "sec-fetch-site": "cross-site", ...headers } });
  const after = (answer: Response) => new URL(answer.headers.get("location") ?? "").hash.slice(1);
  const enter = (app: Pick<ShownApp, "name">, ticket: string, secret = "her-browser", origin = PAGE) =>
    at(hostOf(app), "/.agentes/enter", {
      method: "POST",
      headers: { origin, "sec-fetch-site": "same-site", "sec-fetch-dest": "iframe" },
      body: new URLSearchParams({ ticket, secret }),
    });
  /** The whole way in: the cookie her browser then sends. */
  async function letIn(person: Browser, app: Pick<ShownApp, "name">, secret?: string) {
    const answer = await enter(app, after(await door(person, app, secret)), secret);
    expect(answer.status).toBe(200);
    return answer.headers.getSetCookie()[0]?.split(";")[0] ?? "";
  }
  const seen = async (
    app: Pick<ShownApp, "name">,
    cookie: string,
    secret = "her-browser",
    origin = PAGE,
    search = "",
  ) => at(hostOf(app), `/.agentes/seen${search}`, { method: "POST", headers: { origin, cookie }, body: secret });
  const member = (email = "ana@example.com") => joinByInvitation(t, w.owner, w.org.orgId, email, { role: "member" });
  async function removeFromChannel(email: string) {
    const [user] = await t.db.select().from(schema.users).where(eq(schema.users.email, email));
    await t.db
      .delete(schema.channelMembers)
      .where(
        and(eq(schema.channelMembers.userId, user?.id as string), eq(schema.channelMembers.channelId, w.org.channelId)),
      );
  }

  /** The operator API: a read with the read-only token, a change with the full one. */
  const OPERATOR = "operator-test-token-".padEnd(48, "x");
  const READS = "operator-read-token-".padEnd(48, "x");
  function operator(json?: Record<string, unknown>, link?: string, token = json ? OPERATOR : READS) {
    const { db, config, adapters, engine } = t;
    const deps = { db, config, version: "test", log: createLogger("error"), pubsub: adapters.pubsub };
    return createOperatorApp({ ...deps, hub: engine.machineHub }, OPERATOR, READS).request(
      `/api/operator/v1/public-links${json ? "" : `?${new URLSearchParams({ link: link ?? "" })}`}`,
      {
        method: json ? "PUT" : "GET",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(json ? { body: JSON.stringify(json) } : {}),
      },
    );
  }

  describe("the door", () => {
    test("signed out it goes through the real sign-in and comes back to itself", async () => {
      const app = await w.show(3000);
      const answer = await t.app.request(doorOf(app), { headers: { "sec-fetch-site": "cross-site" } });
      expect(answer.status).toBe(302);
      expect(answer.headers.get("location")).toBe(`/login?${new URLSearchParams({ redirect: doorOf(app) })}`);
      expect(answer.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    });

    test("whoever reads the conversation gets a ticket, and every refusal is one answer", async () => {
      const app = await w.show(3000);
      const ana = await member();
      const good = await door(ana, app);
      expect(good.headers.get("location")).toStartWith(`${PAGE}/${app.name}#`);
      expect(good.headers.get("cross-origin-opener-policy")).toBe("same-origin");
      expect(good.headers.get("cache-control")).toBe("no-store");
      expect(readPass(t.config.AGENTES_SECRET, after(good), "ticket")).toMatchObject({ appId: app.id, name: app.name });

      const nobody = { name: "a".repeat(26) };
      expect(after(await door(ana, nobody))).toBe("no");
      await removeFromChannel("ana@example.com");
      const out = await door(ana, app);
      expect(out.headers.get("location")).toBe(`${PAGE}/${app.name}#no`);
      const said = ({ status, headers }: Response) => {
        const { "x-request-id": _, ...rest } = Object.fromEntries(headers);
        return [status, rest];
      };
      await endApp({ db: t.db }, app, "stopped_by_person");
      expect(said(await door(w.owner, app))).toEqual(said(out));
    });

    test("the browser's other account opens an app the one in use may not", async () => {
      const app = await w.show(3000);
      const ana = await member();
      await signUp(ana, "zoe@example.com");
      const people = await t.db.select().from(schema.users);
      const [first, now] = ["ana", "zoe"].map((name) => people.find((u) => u.email === `${name}@example.com`)?.id);
      expect(await (await ana("/api/app/me")).json()).toMatchObject({ user: { id: now } });
      const ticket = readPass(t.config.AGENTES_SECRET, after(await door(ana, app)), "ticket");
      expect(ticket?.userId).toBe(first as string);
      expect((await letIn(ana, app)).length).toBeGreaterThan(0);
      // The browser stays on the account it was on.
      expect(await (await ana("/api/app/me")).json()).toMatchObject({ user: { id: now } });
      await removeFromChannel("ana@example.com");
      expect(after(await door(ana, app))).toBe("no");
    });

    test("a browser that doesn't say where a request comes from is told so", async () => {
      const app = await w.show(3000);
      expect((await w.owner(doorOf(app))).headers.get("location")).toBe(`${PAGE}/${app.name}#old`);
    });

    test("it wakes no computer, whoever sends a window here", async () => {
      const app = await w.show(3000);
      await t.db.update(schema.machines).set({ kind: "managed" }).where(eq(schema.machines.id, w.machineId));
      // An app can bring the tab back to our page again and again, with nobody in front of it.
      for (const referer of [`${PAGE}/`, "http://localhost:3000/login", `https://${hostOf(app)}/`])
        expect(after(await door(w.owner, app, "s", { referer }))).toContain(".");
      await Bun.sleep(30);
      const [machine] = await t.db.select().from(schema.machines).where(eq(schema.machines.id, w.machineId));
      expect(machine?.wantedAt).toBeNull();
    });

    test("60 openings an hour from our page, and as many from elsewhere, which use up none of the first", async () => {
      const app = await w.show(3000);
      const ticket = async (referer?: string) =>
        after(await door(w.owner, app, "s", referer ? { referer } : {})).includes(".");
      // From sign-in, from a window an app opened, and from an app's own name.
      for (const referer of ["http://localhost:3000/login", PAGE, `${PAGE}/${app.name}`, `https://${hostOf(app)}/`])
        expect(await ticket(referer)).toBe(true);
      for (let i = 4; i < 60; i++) expect(await ticket()).toBe(true);
      expect(after(await door(w.owner, app))).toBe("busy");
      for (let i = 0; i < 60; i++) expect(await ticket(`${PAGE}/`)).toBe(true);
      expect(after(await door(w.owner, app, "s", { referer: `${PAGE}/` }))).toBe("busy");
    });

    test("off, there is no door", async () => {
      const app = await w.show(3000);
      setShownApps(null);
      expect((await door(w.owner, app)).status).toBe(404);
      for (const host of [hostOf(app), `open.${CONTENT_HOST}`])
        expect((await at(host, `/${app.name}`)).status).toBe(404);
    });
  });

  describe("our page", () => {
    test("the notice in the first HTML, one frame, this app alone in its policy, whether there is an app or not", async () => {
      const app = await w.show(3000);
      const get = (name: string, headers = {}) =>
        at(`open.${CONTENT_HOST}`, `/${name}`, { headers: { ...TAB, ...headers } });
      const answer = await get(app.name);
      const html = await answer.text();
      expect(answer.status).toBe(200);
      const nonce = /nonce="([^"]+)"/.exec(html)?.[1];
      const own = `https://${hostOf(app)}`;
      expect(Object.fromEntries(answer.headers)).toMatchObject({
        "content-security-policy": `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; frame-src ${own} blob:; form-action ${own}; connect-src ${own}; frame-ancestors 'none'; base-uri 'none'`,
        "cross-origin-opener-policy": "same-origin",
        "referrer-policy": "strict-origin",
        "cache-control": "no-store",
        "x-robots-tag": "noindex, nofollow, noarchive",
      });
      expect(html).toContain(
        "Made by a user or an agent. Not verified by agentes.chat. Don&#39;t type passwords here.",
      );
      expect(html).toContain(
        `href="https://${CONTENT_HOST}/report#${app.name}" target="_blank" rel="noopener">Report</a>`,
      );
      expect(html.match(/<iframe/g)).toHaveLength(1);
      expect(html).toContain(
        `sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads" allow="clipboard-write ${own}; picture-in-picture 'none'"></iframe>`,
      );
      expect(html).toContain("<title>App</title>");
      expect(html).toContain('<p id="say" role="status" tabindex="-1">Opening…</p>');
      // Whose it is and what it is called are only for whoever the door lets in.
      for (const name of ["Sales board", "Dev", "Acme", "owner"]) expect(html).not.toContain(name);

      const plain = (text: string, name: string) => text.replaceAll(name, "").replace(/nonce="[^"]+"/g, "");
      const nobody = "a".repeat(26);
      expect(plain(await (await get(nobody)).text(), nobody)).toBe(plain(html, app.name));
      const german = await (await get(app.name, { "accept-language": "de", cookie: "agentes_locale=ja" })).text();
      expect(german).toContain('<html lang="de"');
      expect(german).toContain("Wird geöffnet…");
    });

    test("nothing else of ours answers at its name, nor at a name that could be an app's and is none", async () => {
      const paths = ["/", "/login", "/api/health", "/api/auth/get-session", "/api/ws", "/report", `/${"a".repeat(25)}`];
      for (const path of paths)
        expect([path, (await at(`open.${CONTENT_HOST}`, path, { headers: TAB })).status]).toEqual([path, 404]);
      for (const name of ["nope", `x.${"a".repeat(26)}`])
        for (const path of [...paths, "/.agentes/enter", "/.agentes/seen"]) {
          expect([path, (await at(`${name}.${CONTENT_HOST}`, path, { headers: TAB })).status]).toEqual([path, 404]);
          expect(
            (await at(`${name}.${CONTENT_HOST}`, path, { method: "POST", headers: { origin: PAGE } })).status,
          ).toBe(404);
        }
      expect((await at(`open.${CONTENT_HOST}`, `/${"a".repeat(26)}`, { method: "POST" })).status).toBe(404);
      // To whoever isn't let in, a name no app has is as any app's.
      const app = await w.show(3000);
      for (const [path, headers, method] of [
        ["/api/health", TAB, "GET"],
        ["/", OWN, "GET"],
        ["/", { ...OWN, "sec-fetch-site": "same-site" }, "GET"],
        ["/sw.js", { ...OWN, "service-worker": "script" }, "GET"],
        ["/.agentes/enter", { origin: PAGE, "content-length": "0" }, "POST"],
        ["/.agentes/other", OWN, "GET"],
      ] as const) {
        const [none, one] = await Promise.all(
          ["a".repeat(26), app.name].map(async (name) => {
            const answer = await at(`${name}.${CONTENT_HOST}`, path, { method, headers });
            const { date: _, ...rest } = Object.fromEntries(answer.headers);
            return JSON.stringify([answer.status, rest, await answer.text()]).replaceAll(name, "");
          }),
        );
        expect(none).toBe(one as string);
      }
    });

    test("300 openings a minute from one network, which no other site's page or app can use up", async () => {
      const app = await w.show(program().port);
      const page = (headers: Record<string, string>) =>
        at(`open.${CONTENT_HOST}`, `/${app.name}`, { headers }).then((answer) => answer.status);
      const elsewhere = { ...OWN, "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors" };
      for (let i = 0; i < 60; i++) {
        expect(await page(elsewhere)).toBe(404);
        expect(await page({ ...elsewhere, "sec-fetch-dest": "image", accept: "text/html" })).toBe(404);
        expect(await page({ ...FRAMED, "sec-fetch-site": "same-site" })).toBe(404);
        // Read ahead, as any page may ask the browser to.
        expect(await page({ ...TAB, "sec-purpose": "prefetch;prerender" })).toBe(404);
        // An app's own page without its cookie, a page's of its own, another's, and one that asks to be let in.
        expect((await at(hostOf(app), "/", { headers: OWN })).status).toBe(401);
        expect((await at(hostOf(app), "/", { headers: TAB })).status).toBe(303);
        expect((await at(hostOf(app), "/", { headers: elsewhere })).status).toBe(403);
        expect((await enter(app, "x")).status).toBe(403);
      }
      for (let i = 0; i < 300; i++) expect(await page(TAB)).toBe(200);
      expect(await page(TAB)).toBe(429);
      // The road goes on for whoever is on it, wherever they stand.
      const cookie = await letIn(w.owner, app);
      expect(await (await seen(app, cookie)).json()).toMatchObject({ state: "ready" });
    }, 20_000);
  });

  describe("getting in", () => {
    test("a ticket works once, in the browser that asked for it, at its own app, from our page", async () => {
      const { port, heard } = program();
      const app = await w.show(port);
      const other = await w.show(port + 1);
      const ticket = async () => after(await door(w.owner, app));

      // Fetched by one browser and handed to another, which has another secret.
      expect((await enter(app, await ticket(), "his-browser")).status).toBe(403);
      expect((await enter(other, await ticket())).status).toBe(403);
      // From another app, with a good ticket: it would put its author's cookie in the person's browser.
      for (const origin of [`https://${hostOf(other)}`, `https://${CONTENT_HOST}`, "null"])
        expect((await enter(app, await ticket(), "her-browser", origin)).status).toBe(403);
      expect((await enter(app, "")).status).toBe(403);

      const once = await ticket();
      const answer = await enter(app, once);
      expect(answer.status).toBe(200);
      const [cookie = ""] = answer.headers.getSetCookie();
      expect(cookie).toMatch(
        new RegExp(`^${APP_COOKIE}=[^;]+; Path=/; Secure; HttpOnly; SameSite=None; Max-Age=28800$`),
      );
      expect(answer.headers.get("content-security-policy")).toEndWith(`frame-ancestors 'self' ${PAGE}`);
      const html = await answer.text();
      expect(html).toContain('location.replace("/")');
      // Seen until the app's first page is there.
      expect(html).toContain('<p role="status">Opening…</p>');
      expect((await enter(app, once)).status).toBe(403);
      // A ticket is no cookie.
      const asCookie = `${APP_COOKIE}=${await ticket()}`;
      expect((await at(hostOf(app), "/", { headers: { ...OWN, cookie: asCookie } })).status).toBe(401);
      expect(heard).toHaveLength(0);
    });

    test("a pass that ran out opens nothing more, also for what it opened before", async () => {
      const app = await w.show(3000);
      const pass = readPass(t.config.AGENTES_SECRET, after(await door(w.owner, app)), "ticket");
      if (!pass) throw new Error("no pass");
      expect(await openedBy(t.db, pass)).toMatchObject({ id: app.id });
      expect(await openedBy(t.db, { ...pass, until: Date.now() })).toBe("signed_out");
    });

    test("too much for a ticket is refused unread", async () => {
      const app = await w.show(3000);
      expect((await enter(app, "x".repeat(5000))).status).toBe(413);
    });

    test("`seen` says how the app stands to the browser with the secret, and to our page alone", async () => {
      const app = await w.show(program().port);
      const cookie = await letIn(w.owner, app);
      const answer = await seen(app, cookie);
      expect(Object.fromEntries(answer.headers)).toMatchObject({
        "access-control-allow-origin": PAGE,
        "access-control-allow-credentials": "true",
      });
      expect(await answer.json()).toEqual({ state: "ready", title: "Sales board" });
      // Copied to another browser, the cookie has no secret with it.
      expect(await (await seen(app, cookie, "his-browser")).json()).toEqual({ state: "out" });
      expect(await (await seen(app, "")).json()).toEqual({ state: "out" });
      expect((await seen(app, cookie, "her-browser", `https://${hostOf(app)}`)).status).toBe(403);
      await endApp({ db: t.db }, app, "stopped_by_person");
      await Bun.sleep(350);
      const last = await seen(app, `${cookie}; __Host-app-sid=ana; theme=dark`);
      expect(await last.json()).toEqual({ state: "ended" });
      // What it kept in this browser goes with it, never by "cookies", which would reach the other apps.
      expect(last.headers.get("clear-site-data")).toBe('"cache", "storage"');
      expect(last.headers.getSetCookie()).toEqual([
        "__Host-app-sid=; Path=/; Secure; Max-Age=0",
        "theme=; Path=/; Secure; Max-Age=0",
      ]);
      expect(answer.headers.get("clear-site-data")).toBeNull();
    });

    test("when the door said no, what an ended app kept goes at once, and nobody counts as in front of one that hasn't", async () => {
      const app = await w.show(program().port);
      const cookie = await letIn(w.owner, app);
      const inFront = spyOn(t.engine.shownApps, "inFront");
      const refused = async (sent = cookie) => {
        const answer = await seen(app, `${sent}; __Host-app-sid=ana`, undefined, undefined, "?refused");
        const { state } = (await answer.json()) as { state: string };
        return [state, answer.headers.get("clear-site-data")];
      };
      expect(await refused()).toEqual(["later", null]);
      expect(await refused("theme=dark")).toEqual(["out", null]);
      // Read a moment ago as live, and read again.
      await endApp({ db: t.db }, app, "stopped_by_person");
      expect(await refused()).toEqual(["ended", '"cache", "storage"']);
      expect(inFront).not.toHaveBeenCalled();
    });

    test("the next person of a browser finds nothing the app kept for the one before", async () => {
      const app = await w.show(program().port);
      const kept = `${await letIn(w.owner, app)}; __Host-app-sid=ana`;
      const again = async (person: Browser) => {
        const body = new URLSearchParams({ ticket: after(await door(person, app)), secret: "her-browser" });
        const headers = { origin: PAGE, cookie: kept };
        const answer = await at(hostOf(app), "/.agentes/enter", { method: "POST", headers, body });
        expect(answer.status).toBe(200);
        return [answer.headers.get("clear-site-data"), answer.headers.getSetCookie().map((c) => c.split("=")[0])];
      };
      expect(await again(w.owner)).toEqual([null, [APP_COOKIE]]);
      expect(await again(await member())).toEqual(['"cache", "storage"', ["__Host-app-sid", APP_COOKIE]]);
    });

    test("calls of `seen` that come together share one answer", async () => {
      const app = await w.show(program().port);
      const cookie = await letIn(w.owner, app);
      const asked = spyOn(t.engine.shownApps, "inFront");
      const answers = await Promise.all(Array.from({ length: 20 }, () => seen(app, cookie)));
      expect(new Set(await Promise.all(answers.map((a) => a.text()))).size).toBe(1);
      expect(asked.mock.calls.length).toBeLessThan(20);
      const before = asked.mock.calls.length;
      await seen(app, cookie);
      expect(asked.mock.calls.length).toBe(before + 1);
      asked.mockRestore();
    });
  });

  describe("the app's name", () => {
    test("each rule in its order", async () => {
      const { port, heard } = program();
      const app = await w.show(port);
      const cookie = await letIn(w.owner, app);
      const ask = (headers: Record<string, string>, path = "/", method = "GET") =>
        at(hostOf(app), path, { method, headers: { cookie, ...headers } });

      // Opened as a page of its own, by whatever way: the page with the notice.
      for (const [headers, method] of [
        [TAB, "GET"],
        [{ ...TAB, "sec-fetch-site": "same-origin" }, "GET"],
        [{ ...TAB, "sec-fetch-site": "cross-site" }, "POST"],
        [{ accept: "text/html,application/xhtml+xml,*/*" }, "GET"],
      ] as const) {
        const answer = await ask(headers, "/deep?x=1", method);
        expect([answer.status, answer.headers.get("location")]).toEqual([303, `${PAGE}/${app.name}`]);
      }
      // The lock.
      for (const site of ["same-site", "cross-site", "none"])
        for (const headers of [OWN, FRAMED])
          expect((await ask({ ...headers, "sec-fetch-site": site })).status).toBe(403);
      expect((await ask({ origin: PAGE, "sec-fetch-site": "same-site" }, "/x", "POST")).status).toBe(403);
      expect((await ask({})).status).toBe(403);
      // Safari says nothing for a `download` link, except which page it was on.
      expect((await ask({ referer: `https://${hostOf(app)}/list` }, "/file.csv")).status).toBe(200);
      expect((await ask({ referer: `https://${hostOf(app)}/list` }, "/file.csv", "POST")).status).toBe(403);
      for (const referer of [`${PAGE}/`, `https://${hostOf(app)}.evil.example/`, `https://${hostOf(app)}`])
        expect((await ask({ referer }, "/file.csv")).status).toBe(403);
      // No service worker, by either name of it.
      expect((await ask({ ...OWN, "service-worker": "script" }, "/sw.js")).status).toBe(404);
      expect((await ask({ ...OWN, "sec-fetch-dest": "serviceworker" }, "/sw.js")).status).toBe(404);
      // One valid cookie of ours.
      expect((await ask({ ...OWN, cookie: "" })).status).toBe(401);
      expect((await ask({ ...OWN, cookie: `${cookie}; ${cookie}` })).status).toBe(401);
      expect((await ask({ ...OWN, cookie: `${cookie}x` })).status).toBe(401);
      expect(heard.map((r) => new URL(r.url).pathname)).toEqual(["/file.csv"]);
      // Past them, every path is the app's, and none is ours.
      for (const path of ["/api/health", "/api/ws", "/api/auth/get-session", "/login", "/robots.txt"])
        expect(await (await ask(OWN, path)).text()).toBe("ok");
      expect((await ask(OWN, "/.agentes/other")).status).toBe(404);
      expect((await ask({ ...OWN, origin: PAGE }, "/.agentes/seen")).status).toBe(403);
    });

    test("the exact headers the app receives", async () => {
      const { port, heard } = program();
      const app = await w.show(port);
      const cookie = await letIn(w.owner, app);
      const answer = await at(hostOf(app), "/save?month=3", {
        method: "POST",
        headers: {
          ...OWN,
          origin: `https://${hostOf(app)}`,
          referer: `https://${hostOf(app)}/`,
          cookie: `sid=evil; ${cookie}; __Host-app-sid=ana; theme=dark`,
          "content-type": "text/plain",
          accept: "*/*",
          "accept-encoding": "gzip",
          "user-agent": "Browser",
          "x-forwarded-for": "203.0.113.9",
          "x-forwarded-proto": "https",
          "x-real-ip": "203.0.113.9",
          "cf-connecting-ip": "203.0.113.9",
          forwarded: "for=203.0.113.9",
          "true-client-ip": "203.0.113.9",
        },
        body: "hello",
      });
      expect(await answer.text()).toBe("ok");
      const got = heard[0] as Request;
      expect(new URL(got.url).pathname + new URL(got.url).search).toBe("/save?month=3");
      expect(Object.fromEntries(got.headers)).toEqual({
        ...OWN,
        host: `localhost:${port}`,
        origin: `http://localhost:${port}`,
        referer: `https://${hostOf(app)}/`,
        cookie: "sid=ana; theme=dark",
        "content-type": "text/plain",
        "content-length": "5",
        accept: "*/*",
        "accept-encoding": "gzip",
        "user-agent": "Browser",
        connection: "keep-alive",
        "x-forwarded-for": "192.0.2.1",
      });
    });

    test("bodies both ways, statuses and redirects pass as they are", async () => {
      const { port } = program(async (req, url) => {
        if (url.pathname === "/up") return new Response(String((await req.arrayBuffer()).byteLength));
        if (url.pathname === "/zip")
          return new Response(Bun.gzipSync("board"), { headers: { "content-encoding": "gzip" } });
        if (url.pathname === "/same") return new Response(null, { status: 304, headers: { etag: "1" } });
        if (url.pathname === "/go")
          return new Response(null, { status: 302, headers: { location: `http://localhost:${port}/there` } });
        return new Response("ok", { status: 418 });
      });
      const app = await w.show(port);
      const cookie = await letIn(w.owner, app);
      const ask = (path: string, init = {}) => at(hostOf(app), path, { headers: { ...OWN, cookie }, ...init });
      expect(await (await ask("/up", { method: "POST", body: new Uint8Array(3_000_000) })).text()).toBe("3000000");
      expect(new TextDecoder().decode(Bun.gunzipSync(await (await ask("/zip")).arrayBuffer()))).toBe("board");
      expect((await ask("/same")).status).toBe(304);
      expect((await ask("/")).status).toBe(418);
      const head = await ask("/", { method: "HEAD" });
      expect([head.status, head.headers.get("content-length")]).toEqual([418, "2"]);
      expect((await ask("/go")).headers.get("location")).toBe(`https://${hostOf(app)}/there`);
    });

    test("an app may stay quiet for longer than any other answer of ours", async () => {
      const { port } = program(async () => {
        await Bun.sleep(5000);
        return new Response("at last");
      });
      const app = await w.show(port);
      const cookie = await letIn(w.owner, app);
      const strict = Bun.serve<SocketData>({
        port: 0,
        hostname: "127.0.0.1",
        idleTimeout: 1,
        fetch: (req, srv) => t.realtime.fetch(req, srv, (r) => t.app.fetch(r)),
        websocket: t.realtime.websocket,
      });
      closers.push(() => strict.stop(true));
      const answer = await fetch(`http://127.0.0.1:${strict.port}/`, {
        headers: { ...OWN, host: hostOf(app), cookie },
      });
      expect(await answer.text()).toBe("at last");
    }, 10_000);

    test("while the app can't answer, a page load gets ours that loads itself again, and the rest a plain 503", async () => {
      const app = await w.show(1);
      const cookie = await letIn(w.owner, app);
      const framed = await at(hostOf(app), "/list?m=3", { headers: { ...FRAMED, cookie, "accept-language": "pt-BR" } });
      expect(framed.status).toBe(503);
      expect(framed.headers.get("cache-control")).toBe("no-store");
      const html = await framed.text();
      expect(html).toContain("Abrindo…");
      expect(html).toContain("location.reload()");
      const file = await at(hostOf(app), "/app.js", { headers: { ...OWN, cookie } });
      expect([file.status, await file.text()]).toEqual([503, "Not available now"]);
    });

    test("with the computer asleep, nothing an app can ask for wakes it: only our page does", async () => {
      const { port } = program();
      const app = await w.show(port);
      const cookie = await letIn(w.owner, app);
      await w.leave();
      await t.db
        .update(schema.machines)
        .set({ kind: "managed", online: false, standbyAt: new Date(), wantedAt: null, wakeWantedAt: null })
        .where(eq(schema.machines.id, w.machineId));
      const machine = async () => {
        await Bun.sleep(30);
        const [row] = await t.db.select().from(schema.machines).where(eq(schema.machines.id, w.machineId));
        return [row?.wantedAt, row?.wakeWantedAt];
      };
      const own = `https://${hostOf(app)}`;
      for (const headers of [OWN, FRAMED, TAB, { ...OWN, "sec-fetch-dest": "document" }])
        for (const path of ["/", "/.agentes/seen", "/.agentes/enter", "/.agentes/start"])
          for (const method of ["GET", "POST"])
            await at(hostOf(app), path, {
              method,
              headers: { ...headers, cookie, origin: own },
              body: method === "POST" ? "her-browser" : undefined,
            });
      await door(w.owner, app, "her-browser", { origin: own, referer: `${own}/` });
      expect(await machine()).toEqual([null, null]);
      expect(await (await seen(app, cookie)).json()).toMatchObject({ state: "opening" });
      expect(await machine()).toEqual([expect.any(Date), expect.any(Date)]);
    });

    test("a form sent while the app can't answer waits for it, with what was typed", async () => {
      const before = program();
      const app = await w.show(before.port);
      const cookie = await letIn(w.owner, app);
      await before.stop();
      const post = (headers = {}) =>
        at(hostOf(app), "/save", { method: "POST", headers: { ...FRAMED, cookie, ...headers }, body: "note=typed" });
      const sent = post();
      await Bun.sleep(300);
      const { heard, stop } = program(async (req) => new Response(await req.text()), before.port);
      expect(await (await sent).text()).toBe("note=typed");
      expect(heard).toHaveLength(1);
      await stop();
      // What the app's own page asks for waits for nothing: that page has its own way to say so.
      const at0 = Date.now();
      expect((await post(OWN)).status).toBe(503);
      expect(Date.now() - at0).toBeLessThan(FORM_MS);
      // In vain: a page in their language, whose button leads back to the form.
      const vain = await post({ "accept-language": "pt-BR" });
      expect(Date.now() - at0).toBeGreaterThan(FORM_MS);
      expect([vain.status, vain.headers.get("content-type")]).toEqual([503, "text/html; charset=utf-8"]);
      expect(vain.headers.get("content-security-policy")).toEndWith(`frame-ancestors 'self' ${PAGE}`);
      const html = await vain.text();
      expect(html).toContain(serverText("pt-BR", "shownApp.unavailable"));
      expect(html).toContain('<button type="button">Voltar</button>');
    }, 15_000);

    test("when we can't check who asks, the frame gets a page too, and `seen` says so readably", async () => {
      const app = await w.show(program().port);
      const cookie = await letIn(w.owner, app);
      const select = t.db.select;
      t.db.select = (() => {
        throw new Error("the database is away");
      }) as never;
      const ask = (method: string, headers = FRAMED) =>
        at(hostOf(app), "/", { method, headers: { ...headers, cookie } });
      const [page, form, file, stands] = [
        await ask("GET"),
        await ask("POST"),
        await ask("GET", OWN),
        await seen(app, cookie),
      ];
      t.db.select = select;
      expect([page.status, form.status, file.status, stands.status]).toEqual([503, 503, 503, 503]);
      expect(await page.text()).toContain("Opening…");
      expect(await form.text()).toContain(serverText("en", "common.ourSide").replaceAll("'", "&#39;"));
      expect(await file.text()).toBe("Not available now");
      expect(stands.headers.get("access-control-allow-origin")).toBe(PAGE);
    });

    test("3,000 requests a minute for a person in an app, counted apart from our page's own", async () => {
      const { port, heard } = program();
      const app = await w.show(port);
      const cookie = await letIn(w.owner, app);
      const ask = (headers: Record<string, string>, method = "GET") =>
        at(hostOf(app), "/", { method, headers: { ...headers, cookie } });
      const count = async (one: () => Promise<Response>) => {
        const statuses: number[] = [];
        for (let i = 0; i < 60; i++)
          statuses.push(...(await Promise.all(Array.from({ length: 51 }, async () => (await one()).status))));
        return statuses.filter((status) => status === 429).length;
      };
      expect(await count(() => ask(OWN))).toBe(60);
      expect(heard).toHaveLength(3000);
      expect(await (await ask(FRAMED)).text()).toContain("Opening…");
      expect(await (await ask(FRAMED, "POST")).text()).toContain(serverText("en", "common.tooMany"));
      // Its own are fewer: our page asks every 2 seconds at most.
      let refused = 0;
      for (let i = 0; i < 130; i++) if ((await seen(app, cookie)).status === 429) refused++;
      expect(refused).toBe(10);
    }, 60_000);

    test("an overloaded server turns apps' requests and WebSockets away, but not our page's two calls", async () => {
      const { port, heard } = program();
      const app = await w.show(port);
      const cookie = await letIn(w.owner, app);
      const origin = `https://${hostOf(app)}`;
      const socket = { origin, cookie, connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13" };
      const ask = (headers: Record<string, string>, path = "/") =>
        at(hostOf(app), path, { headers: { cookie, ...headers } }).then((answer) => answer.status);
      const dial = () => ask({ ...socket, "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" }, "/ws");
      const ticket = after(await door(w.owner, app));
      load = "event_loop";
      expect([await ask(OWN), await ask(FRAMED), await dial()]).toEqual([503, 503, 503]);
      expect(await (await seen(app, cookie)).json()).toMatchObject({ state: "ready" });
      expect((await enter(app, ticket)).status).toBe(200);
      expect(heard).toHaveLength(0);
      // Too many sockets turn new ones away only.
      load = "sockets";
      expect([await ask(OWN), await dial()]).toEqual([200, 503]);
      load = null;
      expect(await ask(OWN)).toBe(200);
    });

    test("a connection's usual idle timeout is back once the app's answer ended, however it ended", async () => {
      const { port, stop } = program((_, url) =>
        url.pathname === "/none" ? new Response(null, { status: 204 }) : new Response("ok"),
      );
      const app = await w.show(port);
      const cookie = await letIn(w.owner, app);
      const set: number[] = [];
      const noting = Bun.serve<SocketData>({
        port: 0,
        hostname: "127.0.0.1",
        fetch(req, srv) {
          const noted = { timeout: (_: Request, seconds: number) => void set.push(seconds) };
          return t.realtime.fetch(req, noted as never as typeof srv, (r) => t.app.fetch(r));
        },
        websocket: t.realtime.websocket,
      });
      closers.push(() => noting.stop(true));
      const ask = (path: string) =>
        fetch(`http://127.0.0.1:${noting.port}${path}`, { headers: { ...OWN, host: hostOf(app), cookie } });
      for (const path of ["/", "/none"]) {
        await (await ask(path)).text();
        expect([set[0], set.at(-1)]).toEqual([0, IDLE_SECONDS]);
        set.length = 0;
      }
      await stop();
      expect((await ask("/")).status).toBe(503);
      expect([set[0], set.at(-1)]).toEqual([0, IDLE_SECONDS]);
    });

    test("apps that never answer stop neither their neighbours nor another person", async () => {
      const silent = Array.from({ length: 4 }, () => program(() => new Promise(() => {})));
      const good = await w.show(program().port);
      const cookies = { ana: await letIn(await member(), good), owner: await letIn(w.owner, good) };
      const ana = await member("ana2@example.com");
      for (const { port } of silent) {
        const app = await w.show(port);
        const headers = Object.entries({ host: hostOf(app), ...OWN, cookie: await letIn(ana, app) });
        const request = `GET / HTTP/1.1\r\n${headers.map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\n`;
        for (let i = 0; i < 51; i++) {
          const asking = connect(server.port as number, "127.0.0.1");
          closers.push(() => asking.destroy());
          asking.write(request);
        }
      }
      await Bun.sleep(1500);
      // 50 in one app and 80 in all.
      const held = silent.map(({ heard }) => heard.length);
      expect([Math.max(...held), held.reduce((a, b) => a + b, 0)]).toEqual([50, 80]);
      for (const cookie of Object.values(cookies)) {
        const answer = await at(hostOf(good), "/", {
          headers: { ...OWN, cookie },
          signal: AbortSignal.timeout(2000),
        });
        expect(answer.status).toBe(200);
      }
    }, 20_000);
  });

  describe("losing access cuts what is open", () => {
    /** An answer that never ends, being read, and an open WebSocket: when each was cut. */
    async function openBoth() {
      const { port } = program(
        () =>
          new Response(
            new ReadableStream({
              async pull(controller) {
                await Bun.sleep(20);
                controller.enqueue(new TextEncoder().encode("data: 1\n\n"));
              },
            }),
          ),
      );
      const app = await w.show(port);
      const ana = await member();
      const cookie = await letIn(ana, app);
      const feed = await at(hostOf(app), "/feed", { headers: { ...OWN, cookie } });
      const fed = (async () => {
        for await (const _ of feed.body as ReadableStream<Uint8Array>);
      })().catch(() => "cut");
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, {
        headers: { host: hostOf(app), origin: `https://${hostOf(app)}`, cookie },
      } as never);
      const closed = new Promise((resolve) => {
        ws.onclose = () => resolve("cut");
      });
      await new Promise((resolve) => {
        ws.onmessage = resolve;
      });
      const isCut = () => Promise.race([Promise.all([fed, closed]), Bun.sleep(1500).then(() => "open")]);
      return { app, ana, cookie, isCut };
    }

    test("they stay open for whoever still may", async () => {
      const { isCut } = await openBoth();
      expect(await isCut()).toBe("open");
    });

    test.each([
      ["out of the conversation", async () => removeFromChannel("ana@example.com")],
      [
        "signed out",
        async () => {
          const [user] = await t.db.select().from(schema.users).where(eq(schema.users.email, "ana@example.com"));
          await t.db.delete(schema.sessions).where(eq(schema.sessions.userId, user?.id as string));
        },
      ],
      [
        "an app stopped",
        async (app: ShownApp) => {
          await endApp({ db: t.db }, app, "stopped_by_person");
        },
      ],
      [
        "an app the operator ended",
        async (app: ShownApp) => {
          const ended = await operator({ link: `${PAGE}/${app.name}`, ended: true, reason: "Terms 5: phishing" });
          expect(ended.status).toBe(200);
        },
      ],
      [
        "an agent held",
        async (app: ShownApp) => {
          await t.db.update(schema.agents).set({ operatorHoldAt: new Date() }).where(eq(schema.agents.id, app.agentId));
        },
      ],
    ])("%s: a stream and a WebSocket end, and nothing opens again", async (_, lose) => {
      const { app, cookie, isCut } = await openBoth();
      await lose(app);
      expect(await isCut()).toEqual(["cut", "cut"]);
      expect((await at(hostOf(app), "/", { headers: { ...OWN, cookie } })).status).toBeGreaterThanOrEqual(401);
    });

    test("a visitor who reads slowly too, and one whose upload is under way: the app is let go", async () => {
      const gone: string[] = [];
      const { port } = program(async (req, url) => {
        req.signal.addEventListener("abort", () => gone.push(url.pathname));
        if (url.pathname === "/up") await req.arrayBuffer().catch(() => {});
        return new Response(new Uint8Array(64 * 1024 * 1024));
      });
      const app = await w.show(port);
      const ana = await member();
      const cookie = await letIn(ana, app);
      const send = (line: string) => {
        const visitor = connect(server.port as number, "127.0.0.1");
        closers.push(() => visitor.destroy());
        const headers = Object.entries({ host: hostOf(app), ...OWN, cookie }).map(([k, v]) => `${k}: ${v}\r\n`);
        visitor.write(`${line} HTTP/1.1\r\n${headers.join("")}`);
        return visitor;
      };
      const slow = send("GET /big");
      slow.write("\r\n");
      slow.once("data", () => slow.pause());
      send("POST /up").write("content-length: 1000000\r\n\r\nfirst bytes");
      await Bun.sleep(400);
      expect(gone).toEqual([]);
      await removeFromChannel("ana@example.com");
      await Bun.sleep(700);
      expect(gone.sort()).toEqual(["/big", "/up"]);
    });

    describe("a visitor forgotten while their request was being checked", () => {
      beforeAll(() => {
        appLookMs = 1;
      });
      afterAll(() => {
        appLookMs = 300;
      });
      test("is on the list again with what opens", async () => {
        // The check takes longer than the list keeps whoever has nothing open.
        const slow = spyOn(caches.channelAccess, "getOrLoad").mockImplementation(async (_, load) => {
          await Bun.sleep(20);
          return load();
        });
        const { isCut } = await openBoth();
        await removeFromChannel("ana@example.com");
        expect(await isCut()).toEqual(["cut", "cut"]);
        slow.mockRestore();
      });
    });

    test("a visitor who can't be checked is cut too", async () => {
      const { isCut } = await openBoth();
      const select = t.db.select;
      t.db.select = (() => {
        throw new Error("the database is away");
      }) as never;
      const cut = await isCut();
      t.db.select = select;
      expect(cut).toEqual(["cut", "cut"]);
    });
  });

  describe("an app's WebSocket", () => {
    const dial = (app: ShownApp, headers: Record<string, string>, protocols: string[] = []) => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, {
        headers: { host: hostOf(app), ...headers },
        protocols,
      } as never);
      ws.binaryType = "arraybuffer";
      const heard: unknown[] = [];
      ws.onmessage = ({ data }) => heard.push(data);
      const closed = new Promise<{ code: number; reason: string }>((resolve) => {
        ws.onclose = resolve;
      });
      const opened = new Promise<boolean>((resolve) => {
        ws.onopen = () => resolve(true);
        ws.onerror = () => resolve(false);
      });
      closers.push(() => ws.terminate());
      return { ws, heard, closed, opened };
    };

    test("words and bytes both ways, the protocol the app chose, and how it ended", async () => {
      const { port, heard } = program();
      const app = await w.show(port);
      const cookie = await letIn(w.owner, app);
      const origin = `https://${hostOf(app)}`;
      const socket = dial(app, { origin, cookie: `${cookie}; __Host-app-sid=ana` }, ["one", "two"]);
      expect(await socket.opened).toBe(true);
      expect(socket.ws.protocol).toBe("two");
      expect(heard[0]?.headers.get("cookie")).toBe("sid=ana");
      expect(heard[0]?.headers.get("origin")).toBe(`http://localhost:${port}`);
      const big = new Uint8Array(3_000_000).fill(7);
      socket.ws.send("olá");
      socket.ws.send(big);
      for (let i = 0; i < 100 && socket.heard.length < 3; i++) await Bun.sleep(20);
      expect(socket.heard.slice(0, 2)).toEqual(["hello", "olá"]);
      expect(Bun.hash(socket.heard[2] as ArrayBuffer)).toBe(Bun.hash(big));
      socket.ws.send("bye");
      expect(await socket.closed).toMatchObject({ code: 4001, reason: "done" });
    });

    test("an empty message passes both ways like any other", async () => {
      const app = await w.show(program().port);
      const socket = dial(app, { origin: `https://${hostOf(app)}`, cookie: await letIn(w.owner, app) });
      expect(await socket.opened).toBe(true);
      for (const said of ["", "after"]) socket.ws.send(said);
      for (let i = 0; i < 100 && socket.heard.length < 3; i++) await Bun.sleep(20);
      expect(socket.heard).toEqual(["hello", "", "after"]);
    });

    /** An app that answers a WebSocket by hand: `then` has its connection once it did. */
    async function byHand(frames: string, then: (client: Socket) => void = () => {}) {
      const app = createServer((client) => {
        client.on("error", () => {});
        client.once("data", (asked) => {
          const key = /sec-websocket-key: (.+)\r\n/i.exec(asked.toString())?.[1];
          const accept = new Bun.CryptoHasher("sha1")
            .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
            .digest("base64");
          const head = `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`;
          client.write(head + frames, "latin1");
          then(client);
        });
      });
      await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
      closers.push(() => app.close());
      const shown = await w.show((app.address() as AddressInfo).port);
      const socket = dial(shown, { origin: `https://${hostOf(shown)}`, cookie: await letIn(w.owner, shown) });
      expect(await socket.opened).toBe(true);
      return socket;
    }

    test("what the app says in the same breath as its answer isn't lost", async () => {
      const { heard } = await byHand("\x81\x03one\x81\x03two");
      await Bun.sleep(100);
      expect(heard).toEqual(["one", "two"]);
    });

    test("an app that stops reading is let go, never kept in memory", async () => {
      const { ws, closed } = await byHand("", (client) => client.pause());
      for (let i = 0; i < 12; i++) ws.send(new Uint8Array(4 * 1024 * 1024));
      expect((await Promise.race([closed, Bun.sleep(4000)]))?.code).toBe(1006);
    });

    test("a visitor's frames are counted as the app's are, pings and pongs too", async () => {
      const { port } = program();
      const app = await w.show(port);
      const cookie = await letIn(w.owner, app);
      for (const flood of ["message", "ping", "pong"] as const) {
        const { ws, opened, closed } = dial(app, { origin: `https://${hostOf(app)}`, cookie });
        expect(await opened).toBe(true);
        const send = (n: number) => {
          for (let i = 0; i < n; i++) flood === "message" ? ws.send("quiet") : ws[flood]();
        };
        // Answered by nothing, or the app's own count would cut it.
        send(19_000);
        expect(await Promise.race([closed.then(() => "cut"), Bun.sleep(500)])).toBeUndefined();
        send(1_001);
        expect([flood, (await Promise.race([closed, Bun.sleep(4000)]))?.code]).toEqual([flood, 1006]);
      }
    }, 20_000);

    /** A visitor who opened a WebSocket and reads nothing more. */
    const frozen = async (app: ShownApp, cookie: string) => {
      const visitor = connect(server.port as number, "127.0.0.1");
      closers.push(() => visitor.destroy());
      const headers = Object.entries({
        host: hostOf(app),
        origin: `https://${hostOf(app)}`,
        cookie,
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
      }).map(([k, v]) => `${k}: ${v}\r\n`);
      visitor.write(`GET /ws HTTP/1.1\r\n${headers.join("")}\r\n`);
      await new Promise<void>((resolve) => visitor.once("data", () => resolve()));
      visitor.pause();
    };
    /** An app that sends `messages` of 4 MB on each WebSocket: which of them were cut. */
    function pours(messages: number) {
      const open: { cut: boolean }[] = [];
      const running = Bun.serve<{ cut: boolean }>({
        port: 0,
        hostname: "127.0.0.1",
        fetch: (req, srv) => (srv.upgrade(req, { data: { cut: false } }) ? undefined : new Response("no")),
        websocket: {
          open(ws) {
            open.push(ws.data);
            for (let i = 0; i < messages; i++) ws.send(new Uint8Array(4_000_000));
          },
          message() {},
          close(ws) {
            ws.data.cut = true;
          },
          backpressureLimit: 64 * 1024 * 1024,
        },
      });
      closers.push(() => running.stop(true));
      return { port: running.port as number, open };
    }

    /** What they pour comes at the pace of one app's bytes a second. */
    const untilCut = async (open: { cut: boolean }[]) => {
      for (let i = 0; i < 400 && !open.some(({ cut }) => cut); i++) await Bun.sleep(20);
    };

    test("a visitor who stopped reading is cut at the first message lost", async () => {
      // Far more than the limit: the system's own buffers take a few of them first, how many depends on the machine.
      const app = pours(15);
      const shown = await w.show(app.port);
      await frozen(shown, await letIn(w.owner, shown));
      await untilCut(app.open);
      expect(app.open).toEqual([{ cut: true }]);
    }, 15_000);

    test("what waits for a person who doesn't read has one limit in all their apps, and it is theirs alone", async () => {
      // Three in each app stay under the app's own limit.
      const programs = [pours(4), pours(4), pours(4)];
      const [one, two, three] = [
        await w.show(programs[0]?.port as number),
        await w.show(programs[1]?.port as number),
        await w.show(programs[2]?.port as number),
      ] as const;
      const anas = await letIn(await member(), one);
      for (const app of [one, two, three]) {
        const mine = await letIn(w.owner, app);
        for (let i = 0; i < 3; i++) await frozen(app, mine);
      }
      const open = programs.flatMap((app) => app.open);
      expect(open).toHaveLength(9);
      await untilCut(open);
      expect(open.filter(({ cut }) => cut).length).toBeGreaterThan(0);
      // Someone who reads, in the same app, gets it all.
      const socket = dial(one, { origin: `https://${hostOf(one)}`, cookie: anas });
      for (let i = 0; i < 500 && socket.heard.length < 4; i++) await Bun.sleep(20);
      expect(socket.heard).toHaveLength(4);
      expect(socket.ws.readyState).toBe(WebSocket.OPEN);
    }, 25_000);

    test("30 openings a minute, and 40 at once for a person in all their apps", async () => {
      const { port, heard } = program();
      const apps = [await w.show(port), await w.show(program().port), await w.show(program().port)] as const;
      const cookies = await Promise.all(apps.map((app) => letIn(w.owner, app)));
      const open = async (i: number) => {
        const app = apps[i] as ShownApp;
        const socket = dial(app, { origin: `https://${hostOf(app)}`, cookie: cookies[i] as string });
        return { ...socket, isOpen: await socket.opened };
      };
      const twenty = (i: number) => Promise.all(Array.from({ length: 20 }, () => open(i)));
      const first = await twenty(0);
      expect([...first, ...(await twenty(1))].every((s) => s.isOpen)).toBe(true);
      expect((await open(2)).isOpen).toBe(false);
      const status = async () => {
        const headers = { origin: `https://${hostOf(apps[0])}`, cookie: cookies[0] as string, ...UPGRADE };
        return (await at(hostOf(apps[0]), "/ws", { headers })).status;
      };
      // Its 20 are open: the next aren't, and don't count as opened.
      for (let i = 0; i < 40; i++) expect(await status()).toBe(503);
      expect(heard).toHaveLength(20);
      first.pop()?.ws.close();
      await Bun.sleep(50);
      for (let i = 20; i < 30; i++) {
        const one = await open(0);
        expect(one.isOpen).toBe(true);
        one.ws.close();
        await one.closed;
        await Bun.sleep(20);
      }
      expect(await status()).toBe(429);
    }, 15_000);

    test("tries while the app's server restarts don't count: the first after it is back gets in", async () => {
      const { port, stop } = program();
      const app = await w.show(port);
      const headers = { origin: `https://${hostOf(app)}`, cookie: await letIn(w.owner, app) };
      await stop();
      for (let i = 0; i < 35; i++)
        expect((await at(hostOf(app), "/ws", { headers: { ...headers, ...UPGRADE } })).status).toBe(503);
      program(undefined, port);
      expect(await dial(app, headers).opened).toBe(true);
    }, 15_000);

    test("a try in vain may bring as many frames as an open one, so the tries have a limit too", async () => {
      // An answer cut before its WebSocket opens: more frames came with it than one may bring.
      const answer = Buffer.concat([
        Buffer.from("HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\n\r\n"),
        Buffer.alloc(41_000, Buffer.from([0x89, 0])),
      ]);
      const running = createServer((client) => {
        client.on("error", () => {});
        client.once("data", () => client.write(answer));
      });
      await new Promise<void>((resolve) => running.listen(0, "127.0.0.1", resolve));
      closers.push(() => running.close());
      const app = await w.show((running.address() as { port: number }).port);
      const headers = { origin: `https://${hostOf(app)}`, cookie: await letIn(w.owner, app), ...UPGRADE };
      const statuses = [];
      for (let i = 0; i < 125; i++) statuses.push((await at(hostOf(app), "/ws", { headers })).status);
      expect([statuses[0], statuses.indexOf(429), statuses.at(-1)]).toEqual([503, 120, 429]);
    }, 30_000);

    test("only from the app's own page, with its cookie, 20 at once", async () => {
      const { port, heard } = program();
      const app = await w.show(port);
      const cookie = await letIn(w.owner, app);
      const origin = `https://${hostOf(app)}`;
      const other = `https://${"b".repeat(26)}.${CONTENT_HOST}`;
      for (const headers of [
        { cookie },
        { cookie, origin: PAGE },
        { cookie, origin: other },
        { cookie, origin: "null" },
        { origin },
      ] as Record<string, string>[])
        expect(await dial(app, headers).opened).toBe(false);
      expect(heard).toHaveLength(0);
      const open = Array.from({ length: 20 }, () => dial(app, { origin, cookie }));
      expect(await Promise.all(open.map((s) => s.opened))).toEqual(Array(20).fill(true));
      expect(await dial(app, { origin, cookie }).opened).toBe(false);
      open[0]?.ws.close();
      await open[0]?.closed;
      await Bun.sleep(50);
      expect(await dial(app, { origin, cookie }).opened).toBe(true);
    });
  });

  test("two apps of one person: neither reaches the other, though the browser sends its cookie", async () => {
    const a = program();
    const b = program();
    const [mine, theirs] = [await w.show(a.port), await w.show(b.port)];
    const cookies = { mine: await letIn(w.owner, mine), theirs: await letIn(w.owner, theirs) };
    for (const [from, to, cookie, target] of [
      [theirs, mine, cookies.mine, a],
      [mine, theirs, cookies.theirs, b],
    ] as const) {
      const origin = `https://${hostOf(from)}`;
      for (const site of ["same-site", "cross-site"])
        for (const dest of ["empty", "iframe", "image", "script", "document", "serviceworker", "object"])
          for (const method of ["GET", "POST"]) {
            const headers = { origin, referer: `${origin}/`, cookie, "sec-fetch-site": site, "sec-fetch-dest": dest };
            const answer = await at(hostOf(to), "/delete", { method, headers });
            expect([dest, answer.status]).toEqual([dest, dest === "document" ? 303 : 403]);
            expect(answer.headers.get("access-control-allow-origin")).toBeNull();
          }
      const socket = { origin, cookie, connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13" };
      expect(
        (await at(hostOf(to), "/ws", { headers: { ...socket, "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" } }))
          .status,
      ).toBe(403);
      // One app's cookie says nothing at the other's name.
      expect((await at(hostOf(from), "/", { headers: { ...OWN, cookie } })).status).toBe(401);
      expect(target.heard).toHaveLength(0);
    }
  });

  test("a report takes an app's address, in any of its forms, and says whose it is to who reads it alone", async () => {
    const app = await w.show(3000);
    const report = (link: string) =>
      at(CONTENT_HOST, "/report", {
        method: "POST",
        headers: { origin: `https://${CONTENT_HOST}`, "content-type": "application/json" },
        body: JSON.stringify({ link, reason: "deceptive" }),
      });
    for (const link of [app.name, `${PAGE}/${app.name}`, ` https://${hostOf(app)}/deep?x=1`])
      expect((await report(link)).status).toBe(204);
    await t.drain();
    const sent = t.email.sent.filter((m) => m.to.includes("abuse@example.com"));
    expect(sent).toHaveLength(3);
    for (const words of [`${PAGE}/${app.name}`, app.id, w.org.orgId, w.org.agentId])
      expect(sent[0]?.text).toContain(words);
    // The form never says whether an app is there: one that never was is thanked too, and nobody is told.
    expect((await report(`${PAGE}/${"a".repeat(26)}`)).status).toBe(204);
    // Never what the app shows or where in it the visitor was.
    for (const words of [app.title, app.start, "/deep"]) expect(sent.map((m) => m.text).join()).not.toContain(words);
    // Ended by who shows it, it can still be reported. Ended by the operator, it is as one that never was.
    await endApp({ db: t.db }, app, "ended_by_agent");
    expect((await report(app.name)).status).toBe(204);
    expect((await operator({ link: app.name, ended: true, reason: "Terms 5: phishing" })).status).toBe(200);
    expect((await report(app.name)).status).toBe(204);
    await t.drain();
    expect(t.email.sent.filter((m) => m.to.includes("abuse@example.com"))).toHaveLength(4);
  });

  test("the operator finds and ends an app by any of its addresses, and undoes it", async () => {
    const { port } = program();
    const app = await w.show(port);
    const cookie = await letIn(w.owner, app);
    const opens = async () => (await at(hostOf(app), "/", { headers: { ...OWN, cookie } })).status;
    expect(await opens()).toBe(200);
    // Ids and nothing else: never its title or its command.
    const ids = { orgId: w.org.orgId, appId: app.id, agentId: w.org.agentId, createdAt: app.createdAt.toISOString() };
    const standing = { ...ids, ended: false, endedAt: null, reason: null, othersOpen: 0 };
    for (const link of [app.name, `${PAGE}/${app.name}`, `${PAGE}/${app.name}#x`, `https://${hostOf(app)}/deep?x=1`]) {
      const found = await operator(undefined, link);
      expect(found.status).toBe(200);
      expect(await found.json()).toEqual(standing);
    }
    for (const link of ["a".repeat(26), `${PAGE}/${app.name}x`, `https://${"a".repeat(26)}.${CONTENT_HOST}/`]) {
      expect((await operator(undefined, link)).status).toBe(404);
      expect((await operator({ link, ended: true, reason: "x" })).status).toBe(404);
    }
    const end = { link: `https://${hostOf(app)}/`, ended: true, reason: "Terms 5: phishing" };
    expect((await operator(end, undefined, READS)).status).toBe(403);
    expect((await operator({ ...end, reason: undefined })).status).toBe(400);
    expect(await opens()).toBe(200);

    w.asked.length = 0;
    const ended = { ...standing, ended: true, endedAt: expect.any(String), reason: end.reason };
    expect(await (await operator(end)).json()).toEqual(ended);
    expect(await (await operator(undefined, app.name)).json()).toEqual(ended);
    expect(after(await door(w.owner, app))).toBe("no");
    for (let i = 0; i < 100 && w.asked.length === 0; i++) await Bun.sleep(10);
    expect(w.asked).toMatchObject([{ op: "app.stop", app: app.id }]);

    expect(await (await operator({ link: app.name, ended: false })).json()).toEqual(standing);
    await letIn(w.owner, app);
    const audit = await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.targetType, "machine"));
    expect(audit.filter((a) => a.action.startsWith("app."))).toMatchObject([
      { orgId: w.org.orgId, actorType: "system", action: "app.ended_by_operator", details: { reason: end.reason } },
      { orgId: w.org.orgId, actorType: "system", action: "app.restored" },
    ]);
  });
});
