import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  type ConnectorDeps,
  connectorListing,
  createApiKeyConnection,
  createNativeConnectorToolSource,
  screenTexts,
  type ToolContext,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { runContext } from "./mail-fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const TOKEN = "zplnt-fake-fixture-token";
const P = "67b5f617d7da8ced1a3912e1";
const S = "67b5fa8c7edc6d1d4f20f2d0";
const PICTURE = "https://img.zeplin.io/p/screens/login.png?w=1024";
/** A PNG's first bytes: enough for the picture check. */
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

const VERSION = {
  id: "v1",
  created: 1761743431,
  creator: { id: "u2", username: "thais" },
  source: "sketch",
  width: 390,
  height: 812,
  density_scale: 4,
  background_color: { r: 234, g: 249, b: 255, a: 1 },
  thumbnails: { large: PICTURE },
  links: [{ destination: { name: "Home", id: "s2" } }],
  layers: [
    {
      type: "group",
      name: "Login",
      layers: [
        {
          type: "text",
          name: "Entrar",
          content: "Entrar",
          rect: { width: 120, height: 24, absolute: { x: 135, y: 700 } },
          text_styles: [
            {
              range: { location: 0, length: 6 },
              style: {
                postscript_name: "NunitoSans-Bold",
                font_size: 16,
                font_weight: 700,
                line_height: 24,
                color: { r: 255, g: 255, b: 255, a: 1 },
              },
            },
          ],
        },
        { type: "shape", name: "Botão", component_name: "Button/Primary" },
      ],
    },
  ],
};

/** Zeplin's API, in memory: each call's method, path and body, and its answer. */
function fakeZeplin(answers: Record<string, (body: unknown) => Response | unknown> = {}) {
  const calls: { method: string; path: string; query: string; body: unknown }[] = [];
  const http = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    // Zeplin's thumbnails redirect to the signed CDN copy, as the real ones do.
    if (url.host === "img.zeplin.io") {
      calls.push({ method, path: url.href, query: "", body });
      const to = url.searchParams.get("to") ?? "https://public-cdn.zeplin.dev/screens/login.png";
      return new Response(null, { status: 302, headers: { location: to } });
    }
    if (url.host === "public-cdn.zeplin.dev") {
      calls.push({ method, path: url.href, query: "", body });
      return new Response(PNG, { headers: { "content-type": "image/png" } });
    }
    const path = url.pathname.replace(/^\/v1/, "");
    calls.push({ method, path, query: url.search, body });
    if (new Headers(init?.headers).get("authorization") !== `Bearer ${TOKEN}`) {
      return Response.json({ message: "Invalid token" }, { status: 401 });
    }
    const answer = answers[`${method} ${path}`];
    if (answer) {
      const out = answer(body);
      return out instanceof Response ? out : Response.json(out);
    }
    if (path === "/users/me") return Response.json({ id: "u1", username: "analistas" });
    if (path === "/projects") {
      return Response.json([
        {
          id: P,
          name: "Ceturb",
          platform: "android",
          organization: { id: "o1", name: "UpCities" },
          number_of_screens: 81,
          updated: 1775154746,
        },
      ]);
    }
    if (path === `/projects/${P}/screens`) {
      return Response.json([
        {
          id: S,
          name: "Ceturb_Login",
          section: { id: "sec1" },
          number_of_notes: 1,
          image: { width: 390, height: 812 },
        },
      ]);
    }
    if (path === `/projects/${P}/screens/${S}`) return Response.json({ id: S, name: "Ceturb_Login", tags: ["login"] });
    if (path === `/projects/${P}/screens/${S}/versions/latest`) return Response.json(VERSION);
    if (path === `/projects/${P}/screens/${S}/notes` && method === "GET") {
      return Response.json([
        {
          id: "n1",
          order: "1",
          status: "open",
          position: { x: 0.5, y: 0.1 },
          comments: [{ id: "c1", content: "colocar logo aqui?", author: { username: "jamacedo" }, updated: 1 }],
        },
      ]);
    }
    if (path === `/projects/${P}/screens/${S}/notes` && method === "POST") return Response.json({ id: "n2" });
    if (path === `/projects/${P}/screens/${S}/notes/n1/comments`) return Response.json({ id: "c2" });
    if (path === `/projects/${P}/design_tokens`) return Response.json({ colors: { brand: { value: "#139A7E" } } });
    return Response.json({ message: "Not found" }, { status: 404 });
  }) as typeof fetch;
  return { http, calls };
}

function deps(http: typeof fetch): ConnectorDeps {
  return {
    db: f.db,
    keyWrappers: [f.keyWrapper],
    publicUrl: "https://chat.example.com",
    http,
    resolveHost: async () => ["93.184.216.34"],
  };
}

async function world(http: typeof fetch) {
  f = await setup({
    toolSources: [{ name: "native", tools: (ctx) => createNativeConnectorToolSource(deps(http)).tools(ctx) }],
  });
  return runContext(f);
}

async function call(ctx: ToolContext, name: string, input: Record<string, unknown>) {
  const r = await f.tools?.invoke(ctx, { toolUseId: `tu_${Math.random()}`, name, input });
  if (r?.type !== "result") throw new Error(`expected a result, got ${r?.type}`);
  return r.output;
}

test("a personal access token connects Zeplin as @its_user; a wrong one is refused", async () => {
  const z = fakeZeplin();
  await world(z.http);
  const row = await createApiKeyConnection(deps(z.http), f.owner.id, f.org.id, { connector: "zeplin", apiKey: TOKEN });
  expect(row).toMatchObject({ accountLabel: "@analistas", accountId: "u1" });
  await expect(
    createApiKeyConnection(deps(z.http), f.owner.id, f.org.id, { connector: "zeplin", apiKey: "zplnt-wrong" }),
  ).rejects.toThrow("Zeplin refused the token");
  // In the store: ours, by key only, with its mark.
  expect(connectorListing({ oauthApps: {} }).find((e) => e.id === "zeplin")).toMatchObject({
    kind: "catalog",
    auth: ["api_key"],
    available: true,
    iconUrl: "/connectors/zeplin.svg",
  });
});

test("the reads: projects, a project's screens, a screen as its picture and texts, notes and tokens", async () => {
  const z = fakeZeplin();
  const ctx = await world(z.http);
  await createApiKeyConnection(deps(z.http), f.owner.id, f.org.id, { connector: "zeplin", apiKey: TOKEN });

  const projects = JSON.parse((await call(ctx, "zeplin_list_projects", {})).content);
  expect(projects).toEqual([
    {
      id: P,
      name: "Ceturb",
      platform: "android",
      organization: "UpCities",
      screens: 81,
      components: null,
      styleguide_id: null,
      updated: "2026-04-02T18:32:26.000Z",
    },
  ]);
  expect(z.calls.find((c) => c.path === "/projects")?.query).toBe("?status=active&limit=10&offset=0");

  await call(ctx, "zeplin_list_screens", { project_id: P, section_id: "sec1", limit: 5 });
  expect(z.calls.find((c) => c.path === `/projects/${P}/screens`)?.query).toBe("?section_id=sec1&limit=5&offset=0");

  const screen = await call(ctx, "zeplin_get_screen", { project_id: P, screen_id: S });
  const facts = JSON.parse(screen.content);
  expect(facts).toMatchObject({
    name: "Ceturb_Login",
    tags: ["login"],
    width: 390,
    height: 812,
    background: "#EAF9FF",
    version: { id: "v1", by: "thais" },
    texts: [
      { text: "Entrar", font: "NunitoSans-Bold", size: 16, weight: 700, line_height: 24, color: "#FFFFFF", x: 135 },
    ],
    components: ["Button/Primary"],
    links: ["Home"],
  });
  expect(screen.images).toEqual([{ mediaType: "image/png", data: Buffer.from(PNG).toString("base64") }]);
  // Without the picture, nothing is fetched from Zeplin's CDN.
  const before = z.calls.length;
  expect(
    (await call(ctx, "zeplin_get_screen", { project_id: P, screen_id: S, picture: false })).images,
  ).toBeUndefined();
  expect(z.calls.slice(before).some((c) => c.path.startsWith("https://img.zeplin.io"))).toBe(false);

  // People's words: the gateway hands them to the model as outside data.
  const listed = (await call(ctx, "zeplin_list_notes", { project_id: P, screen_id: S })).content;
  expect(listed).toStartWith('<external_data source="zeplin_list_notes">\n');
  const notes = JSON.parse(listed.replace(/^<external_data[^>]*>\n/, "").replace(/\n<\/external_data>$/, ""));
  expect(notes).toEqual([
    {
      id: "n1",
      number: "1",
      status: "open",
      x: 0.5,
      y: 0.1,
      comments: [{ by: "jamacedo", text: "colocar logo aqui?", at: "1970-01-01T00:00:01.000Z" }],
    },
  ]);

  expect(JSON.parse((await call(ctx, "zeplin_get_design_tokens", { project_id: P })).content)).toEqual({
    colors: { brand: { value: "#139A7E" } },
  });
  const both = await call(ctx, "zeplin_get_design_tokens", { project_id: P, styleguide_id: "sg1" });
  expect(both).toMatchObject({ isError: true, content: "Give project_id or styleguide_id, one of them." });
  // An id is an id: nothing else reaches the path.
  const odd = await call(ctx, "zeplin_list_screens", { project_id: "../users/me" });
  expect(odd).toMatchObject({ isError: true, content: "project_id must be a Zeplin id." });
});

test("a screen's picture comes only from Zeplin's own hosts", async () => {
  const z = fakeZeplin({
    [`GET /projects/${P}/screens/${S}/versions/latest`]: () => ({
      ...VERSION,
      thumbnails: { large: "https://evil.example.com/x.png" },
    }),
  });
  const ctx = await world(z.http);
  await createApiKeyConnection(deps(z.http), f.owner.id, f.org.id, { connector: "zeplin", apiKey: TOKEN });
  const screen = await call(ctx, "zeplin_get_screen", { project_id: P, screen_id: S });
  expect(screen.images).toBeUndefined();
  expect(JSON.parse(screen.content).picture).toBe("Zeplin gave no picture of this screen.");
  expect(z.calls.some((c) => c.path.includes("evil.example.com"))).toBe(false);
  await f.close();

  // A redirect that leaves Zeplin's hosts is not followed.
  const away = `https://img.zeplin.io/p/x.png?to=${encodeURIComponent("https://evil.example.com/x.png")}`;
  const bent = fakeZeplin({
    [`GET /projects/${P}/screens/${S}/versions/latest`]: () => ({ ...VERSION, thumbnails: { large: away } }),
  });
  const again = await world(bent.http);
  await createApiKeyConnection(deps(bent.http), f.owner.id, f.org.id, { connector: "zeplin", apiKey: TOKEN });
  const shown = await call(again, "zeplin_get_screen", { project_id: P, screen_id: S });
  expect(shown.images).toBeUndefined();
  expect(JSON.parse(shown.content).picture).toBe("Zeplin's picture of this screen didn't load.");
  expect(bent.calls.some((c) => c.path.startsWith("https://evil.example.com"))).toBe(false);
});

test("the writes: a note pinned on a screen and an answer to one", async () => {
  const z = fakeZeplin();
  const ctx = await world(z.http);
  await createApiKeyConnection(deps(z.http), f.owner.id, f.org.id, { connector: "zeplin", apiKey: TOKEN });
  const note = await call(ctx, "zeplin_create_note", {
    project_id: P,
    screen_id: S,
    text: "O botão está fora da grade de 8 pt.",
    x: 0.5,
    y: 0.9,
  });
  expect(note.content).toBe("Note left (n2).");
  expect(z.calls.find((c) => c.method === "POST")?.body).toEqual({
    content: "O botão está fora da grade de 8 pt.",
    position: { x: 0.5, y: 0.9 },
    color: "yellow",
  });
  // Off the screen is refused before Zeplin hears of it.
  const off = await call(ctx, "zeplin_create_note", { project_id: P, screen_id: S, text: "x", x: 0.5, y: 1.4 });
  expect(off).toMatchObject({ isError: true });
  expect(z.calls.filter((c) => c.method === "POST")).toHaveLength(1);
  const comment = await call(ctx, "zeplin_add_comment", { project_id: P, screen_id: S, note_id: "n1", text: "Sim." });
  expect(comment.content).toBe("Comment added (c2).");
});

test("Zeplin's refusals in words: a revoked token marks it to reconnect, a limit says when", async () => {
  const busy = fakeZeplin({
    "GET /projects": () =>
      new Response(JSON.stringify({ message: "Too many requests" }), {
        status: 429,
        headers: { "retry-after": "30" },
      }),
  });
  const ctx = await world(busy.http);
  const row = await createApiKeyConnection(deps(busy.http), f.owner.id, f.org.id, {
    connector: "zeplin",
    apiKey: TOKEN,
  });
  const limited = await call(ctx, "zeplin_list_projects", {});
  expect(limited).toMatchObject({ isError: true, data: { code: "connector.rate_limited" } });
  expect(limited.content).toContain("Nothing was read.");
  await f.close();

  const revoked = fakeZeplin({
    "GET /projects": () => Response.json({ message: "Invalid token" }, { status: 401 }),
  });
  const again = await world(revoked.http);
  const conn = await createApiKeyConnection(deps(revoked.http), f.owner.id, f.org.id, {
    connector: "zeplin",
    apiKey: TOKEN,
  });
  const out = await call(again, "zeplin_list_projects", {});
  expect(out).toMatchObject({ isError: true, data: { code: "connector.needs_reconnect" } });
  const [stored] = await f.db
    .select({ status: schema.connectorConnections.status })
    .from(schema.connectorConnections)
    .where(eq(schema.connectorConnections.id, conn.id));
  expect(stored?.status).toBe("needs_reconnect");
  expect(row.id).not.toBe(conn.id);
});

test("screenTexts: every text of the tree, in order, its first style", () => {
  expect(
    screenTexts([
      { type: "text", content: "A", text_styles: [{ style: { font_family: "Inter", font_size: 12 } }] },
      { type: "group", layers: [{ type: "text", content: "B", text_styles: [{}, {}] }] },
      { type: "text", content: "" },
    ]),
  ).toEqual([
    { text: "A", font: "Inter", size: 12, weight: null, line_height: null, color: null },
    { text: "B", font: null, size: null, weight: null, line_height: null, color: null, styles: 2 },
  ]);
});
