import { appLink, appsAreOn, liveAppNamed, NotFoundError } from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { sessionOf } from "../../auth";
import { APP_NAME, appPageOrigin } from "../../http/app-page";
import { mayOpen, SECRET_HASH, signPass, TICKET_MS } from "../../http/app-pass";
import { type AppDeps, createAppRouter, errors, security, signInFirst } from "./context";

/** Openings of one app by one person: each may wake its computer once. */
const OPENINGS = { limit: 60, windowMs: 3600_000 };

/**
 * The door to an agent's app (ADR 0344), on the address people are signed in at: it checks who may open the app and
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
      const session = await sessionOf(deps.auth, c.req.raw.headers);
      const shown = await liveAppNamed(deps.db, name);
      const userId = c.get("user").id;
      if (!session || !shown || !(await mayOpen(deps.db, userId, shown))) return back("no");
      const opening = await deps.adapters.rateLimiter.consume(`app-open:${shown.id}:${userId}`, OPENINGS);
      if (!opening.allowed) return back("busy");
      // Only a trip from our own page counts as a person's: a window an app opened can come here again and again, and
      // would keep the computer awake.
      if (c.req.header("referer") === `${appPageOrigin()}/`)
        void deps.extras?.sandbox?.machines?.hub.wake?.(shown.machineId, "view").catch(() => {});
      return back(
        signPass(deps.config.AGENTES_SECRET, {
          kind: "ticket",
          appId: shown.id,
          name,
          userId,
          sessionId: session.session.id,
          hash: c.req.valid("query").h,
          id: crypto.randomUUID(),
          until: Date.now() + TICKET_MS,
        }),
      );
    },
  );
  return app;
}
