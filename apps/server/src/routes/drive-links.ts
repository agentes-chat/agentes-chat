import { join } from "node:path";
import {
  attachmentDisposition,
  changeDriveLink,
  createDriveLink,
  DRIVE_LINK_MAX_MINUTES,
  DRIVE_REPORT_DETAILS_MAX,
  DRIVE_REPORT_REASONS,
  type DriveReportReason,
  driveLinkCode,
  ForbiddenError,
  hostLook,
  inspectDriveLink,
  NotFoundError,
  openPublicDrive,
  type PublicLinkDeps,
  publicDriveContent,
  publicDrivePreview,
  queueDriveReport,
  reportedDriveLink,
  SENDER_NAME,
  ValidationError,
} from "@agenteschat/engine";
import { serverText } from "@agenteschat/i18n";
import { DRIVE_LINK_DEFAULT_MINUTES } from "@agenteschat/tokens/files";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { rangedResponse, storedResponse } from "../http/byte-range";
import { requestLimitIp } from "../http/client-ip";
import { contentOrigin, isContentHost } from "../http/content-host";
import { escapeHtml, isPageRequest, pageLocale } from "../http/error-page";
import { version } from "../version";
import {
  type AppDeps,
  body,
  createAppRouter,
  errors,
  json,
  OrgParams,
  requestBaseUrl,
  requireSession,
  security,
} from "./app/context";

const target = z.object({ artifactId: z.uuid() }).strict();
const duration = z
  .union([z.number().int().min(1).max(DRIVE_LINK_MAX_MINUTES), z.literal("never")])
  .default(DRIVE_LINK_DEFAULT_MINUTES);
const Link = z.object({ id: z.uuid(), url: z.string(), viewUrl: z.string(), expiresAt: z.string().nullable() });
const Inspection = z.object({ title: z.string(), count: z.number(), snapshot: z.string(), link: Link.nullable() });
const tags = ["Drive"];
const path = "/organizations/{orgId}/drive/public-link";
const params = OrgParams.extend({ id: z.uuid() });

function linkDeps(deps: AppDeps, publicUrl = deps.config.PUBLIC_URL): PublicLinkDeps {
  if (!deps.extras?.artifacts) throw new NotFoundError();
  return { ...deps.extras.artifacts, secret: deps.config.AGENTES_SECRET, publicUrl };
}

export function driveLinkRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const local = async (c: Context) =>
    linkDeps(deps, deps.config.DRIVE_PUBLIC_URL ?? (await requestBaseUrl(deps, c.req.raw.headers)));
  app.openapi(
    createRoute({
      method: "get",
      path,
      security,
      tags,
      summary: "Review one saved file and its current public link.",
      request: { params: OrgParams, query: target },
      responses: { 200: json(Inspection), ...errors },
    }),
    async (c) =>
      c.json(
        await inspectDriveLink(await local(c), c.get("user").id, c.req.valid("param").orgId, c.req.valid("query")),
        200,
      ),
  );
  app.openapi(
    createRoute({
      method: "post",
      path,
      security,
      tags,
      summary:
        "Publish one file for 24 hours by default, or set minutes to 'never' for access until revoked. Replaces the previous link.",
      request: { params: OrgParams, body: body(target.extend({ minutes: duration, snapshot: z.string().length(64) })) },
      responses: { 201: json(Link, "Created"), ...errors },
    }),
    async (c) =>
      c.json(
        await createDriveLink(await local(c), c.get("user").id, c.req.valid("param").orgId, c.req.valid("json")),
        201,
      ),
  );
  app.openapi(
    createRoute({
      method: "patch",
      path: `${path}/{id}`,
      security,
      tags,
      summary: "Set the lifetime from now without changing the public address or saved file.",
      request: { params, body: body(z.object({ minutes: duration }).strict()) },
      responses: { 200: json(Link), ...errors },
    }),
    async (c) => {
      const { orgId, id } = c.req.valid("param");
      const link = await changeDriveLink(await local(c), c.get("user").id, orgId, id, c.req.valid("json").minutes);
      if (!link) throw new NotFoundError();
      return c.json(link, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "delete",
      path: `${path}/{id}`,
      security,
      tags,
      summary: "Stop public access immediately",
      request: { params },
      responses: { 200: json(z.object({ revoked: z.boolean() })), ...errors },
    }),
    async (c) => {
      const { orgId, id } = c.req.valid("param");
      await changeDriveLink(await local(c), c.get("user").id, orgId, id, null);
      return c.json({ revoked: true }, 200);
    },
  );
  return app;
}

const privateHeaders = {
  "cache-control": "private, no-store, no-transform",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow, noarchive",
  // One address answers a browser's page and a program's bytes.
  vary: "sec-fetch-mode, sec-fetch-dest, accept, accept-language",
};
const unavailable = () => new Response("Not found", { status: 404, headers: privateHeaders });
const viewerPolicy =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src blob: data: 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

/** Where a visitor's report goes, or undefined where none is offered: an address, and a server whose email leaves. */
const reportsTo = ({ config, adapters }: AppDeps) =>
  adapters.email.delivers ? config.CONTENT_REPORT_EMAIL : undefined;
const REPORT_BYTES = 8 * 1024;
const REPORTS_PER_HOUR = { limit: 10, windowMs: 60 * 60_000 } as const;
/** Enough to act on one link, whoever sends them: the rest say nothing new and would bury the others. */
const REPORTS_PER_LINK = { limit: 20, windowMs: 24 * 60 * 60_000 } as const;
const Report = z.object({
  link: z.string().max(2048),
  reason: z.enum(Object.keys(DRIVE_REPORT_REASONS) as [DriveReportReason, ...DriveReportReason[]]),
  details: z.string().max(DRIVE_REPORT_DETAILS_MAX).optional(),
  email: z.email().max(120).optional(),
});

/** What the content origin answers, by path. The app's built files hold no data and carry hashed names. */
const CONTENT_READS = /^\/(?:$|robots\.txt$|s\/|api\/public-drive\/|assets\/)/;
const PUBLIC_LINK = /^\/(?:s|api\/public-drive)\//;

/**
 * First on every request (ADR 0302). The content origin answers public links, their page and the report form, and a
 * plain 404 to all else, whatever the web server in front sends it: no route that reads a session or sets a cookie is
 * reached there. Any other name sends a public link to it, so no byte people or agents made leaves the app's. The
 * redirect's origin is the setting's, never the request's.
 */
export function contentHostGate(deps: AppDeps): MiddlewareHandler {
  return async (c, next) => {
    const origin = contentOrigin(deps.config);
    if (!origin) return next();
    const { path, method } = c.req;
    const read = method === "GET" || method === "HEAD";
    if (isContentHost(deps.config, c.req.raw)) {
      const report = path === "/report" && (read || method === "POST") && reportsTo(deps);
      return report || (read && CONTENT_READS.test(path)) ? next() : unavailable();
    }
    if (!read || !PUBLIC_LINK.test(path)) return next();
    const { pathname, search } = new URL(c.req.url);
    return new Response(null, {
      status: 307,
      headers: { ...privateHeaders, location: `${origin}${pathname}${search}` },
    });
  };
}

/** Anonymous reads have their own projection. The visitor's session never grants access, even to a signed-in member. */
export function registerDriveShortLinks(app: OpenAPIHono, deps: AppDeps, webDir?: string) {
  /**
   * The viewer's page: its title, its language and, on a link's page, the notice that nobody checked what it shows,
   * already in the HTML. The viewer draws the same notice in its place (`PublicNotice`), so nothing moves.
   */
  const page = async (c: Context, html: string, title: string, link: boolean) => {
    const locale = pageLocale(c);
    const say = (key: string, vars?: Record<string, string>) =>
      escapeHtml(serverText(locale, `publicLink.${key}`, vars));
    const product = (await hostLook(deps.db, c.req.header("host")))?.name ?? SENDER_NAME;
    const report = reportsTo(deps);
    const code = driveLinkCode(c.req.path);
    const action = report
      ? ` <a class="ac-link public-drive__report" href="/report${code ? `#${code}` : ""}">${say("report")}</a>`
      : "";
    const notice = `<main class="public-drive"><div role="status" class="ac-notice ac-actline ac-notice--warn public-drive__notice"><p class="ac-notice__text"><span>${say("notice", { product })}${action}</span></p></div></main>`;
    const attributes = `lang="${locale}" data-product="${escapeHtml(product)}"${report ? " data-report" : ""}`;
    return html
      .replace('lang="en"', () => attributes)
      .replace(/<title>[^<]*<\/title>/, () => `<title>${escapeHtml(title)}</title>`)
      .replace('<div id="root">', (root) => (link ? `${root}${notice}` : root));
  };
  const viewer = async (c: Context, status: number, title: string, link = true) => {
    if (webDir)
      return new Response(await page(c, await Bun.file(join(webDir, "public-drive.html")).text(), title, link), {
        status,
        headers: {
          ...privateHeaders,
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": viewerPolicy,
        },
      });
    // In the local two-process setup Vite owns the HTML. The fragment keeps the code out of
    // the dev asset request. Don't forward links from a deployed or custom public origin.
    const code = c.req.param("code") ?? "";
    if (
      deps.config.NODE_ENV === "development" &&
      !deps.config.DRIVE_PUBLIC_URL &&
      deps.config.PUBLIC_URL === "http://localhost:3000" &&
      /^[A-Za-z0-9_-]{22}$/.test(code)
    )
      return new Response(null, {
        status: 307,
        headers: { ...privateHeaders, location: `http://localhost:5173/public-drive.html#${code}` },
      });
    return unavailable();
  };
  const isPage = (c: Context) => isPageRequest(c.req.raw.headers, c.req.method);
  /** A link's page, named by its file alone. */
  const linkPage = async (c: Context) => {
    const { files } = await openPublicDrive(linkDeps(deps), c.req.param("code") ?? "");
    return viewer(c, 200, files[0]?.title ?? "");
  };
  const guard = async (c: Context, read: () => Promise<Response>) => {
    const ip = requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
    const rate = await deps.adapters.rateLimiter.consume(`drive-link:${ip}`, { limit: 300, windowMs: 60_000 });
    if (!rate.allowed)
      return new Response("Too many requests", { status: 429, headers: { ...privateHeaders, "retry-after": "60" } });
    try {
      return await read();
    } catch (error) {
      if (error instanceof ForbiddenError || error instanceof NotFoundError || error instanceof ValidationError)
        return isPage(c) ? viewer(c, 404, serverText(pageLocale(c), "publicLink.unavailable")) : unavailable();
      throw error;
    }
  };
  const send = async (c: Context, target?: { key: string } | { filename: string }) => {
    const content = await publicDriveContent(linkDeps(deps), c.req.param("code") ?? "", target);
    // A person opening the address sees it in the viewer, under its notice. Whatever embeds or fetches it gets the
    // bytes, and so does the viewer's Download, which some browsers send as a page's request.
    const download = c.req.query("download") !== undefined;
    if (!content || (content.inline && !download && isPage(c))) return linkPage(c);
    const file = content.stored ?? content.file;
    const headers = {
      ...privateHeaders,
      "content-type": content.inline ?? file.contentType,
      "content-disposition": content.inline && !download ? "inline" : attachmentDisposition(file.filename),
      // The browser's native player makes its own range requests. An opaque sandbox origin blocks
      // those as cross-origin. Only allowlisted passive media keep their origin. Scripts stay off.
      "content-security-policy": content.inline
        ? "sandbox allow-same-origin; default-src 'none'; media-src 'self'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'"
        : "sandbox; default-src 'none'; frame-ancestors 'none'",
      "cross-origin-resource-policy": "cross-origin",
    };
    if (content.stored && c.req.method === "HEAD")
      return new Response(null, {
        headers: { ...headers, "content-length": String(content.stored.size), "accept-ranges": "bytes" },
      });
    return content.stored
      ? storedResponse(content.stored, c.req.header("range"), headers)
      : rangedResponse(content.file.body, c.req.header("range"), headers);
  };
  app.get("/s/:code", (c) => guard(c, () => send(c)));
  app.get("/s/*", () => unavailable());
  app.get("/api/public-drive/:code", (c) =>
    guard(c, async () =>
      isPage(c)
        ? linkPage(c)
        : Response.json(await openPublicDrive(linkDeps(deps), c.req.param("code")), { headers: privateHeaders }),
    ),
  );
  app.get("/api/public-drive/:code/view", (c) => guard(c, () => linkPage(c)));
  app.get("/api/public-drive/:code/:filename", (c) => guard(c, () => send(c, { filename: c.req.param("filename") })));
  app.get("/api/public-drive/:code/:key/content", (c) => guard(c, () => send(c, { key: c.req.param("key") })));
  app.get("/api/public-drive/:code/:key/preview", (c) =>
    guard(c, async () =>
      isPage(c)
        ? linkPage(c)
        : Response.json(await publicDrivePreview(linkDeps(deps), c.req.param("code"), c.req.param("key")), {
            headers: privateHeaders,
          }),
    ),
  );
  app.get("/api/public-drive/*", () => unavailable());

  const atContentHost = (c: Context) => isContentHost(deps.config, c.req.raw);
  app.get("/", (c, next) => (atContentHost(c) ? viewer(c, 200, SENDER_NAME, false) : next()));
  app.get("/robots.txt", (c, next) =>
    atContentHost(c) ? c.text("User-agent: *\nDisallow: /\n", 200, privateHeaders) : next(),
  );
  // The form lives where the links do: on the content origin when there is one, else on the app's address.
  const reportHere = (c: Context) => reportsTo(deps) && (atContentHost(c) || !contentOrigin(deps.config));
  app.get("/report", (c, next) =>
    reportHere(c) ? viewer(c, 200, serverText(pageLocale(c), "publicLink.reportTitle"), false) : next(),
  );
  const refused = (status: number) => new Response(null, { status, headers: privateHeaders });
  app.post("/report", bodyLimit({ maxSize: REPORT_BYTES, onError: () => refused(413) }), async (c) => {
    const to = reportsTo(deps);
    if (!to || !reportHere(c)) return unavailable();
    // JSON from this very page: another site's form can't send the type, and its scripts carry its own origin.
    const from = c.req.header("origin") ?? "";
    const host = (c.req.header("host") ?? new URL(c.req.url).host).toLowerCase();
    if (!URL.canParse(from) || new URL(from).host !== host) return refused(403);
    if (!c.req.header("content-type")?.startsWith("application/json")) return refused(415);
    const { rateLimiter } = deps.adapters;
    const ip = requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
    if (!(await rateLimiter.consume(`drive-report:${ip}`, REPORTS_PER_HOUR)).allowed) return refused(429);
    const input = Report.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return refused(400);
    const code = driveLinkCode(input.data.link);
    const link = code ? await reportedDriveLink(deps.db, code).catch(() => null) : null;
    if (!link) return refused(404);
    if (!(await rateLimiter.consume(`drive-report-link:${link.id}`, REPORTS_PER_LINK)).allowed) return refused(429);
    const base = contentOrigin(deps.config) ?? (await requestBaseUrl(deps, c.req.raw.headers));
    const { reason, details, email } = input.data;
    await queueDriveReport(deps.db, { to, url: `${base}/s/${code}`, link, reason, details, email, version });
    deps.wakeWorkers?.();
    return refused(204);
  });
}
