import type { KeyWrapper, PubSub } from "@agenteschat/adapters";
import { and, type Database, eq, isNull, schema } from "@agenteschat/db";
import type { AiStatusDeps } from "../ai-status";
import { REQUEST_APPROVAL_TOOL } from "../approval-requests";
import { type ApprovalView, decideApproval, getApproval } from "../approvals";
import type { AppPrincipal } from "../apps/grants";
import type { ArtifactDeps } from "../artifacts";
import { canTalkTo, speakerFor } from "../audience";
import { recordAudit } from "../audit";
import { cancelRun } from "../cancel";
import { sealSecret } from "../crypto";
import { openPersonAgentDm, personAgentDmKey } from "../dms";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { appWordsMeta } from "../message-origin";
import { postPersonMessage } from "../messages";
import { assertPublicHttpsUrl, type ResolveHost } from "../net-guard";
import { isRightHand, RIGHT_HAND_DEFAULTS } from "../right-hand";
import { lodiFor } from "../right-hand-proactive";
import { isTerminal } from "../runs";
import { queuePockonWaiting } from "./job";
import { pockonLooks } from "./look";

/**
 * A person's Pockon in a workspace (ADR 0341): a pocket gadget whose plugin talks to the agents the person may talk
 * to, each in the person's own DM. It is one more app of the person's (ADR 0119): their OAuth grant says who asks.
 */

/** What Pockon takes in one answer or event, in bytes. */
export const POCKON_MAX_BYTES = 4096;
export const POCKON_LIMITS = { text: 2_000, approvalBody: 1200, agents: 24, eventsUrl: 2048 } as const;

type PostDeps = Parameters<typeof postPersonMessage>[0];

export interface PockonDeps extends PostDeps {
  db: Database;
  pubsub: PubSub;
  keyWrappers: KeyWrapper[];
  resolveHost?: ResolveHost;
  /** Where choice cards are read and answered. */
  artifacts?: ArtifactDeps;
  memory?: Parameters<typeof decideApproval>[0]["memory"];
  gateway?: AiStatusDeps["gateway"];
  wake?: () => void;
}

export interface PockonGadget {
  id: string;
  name: string;
}

export const pockonSecretAad = (orgId: string, grantId: string) => `pockon-events|${orgId}|${grantId}`;

export const bytesOf = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/** Pockon connected, or connected again: where its events go from now on, in the place of what there was. */
export async function linkPockon(deps: PockonDeps, p: AppPrincipal, events: { url: string; secret: string }) {
  if (events.url.length > POCKON_LIMITS.eventsUrl) throw new ValidationError("Address too long", "url.invalid");
  // A Pockon service at home is reached as a custom MCP server is: only where the operator's lists let it.
  const url = (await assertPublicHttpsUrl(events.url, deps.resolveHost, { localMcp: true })).toString();
  const wrapper = deps.keyWrappers[0];
  if (!wrapper) throw new Error("no key wrapper");
  const s = await sealSecret(wrapper, events.secret, pockonSecretAad(p.orgId, p.grantId));
  const row = {
    eventsUrl: url,
    secretCiphertext: s.ciphertext,
    secretWrappedDataKey: s.wrappedDataKey,
    secretKekId: s.kekId,
    updatedAt: new Date(),
  };
  await deps.db
    .insert(schema.pockonLinks)
    .values({ grantId: p.grantId, orgId: p.orgId, userId: p.userId, ...row })
    .onConflictDoUpdate({ target: schema.pockonLinks.grantId, set: row });
}

export async function unlinkPockon(db: Database, p: AppPrincipal) {
  await db
    .delete(schema.pockonLinks)
    .where(and(eq(schema.pockonLinks.orgId, p.orgId), eq(schema.pockonLinks.grantId, p.grantId)));
}

/** The agents the person may talk to, their right hand first: what fits in one answer. */
export async function pockonAgents(db: Database, p: AppPrincipal) {
  const [speaker, rows, lodi, lookOf] = await Promise.all([
    speakerFor(db, p.orgId, p.userId),
    db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, p.orgId), isNull(schema.agents.archivedAt))),
    lodiFor(db, p.orgId, p.userId),
    pockonLooks(db, p.orgId),
  ]);
  const agents = rows
    .filter((a) => (isRightHand(a) ? a.id === lodi?.id : canTalkTo(a, p.userId, speaker)))
    .sort((x, y) => Number(isRightHand(y)) - Number(isRightHand(x)) || x.name.localeCompare(y.name))
    .slice(0, POCKON_LIMITS.agents)
    .map((a) => ({
      id: a.id,
      name: a.name,
      role: a.role.slice(0, 60),
      look: lookOf(a.appearance ?? (isRightHand(a) ? RIGHT_HAND_DEFAULTS.appearance : null)),
    }));
  const answer = { person: p.personName, workspace: p.orgName, agents };
  while (bytesOf(answer) > POCKON_MAX_BYTES && agents.pop());
  return answer;
}

/** The apps show it as sent "via Pockon"; `gadgetId` says which one holds the conversation. */
export const pockonVia = (p: AppPrincipal, gadget: PockonGadget) => ({
  kind: "app",
  grantId: p.grantId,
  name: p.app.name,
  brand: p.app.brand,
  host: p.app.host,
  gadgetId: gadget.id,
});

/** What the person said to an agent from the gadget, in their DM with it. The answer comes as an event. */
export async function sayFromPockon(
  deps: PockonDeps,
  p: AppPrincipal,
  gadget: PockonGadget,
  input: { agent: string; text: string; key: string },
) {
  if (!p.scopes.includes("write")) throw new ForbiddenError("This connection may only read", "pockon.read_only");
  const text = input.text.trim();
  if (!text) throw new ValidationError("Nothing was said", "pockon.empty");
  const { agents } = await pockonAgents(deps.db, p);
  if (!agents.some((a) => a.id === input.agent)) {
    throw new NotFoundError("This agent can't talk to you from the gadget", "pockon.agent_unavailable");
  }
  const dm = await openPersonAgentDm(deps.db, p.orgId, p.userId, input.agent);
  const message = await postPersonMessage(deps, p.userId, p.orgId, dm.id, {
    body: text,
    threadId: null,
    clientId: `pockon:${p.grantId}:${input.key}`.slice(0, 100),
    origin: "mcp",
    meta: {
      via: pockonVia(p, gadget),
      ...appWordsMeta(p.scopes),
    },
  });
  await recordAudit(deps.db, {
    orgId: p.orgId,
    actor: { type: "person", id: p.userId },
    action: "apps.message_sent",
    target: { type: "message", id: message.id },
    details: { grantId: p.grantId, client: p.app.name, agentId: input.agent },
    channelId: dm.id,
  });
  await queuePockonWaiting(deps.db, p.orgId, message.meta.steeredRunIds, message.createdAt);
  deps.wake?.();
  return { ok: true as const, message: message.id };
}

/**
 * An approval as the gadget shows it. What will run goes whole (`body`): when it does not fit, or the connection may
 * not decide (`manage`), the gadget only says that it waits in the app. Nobody approves what they can't see.
 */
export function pockonApproval(view: ApprovalView, scopes: readonly string[]) {
  const { why, ...params } = view.params;
  // An agent's own request is words already: what it will do, under what it asks for (whole, when the title is cut).
  const asked = view.tool === REQUEST_APPROVAL_TOOL && typeof params.details === "string" ? params.details : null;
  const body = view.email
    ? JSON.stringify(view.email)
    : asked !== null
      ? `${view.title.length > 140 ? `${view.title}\n` : ""}${asked}`
      : Object.entries(params)
          .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
          .join("\n");
  const fits = body.length <= POCKON_LIMITS.approvalBody;
  const reason = view.why ?? (typeof why === "string" ? why : "");
  const decide = fits && view.canDecide && scopes.includes("manage");
  return {
    type: "approval" as const,
    id: view.id,
    agent: view.agentId,
    title: view.title.slice(0, 140),
    detail: reason.slice(0, 400),
    body: fits ? body : "",
    decide,
    expires_at: view.expiresAt,
  };
}

/** The person's yes or no on the gadget, under their own permissions, never "always". */
export async function decideFromPockon(deps: PockonDeps, p: AppPrincipal, id: string, yes: boolean) {
  const view = await getApproval(deps.db, p.userId, p.orgId, id);
  if (view.status !== "pending") throw new ConflictError("Already decided", "pockon.decided");
  // Refusing is always safe; approving takes what the gadget was allowed to show whole.
  const allowed = yes ? pockonApproval(view, p.scopes).decide : p.scopes.includes("manage");
  if (!allowed) throw new ForbiddenError("Decide this one in the app", "pockon.open_app");
  await decideApproval({ db: deps.db, pubsub: deps.pubsub, memory: deps.memory }, p.userId, p.orgId, id, {
    decision: yes ? "approve" : "refuse",
    app: p.app.name,
  });
  deps.wake?.();
  return { ok: true as const };
}

/** The person gave up waiting on the gadget: the agent's turn in their DM stops, as with the app's own button. */
export async function stopFromPockon(deps: PockonDeps, p: AppPrincipal, agentId: string) {
  if (!p.scopes.includes("write")) throw new ForbiddenError("This connection may only read", "pockon.read_only");
  const { agentRuns: r, channels: c } = schema;
  const rows = await deps.db
    .select({ id: r.id, status: r.status })
    .from(r)
    .innerJoin(c, and(eq(c.id, r.channelId), eq(c.dmKey, personAgentDmKey(p.userId, agentId))))
    .where(and(eq(r.orgId, p.orgId), eq(r.agentId, agentId), eq(r.background, false), isNull(r.finishedAt)));
  for (const run of rows) {
    // One that ended meanwhile is what the person wanted.
    if (!isTerminal(run.status)) await cancelRun(deps, p.userId, p.orgId, run.id, { chain: true }).catch(ended);
  }
  deps.wake?.();
  return { ok: true as const };
}
const ended = (error: unknown) => {
  if (!(error instanceof ConflictError)) throw error;
};
