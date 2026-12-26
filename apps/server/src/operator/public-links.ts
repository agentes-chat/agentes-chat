import {
  findPublicLink,
  findShownApp,
  setPublicLinkEnded,
  setShownAppEnded,
  shownAppIn,
  stopCall,
} from "@agenteschat/engine";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { apiError, errorResponse } from "../http/errors";
import { body, iso, json } from "../routes/app/context";
import type { OperatorDeps } from "./app";
import { word } from "./lookups";

const tags = ["Operator"];
const errors = {
  400: errorResponse("Invalid request"),
  401: errorResponse("Missing or wrong token"),
  404: errorResponse("No such public link or app"),
};

const Link = word().openapi({
  description:
    "The link's code, any of its addresses whole, or its file's id: the link that file has now, when the one reported was replaced. Or an agent's app: its name, the address of the page that holds it or the app's own. Of an app that ended by itself, the same program shown again since (the same command, folder and port), if any.",
});

const PublicLink = z
  .object({
    orgId: z.uuid(),
    linkId: z.uuid(),
    artifactId: z.uuid().openapi({ description: "The file. Never its name." }),
    createdByUserId: z.string().openapi({ description: "Who made it, or approved an agent's request for it." }),
    createdAt: z.string(),
    ended: z.boolean(),
    endedAt: z.string().nullable(),
    reason: z.string().nullable(),
  })
  .openapi("OperatorPublicLink");

const ShownApp = z
  .object({
    orgId: z.uuid(),
    appId: z.uuid().openapi({ description: "The app. Never its title or its command." }),
    agentId: z.uuid().openapi({ description: "The agent that runs it." }),
    createdAt: z.string(),
    ended: z.boolean().openapi({ description: "By the operator. An app also ends by itself, which this doesn't say." }),
    endedAt: z.string().nullable(),
    reason: z.string().nullable(),
    othersOpen: z.number().int().openapi({
      description:
        "How many other apps of that agent people can open now. One of them may be the same program, moved to another port or run by another command: a hold on the agent ends them all.",
    }),
  })
  .openapi("OperatorShownApp");

const Ended = z.union([PublicLink, ShownApp]);

const endedJson = <T extends { createdAt: Date; endedAt: Date | null }>(l: T) => ({
  ...l,
  createdAt: l.createdAt.toISOString(),
  ended: l.endedAt !== null,
  endedAt: iso(l.endedAt),
});

export function registerOperatorPublicLinks(api: OpenAPIHono, { db, hub, pubsub }: OperatorDeps) {
  api.openapi(
    createRoute({
      method: "get",
      path: "/public-links",
      tags,
      summary: "Whose public link, or agent's app, this is",
      description:
        "From a public link of a Drive file, as a report gives it, to the ids of its workspace, file and author. An expired link answers until a cleanup a few hours later. One that was revoked or replaced is a 404. From an address of an app an agent shows, to the ids of its workspace, agent and app, ended or not.",
      request: { query: z.object({ link: Link }) },
      responses: { 200: json(Ended), ...errors },
    }),
    async (c) => {
      const { link } = c.req.valid("query");
      const name = shownAppIn(link);
      const row = (name && (await findShownApp(db, name))) || (await findPublicLink(db, link));
      return row ? c.json(endedJson(row), 200) : apiError(c, 404, "not_found", "No such public link or app");
    },
  );

  api.openapi(
    createRoute({
      method: "put",
      path: "/public-links",
      tags,
      summary: "End one public link or one agent's app, or undo that",
      description:
        "Ended, all its addresses answer as a link that doesn't exist, from the next request on, and its file can't get another one, by a person or an agent. Whoever may share the file reads the reason as it is written, on agentes.chat Cloud followed by how to contest it, so name the Terms section it rests on. The change goes into the workspace's audit log with the reason. `ended: false` undoes it: the link works again if it hasn't expired. A copy of the file is another file. Setting what is already set tells nobody again. An agent's app: its address lets nobody in from then on, whoever has it open is cut off within 30 seconds, and its computer is told to stop the program. Its agent can show no app, that one or another, until this is undone, and reads the reason as it is written, to pass on; the ones they show already stay (`othersOpen`), and it can't be duplicated. A new agent made by hand isn't stopped, nor one duplicated before: that takes a hold on the workspace. Undone, the app opens again at the same address, unless it had ended by itself or nobody opened it for 7 days.",
      request: {
        body: body(
          z
            .object({
              link: Link,
              ended: z.boolean(),
              reason: z.string().trim().min(1).max(64).optional().openapi({
                description: "Required to end it. Shown to the workspace either way.",
              }),
            })
            .refine((v) => !v.ended || v.reason, { path: ["reason"], message: "Say why the link ends" }),
        ),
      },
      responses: { 200: json(Ended), ...errors },
    }),
    async (c) => {
      const { link, ended, reason } = c.req.valid("json");
      const name = shownAppIn(link);
      const change = ended ? { ended, reason: reason as string } : { ended, reason: reason ?? null };
      const deps = { db, ...(pubsub ? { pubsub } : {}), ...(hub ? { call: stopCall(hub) } : {}) };
      const row =
        (name && (await setShownAppEnded(deps, name, change))) || (await setPublicLinkEnded(db, link, change));
      return row ? c.json(endedJson(row), 200) : apiError(c, 404, "not_found", "No such public link or app");
    },
  );
}
