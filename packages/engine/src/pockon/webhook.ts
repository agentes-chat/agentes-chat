import { and, type Database, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, or, schema } from "@agenteschat/db";
import { agentProposalOf, getAgentProposal } from "../agent-proposals";
import { getApproval } from "../approvals";
import { openSecret } from "../crypto";
import { personAgentDmKey } from "../dms";
import { signWebhook, type WebhookDeliveryDeps } from "../integrations/webhook";
import { PermanentJobError } from "../outbox";
import { outageParkedSql, runErrorDetail, usageWaitSql } from "../runs";
import { pockonCard } from "./card";
import { pockonProposal } from "./proposal";
import { pockonQuestion } from "./question";
import { changesUnder, fitted, sayingOf } from "./saying";
import { bytesOf, POCKON_MAX_BYTES, type PockonDeps, pockonApproval, pockonSecretAad } from "./service";

const TIMEOUT_MS = 10_000;

type Link = { orgId: string; userId: string; grantId: string; reach: Record<string, string> };

/**
 * Where on the person's Pockons what this agent says or asks here goes, up to `at` (`before`: without what they wrote
 * right then): the gadget they last wrote from, all of them (no `gadget`) once they asked the agent to call them there,
 * or null when their last word came from elsewhere. Outside their direct messages only that ask counts.
 */
async function heldFrom(
  db: Database,
  link: Link,
  here: { channelId: string; agentId: string },
  at: Date,
  before = false,
): Promise<{ gadget?: string; away: boolean } | null> {
  const { messages: m, channels: c } = schema;
  const since = Date.parse(link.reach[here.agentId] ?? "");
  const [channel] = await db.select({ kind: c.kind }).from(c).where(eq(c.id, here.channelId));
  const away = channel?.kind !== "dm";
  if (away && Number.isNaN(since)) return null;
  const dm = db
    .select({ id: c.id })
    .from(c)
    .where(and(eq(c.orgId, link.orgId), eq(c.dmKey, personAgentDmKey(link.userId, here.agentId))));
  const [last] = await db
    .select({ meta: m.meta, at: m.createdAt })
    .from(m)
    .where(
      and(
        eq(m.orgId, link.orgId),
        away ? or(eq(m.channelId, here.channelId), inArray(m.channelId, dm)) : eq(m.channelId, here.channelId),
        eq(m.authorUserId, link.userId),
        before ? lt(m.createdAt, at) : lte(m.createdAt, at),
        isNull(m.deletedAt),
      ),
    )
    .orderBy(desc(m.createdAt))
    .limit(1);
  const via = last?.meta?.via as { grantId?: unknown; gadgetId?: unknown } | undefined;
  const there = via?.grantId === link.grantId && typeof via.gadgetId === "string";
  if (there && !away) return { gadget: String(via.gadgetId), away };
  return since <= at.getTime() && (there || !(last && last.at.getTime() > since)) ? { away } : null;
}

/**
 * A turn that stopped: `failed`, `canceled`, `waiting` (on its computer, its plan or an outage) or `passed` (it had
 * nothing to say). Null when its words already say it (`since`: only those after what the person said to it while it
 * waited), or when it went back to work.
 */
async function endingOf(db: Database, orgId: string, runId: string, since?: Date) {
  const { agentRuns: r, messages: m } = schema;
  const [run] = await db
    .select({
      status: r.status,
      error: r.error,
      agent: r.agentId,
      channelId: r.channelId,
      at: r.updatedAt,
      outage: outageParkedSql,
      usage: usageWaitSql,
    })
    .from(r)
    .where(and(eq(r.orgId, orgId), eq(r.id, runId)));
  if (!run) return null;
  const status = ({ failed: "failed", canceled: "canceled", waiting_input: "waiting", done: "passed" } as const)[
    run.status as string
  ];
  if (!status) return null;
  if (status === "waiting" || status === "passed") {
    const said = await db
      .select({ meta: m.meta, threadId: m.threadId })
      .from(m)
      .where(
        and(
          eq(m.orgId, orgId),
          eq(m.agentRunId, runId),
          eq(m.authorType, "agent"),
          isNull(m.deletedAt),
          since && gt(m.createdAt, since),
        ),
      );
    if (
      said.some(
        (x) => x.threadId === null && (agentProposalOf(x.meta) || (sayingOf(x.meta) ?? "progress") !== "progress"),
      )
    )
      return null;
  }
  // Why it waits is not an error of the run: its provider is down, or its plan or budget is used up.
  const why = run.outage ? "provider_outage" : run.usage ? `usage_${run.usage}` : null;
  return { ...run, status, code: (status === "waiting" && why) || (runErrorDetail(run.error)?.errorCode ?? null) };
}

/**
 * Tells a person's Pockon what an agent said or asked (job `pockon.deliver`), only in a conversation held from the
 * gadget, or by an agent they asked to call them there: when the person's last word there came from the app, they read
 * the answer where they are.
 */
export async function deliverToPockon(
  deps: WebhookDeliveryDeps & Pick<PockonDeps, "artifacts">,
  orgId: string,
  payload: Record<string, unknown>,
) {
  const { db } = deps;
  const { pockonLinks: l, appGrants: g, messages: m } = schema;
  const [row] = await db
    .select({ link: l, scopes: g.scopes })
    .from(l)
    .innerJoin(g, and(eq(g.id, l.grantId), isNull(g.revokedAt)))
    .where(and(eq(l.orgId, orgId), eq(l.grantId, String(payload.grantId))));
  if (!row) return;
  const { link, scopes } = row;

  let event: { id: string; gadget?: string; away?: boolean; key?: string; ttl?: number; data: unknown };
  if (payload.agentsAt) {
    // To all of the person's gadgets: one that is off reads the list anyway when it opens the plugin.
    event = { id: `agents:${payload.agentsAt}`, key: "agents", ttl: 600, data: { type: "agents" } };
  } else if (payload.approvalId) {
    const id = String(payload.approvalId);
    const view = await getApproval(db, link.userId, orgId, id).catch(() => null);
    if (!view) return;
    const to = await heldFrom(db, link, view, new Date(view.createdAt));
    if (!to || (to.away && !view.canDecide)) return;
    const waits = view.status === "pending";
    if (waits === Boolean(payload.decided)) return; // it changed since: the other job tells it
    const ttl = Math.floor((new Date(view.expiresAt).getTime() - Date.now()) / 1000);
    if (waits && ttl <= 0) return;
    event = {
      id: `${id}:${view.status}`,
      ...to,
      key: `approval:${id}`,
      ...(waits ? { ttl: Math.min(ttl, 86_400) } : {}),
      data: waits ? pockonApproval(view, scopes) : { type: "decided", id, status: view.status },
    };
    if (bytesOf(event.data) > POCKON_MAX_BYTES) {
      event.data = { ...pockonApproval(view, scopes), detail: "", body: "", decide: false };
    }
  } else if (payload.runId) {
    const id = String(payload.runId);
    const since = payload.since ? new Date(String(payload.since)) : undefined;
    const end = await endingOf(db, orgId, id, since);
    // The words that joined it count too: a date here drops the microseconds that the database keeps.
    const upTo = since ? new Date(since.getTime() + 1) : (end?.at ?? new Date());
    const to = end && (await heldFrom(db, link, { channelId: end.channelId, agentId: end.agent }, upTo));
    if (!end || !to || to.away) return;
    event = {
      id: `${id}:${end.status}:${end.at.getTime()}`,
      ...to,
      key: `run:${id}`,
      // It only takes the thinking off the screen: old news is no use.
      ttl: 120,
      data: { type: "ended", agent: end.agent, status: end.status, code: end.code },
    };
  } else {
    const [message] = await db
      .select()
      .from(m)
      .where(and(eq(m.orgId, orgId), eq(m.id, String(payload.messageId)), isNull(m.deletedAt)));
    if (message?.authorUserId === link.userId) return tellMoved(message);
    if (payload.by && payload.by !== link.userId) return; // somebody else's vote leaves this person's open
    const proposal = message ? agentProposalOf(message.meta) : null;
    const kind = message && (proposal ? "proposal" : sayingOf(message.meta));
    if (!message?.authorAgentId || !kind) return;
    const agentId = message.authorAgentId;
    const here = { channelId: message.channelId, agentId };
    const to = await heldFrom(db, link, here, message.createdAt);
    if (!to) return;
    // Elsewhere than in their conversation the gadget only gets what waits for the person, never the words.
    const away = to.away || message.threadId !== null;
    const card =
      kind === "card" || changesUnder(message.meta)
        ? await pockonCard(deps, { ...link, scopes }, { ...message, agentId })
        : null;
    if (proposal) {
      const waits = proposal.state === "pending";
      if (waits === Boolean(payload.decided)) return; // it changed since: the other job tells it
      const view = waits ? await getAgentProposal({ db }, link.userId, orgId, message.id).catch(() => null) : null;
      if (waits && (!view || view.expired)) return;
      const ttl = Math.floor((Date.parse(proposal.expiresAt) - Date.now()) / 1000);
      event = {
        id: `${message.id}:${proposal.state}`,
        ...to,
        key: `proposal:${message.id}`,
        ...(waits ? { ttl: Math.min(Math.max(ttl, 1), 86_400) } : {}),
        data: view
          ? await pockonProposal(db, orgId, view, scopes)
          : { type: "decided", id: message.id, status: proposal.state },
      };
    } else if (payload.decided) {
      // Another card of the same message still waits: it is next, where the person is answering them.
      if (card) return;
      const now = await heldFrom(db, link, here, new Date());
      const next =
        now?.gadget === to.gadget ? await pockonQuestion(deps, orgId, link.userId, { ...message, agentId }) : null;
      event = {
        id: `${message.id}:${next ? `next:${next.id}` : "closed"}`,
        ...to,
        key: `question:${message.id}`,
        data: next ? fitted({ ...next.data, away }) : { type: "decided", id: message.id, status: "closed" },
      };
    } else if (kind === "card" && !card) {
      return; // decided since, or somebody else's
    } else if (card) {
      const left = card.expiresAt ? Math.floor((card.expiresAt.getTime() - Date.now()) / 1000) : 86_400;
      event = {
        id: message.id,
        ...to,
        key: `question:${message.id}`,
        ttl: Math.min(Math.max(left, 1), 86_400),
        // What the gadget can't show whole keeps the agent's words, when the message has some.
        data:
          card.data.type === "open_app" && kind === "reply" ? fitted({ ...card.data, text: message.body }) : card.data,
      };
    } else if (kind === "question" || (kind === "reply" && Array.isArray(message.meta?.artifacts))) {
      const asked = await pockonQuestion(deps, orgId, link.userId, { ...message, agentId });
      if (!asked && (kind === "question" || away)) return; // answered since, or it asks nothing
      const left = asked?.expiresAt ? Math.floor((asked.expiresAt.getTime() - Date.now()) / 1000) : 86_400;
      event = {
        id: message.id,
        ...to,
        ...(asked ? { key: `question:${message.id}`, ttl: Math.min(Math.max(left, 1), 86_400) } : {}),
        data: fitted(
          asked
            ? { ...asked.data, away }
            : { type: "reply", id: message.id, agent: agentId, text: message.body, more: false },
        ),
      };
    } else if (kind !== "proposal" && !away) {
      event = {
        id: message.id,
        ...to,
        data: fitted({
          type: kind,
          id: message.id,
          agent: agentId,
          // Words the apps say in the person's language (`bodyCode`) are only a stand-in here: the gadget has its own.
          text: kind === "open_app" && message.meta?.bodyCode ? "" : message.body,
          more: false,
        }),
      };
    } else return;
  }

  return send(event);

  /** The person went on in the app: the answer comes there, so the gadget they spoke from stops waiting for it. */
  async function tellMoved(message: typeof m.$inferSelect) {
    const cm = schema.channelMembers;
    const [agent] = await db
      .select({ id: cm.agentId })
      .from(cm)
      .where(and(eq(cm.orgId, orgId), eq(cm.channelId, message.channelId), isNotNull(cm.agentId)))
      .limit(1);
    const here = agent?.id ? { channelId: message.channelId, agentId: agent.id } : null;
    const to = here && (await heldFrom(db, link, here, message.createdAt, true));
    if (!to || to.away) return;
    const data = { type: "ended", agent: here.agentId, status: "moved", code: null };
    await send({ id: `${message.id}:moved`, ...to, key: `moved:${message.channelId}`, ttl: 120, data });
  }

  async function send({ id, away: _, ...rest }: typeof event) {
    const secret = await openSecret(
      deps.keyWrappers,
      { ciphertext: link.secretCiphertext, wrappedDataKey: link.secretWrappedDataKey, kekId: link.secretKekId },
      pockonSecretAad(orgId, link.grantId),
    );
    const body = JSON.stringify(rest);
    const res = await deps.fetch(link.eventsUrl, {
      method: "POST",
      headers: { "content-type": "application/json", ...signWebhook(secret, `${link.grantId}:${id}`, body) },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await res.body?.cancel().catch(() => {});
    if (res.ok) return;
    // Pockon says that this connection is over: nothing more is sent to that address (a newer one stays).
    if (res.status === 410) {
      await db.delete(l).where(and(eq(l.grantId, link.grantId), eq(l.eventsUrl, link.eventsUrl)));
      return;
    }
    if (res.status === 408 || res.status === 429 || res.status >= 500) throw new Error(`pockon answered ${res.status}`);
    throw new PermanentJobError(`pockon answered ${res.status}`);
  }
}
