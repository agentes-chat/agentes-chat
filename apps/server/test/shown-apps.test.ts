import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { schema } from "@agenteschat/db";
import { setShownApps } from "@agenteschat/engine";
import { appsHost } from "../src/http/content-host";
import { createLogger } from "../src/logger";
import { startWorkers } from "../src/workers";
import { appWorld } from "./app-world";
import { createTestServer, joinByInvitation, listen, type TestServer } from "./harness";

describe("where apps may answer", () => {
  const PUBLIC_URL = "https://chat.example.com";
  const at = (DRIVE_PUBLIC_URL?: string, more: object = {}, hosts: string[] = []) =>
    appsHost({ PUBLIC_URL, DRIVE_PUBLIC_URL, ...more } as Parameters<typeof appsHost>[0], hosts);

  test("on https, under a domain on another site than every address of the app", () => {
    expect(at("https://files.example.net")).toEqual({ host: "files.example.net" });
    expect(at("https://files.example.net:8443")).toEqual({ host: "files.example.net:8443" });
    // On the public suffix list itself, as a site of its own: its names are sites too.
    expect(at("https://github.io")).toEqual({ host: "github.io" });
  });

  test("nowhere else, and it says why", () => {
    const why = (...args: Parameters<typeof at>) => (at(...args) as { why?: string }).why;
    expect(why()).toContain("not set");
    expect(why(PUBLIC_URL)).toContain("not set, or is an address of the app");
    expect(why("http://files.example.net")).toContain("DRIVE_PUBLIC_URL is not https");
    expect(why("https://files.example.net", { PUBLIC_URL: "http://chat.example.com" })).toContain("PUBLIC_URL is not");
    expect(why("https://files.example.com")).toContain("chat.example.com");
    expect(why("https://example.com")).toContain("chat.example.com");
    expect(why("https://files.chat.example.com")).toContain("chat.example.com");
    expect(why("https://files.example.net", { EXTRA_TRUSTED_ORIGINS: ["https://team.example.net"] })).toContain(
      "team.example.net",
    );
    expect(why("https://files.example.net", {}, ["chat.example.net"])).toContain("chat.example.net");
    for (const lan of ["https://files.local", "https://192.0.2.7", "https://files"])
      expect(why(lan)).toContain("not a public domain");
  });
});

test("a shutdown never turns apps off: what still runs meanwhile would end every one of them for good", async () => {
  const start = await Bun.file(`${import.meta.dir}/../src/start.ts`).text();
  const [boot, shutdown] = start.split("const shutdown = async");
  expect(boot).toContain("setShownApps(null)");
  expect(shutdown).toContain("process.exit(0)");
  expect(shutdown).not.toContain("setShownApps(");
});

describe("with a computer on real sockets", () => {
  let t: TestServer;
  let server: ReturnType<typeof listen>;
  const closers: (() => unknown)[] = [];
  beforeEach(async () => {
    t = await createTestServer({ env: { ALLOW_SIGNUP: "true", DRIVE_PUBLIC_URL: "https://files.example.net" } });
    server = listen(t);
  });
  afterEach(async () => {
    setShownApps(null);
    for (const close of closers.splice(0)) close();
    await Promise.race([server.stop(true), Bun.sleep(500)]);
    await t.close();
  });

  test("the whole road: a request and its answer, a slow visitor's big one included, and the person in front of it", async () => {
    const { asked, show } = await appWorld(t, server.port as number, closers);
    const big = new Uint8Array(24 * 1024 * 1024).fill(7);
    const program = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (req) =>
        new URL(req.url).pathname === "/big" ? new Response(big) : new Response(`${req.method} ${await req.text()}`),
    });
    closers.push(() => program.stop(true));
    const app = await show(program.port as number);
    const { appRoad, shownApps } = t.engine;
    const [person] = await t.db.select().from(schema.users);
    expect(await shownApps.inFront(app.id, person?.id as string)).toBe("ready");

    const form = await appRoad.fetch(app, "/", { method: "POST", body: "month=3", headers: new Headers() });
    expect(await form.text()).toBe("POST month=3");

    // The computer is told to stop reading while the visitor is slow: nothing piles up past the socket's limit.
    const answer = await appRoad.fetch(app, "/big", { headers: new Headers() });
    let size = 0;
    for await (const chunk of answer.body as ReadableStream<Uint8Array>) {
      if (size === 0) await Bun.sleep(300);
      size += chunk.byteLength;
    }
    expect(size).toBe(big.byteLength);
    expect(asked.filter((r) => r.op === "app.dial").length).toBeGreaterThan(0);
  }, 20_000);

  test("the app is in what its agent keeps running, and Stop there ends it, for who may", async () => {
    const { owner, org, api, asked, show } = await appWorld(t, server.port as number, closers);
    const app = await show(3000);
    const holds = `/agents/${org.agentId}/holds`;
    expect(await (await api(holds)).json()).toMatchObject({
      holds: [{ id: app.id, what: "Sales board", kind: "program", until: expect.any(String) }],
      canStop: true,
    });
    const ana = await joinByInvitation(t, owner, org.orgId, "ana@example.com", { role: "member" });
    const hers = `/api/app/organizations/${org.orgId}${holds}/${app.id}`;
    expect((await ana(hers, { method: "DELETE" })).status).toBe(403);
    expect((await api(`${holds}/${app.id}`, { method: "DELETE" })).status).toBe(204);
    expect(asked.filter((r) => r.op === "app.stop")).toMatchObject([{ app: app.id }]);
    expect(await (await api(holds)).json()).toMatchObject({ holds: [] });
    expect((await api(`${holds}/${app.id}`, { method: "DELETE" })).status).toBe(404);
  });

  test("the workers end what isn't live any more", async () => {
    const { asked, show } = await appWorld(t, server.port as number, closers);
    const app = await show(3000);
    await t.db.update(schema.shownApps).set({ lastOpenedAt: new Date(Date.now() - 8 * 24 * 3600_000) });
    const workers = startWorkers({
      db: t.db,
      handlers: {},
      pubsub: t.adapters.pubsub,
      machines: t.engine.machineHub,
      builtInDatabase: true,
      log: createLogger("error"),
    });
    const row = async () => (await t.db.select().from(schema.shownApps))[0];
    for (let i = 0; i < 100 && !(await row())?.programEnded; i++) await Bun.sleep(50);
    workers.stop();
    await Bun.sleep(200);
    expect(await row()).toMatchObject({ endReason: "unopened", programEnded: true });
    expect(asked.filter((r) => r.op === "app.stop")).toMatchObject([{ app: app.id }]);
  }, 20_000);
});
