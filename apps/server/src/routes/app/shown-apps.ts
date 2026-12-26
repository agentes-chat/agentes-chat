import { appLink, appsAreOn, liveAppNamed, NotFoundError, type ShownApp } from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { sessionOf } from "../../auth";
import { APP_NAME, appPageOrigin } from "../../http/app-page";
import { mayOpen, SECRET_HASH, signPass, TICKET_MS } from "../../http/app-pass";
import { type AppDeps, createAppRouter, errors, security, signInFirst } from "./context";

/**
 * Openings of one app by one person. Those that don't come from our page count apart: a window another app opened can
 * come here again and again, and would use up this one's.
 */
const OPENINGS = { limit: 60, windowMs: 3600_000 };

/**
 * The session of this browser that may open the app: the account in use, else another one signed in on it (ADR 0183),
 * which stays where it is. A link in one account's conversation opens whichever of them the browser is on.
 */
async function openerOf({ auth, db }: AppDeps, headers: Headers, app: ShownApp) {
  const current = await sessionOf(auth, headers);
  if (current && (await mayOpen(db, current.user.id, app))) return current;
  for (const other of await auth.api.listDeviceSessions({ headers }))
    if (await mayOpen(db, other.user.id, app)) return other;
  return null;
}

/**
 * The door to an agent's app (ADR 0345), on the address people are signed in at: it checks who may open the app and
 * sends them back to the page that holds it, with a ticket after the "#", which no server or log in between sees. Every
 * refusal is the same answer.
 */
export function shownAppRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  const path = "/shown-apps/{name}/open";
  // Before anything answers, a sign-in included: a window an app opened here is let go of by whoever opened it.
  app.use("/shown-apps/:name/open", async (c, next) => {
    c.header("cross-origin-opener-policy", "same-origin");
    c.header("cache-control", "no-store");
    await next();
  });
  app.use("/shown-apps/:name/open", async (c, next) => {
    const name = c.req.param("name");
    if (!appsAreOn() || !APP_NAME.test(name)) throw new NotFoundError();
    // Without these headers the app's own name can't tell its page's requests from another site's.
    if (!c.req.header("sec-fetch-site")) return c.redirect(`${appLink({ name })}#old`, 302);
    return next();
  });
  app.use("/shown-apps/:name/open", signInFirst(deps.auth));
  app.openapi(
    createRoute({
      method: "get",
      path,
      security,
      tags: ["Apps"],
      summary: "Open an agent's app: back to its page, with a ticket for whoever reads its conversation.",
      request: {
        params: z.object({ name: z.string().regex(APP_NAME) }),
        query: z.object({ h: z.string().regex(SECRET_HASH) }),
      },
      responses: { 302: { description: "Back to the app's page" }, ...errors },
    }),
    async (c) => {
      const { name } = c.req.valid("param");
      const back = (after: string) => c.redirect(`${appLink({ name })}#${after}`, 302);
      const shown = await liveAppNamed(deps.db, name);
      const opener = shown && (await openerOf(deps, c.req.raw.headers, shown));
      if (!opener) return back("no");
      const userId = opener.user.id;
      const from = c.req.header("referer") === `${appPageOrigin()}/` ? "page" : "elsewhere";
      const opening = await deps.adapters.rateLimiter.consume(`app-open:${from}:${shown.id}:${userId}`, OPENINGS);
      if (!opening.allowed) return back("busy");
      return back(
        signPass(deps.config.AGENTES_SECRET, {
          kind: "ticket",
          appId: shown.id,
          name,
          userId,
          sessionId: opener.session.id,
          hash: c.req.valid("query").h,
          id: crypto.randomUUID(),
          until: Date.now() + TICKET_MS,
        }),
      );
    },
  );
  return app;
}
