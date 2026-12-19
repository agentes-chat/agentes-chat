import type { PubSub } from "@agenteschat/adapters";
import { and, asc, type Database, desc, eq, gt, inArray, isNull, lte, schema } from "@agenteschat/db";
import { accountablePerson, runAuthorityById } from "./authority";
import { type CharmPrefsRow, takesNotice } from "./charm-prefs";
import { publishUserEvent } from "./events";
import { GADGET_ONLINE_MS, gadgetPeers } from "./gadgets";
import { personBehindCall } from "./requester";
import type { ToolContext, ToolDefinition, ToolSource } from "./tools/types";

const { charmNotices, gadgets } = schema;

/**
 * Notices on the Charm (ADR 0322): the one way an agent reaches a person's Charm unasked, the second exception to the
 * channel rule of ADR 0295, and only for a person who turned notices on in the Charm's Ajustes. "Todos" takes any
 * notice, "Só urgentes" only the urgent ones. A notice waits here until one of their Charms says it was seen, 12 hours
 * at most and 10 per person, so a Charm that was away gets it, with its time, when it connects.
 */

/** The user event that says a notice was queued: each of the person's connected Charms that takes it shows it. */
export const CHARM_NOTICE_EVENT = "charm.notice";
export const CHARM_NOTIFY_TOOL = "charm_notify";
/** The longest text, in characters: two short sentences on the Charm's screen. */
export const CHARM_NOTICE_TEXT_MAX = 200;
/** How long a notice waits for a Charm to show it. */
export const CHARM_NOTICE_WAIT_MS = 12 * 3600_000;
/** Notices waiting for one person at most: a new one past it drops the oldest. */
export const CHARM_NOTICES_WAITING_MAX = 10;

export type CharmNoticeRow = typeof charmNotices.$inferSelect;

/** The frame a Charm shows a notice by; `at` is when the agent sent it, in seconds since 1970. */
export const noticeFrame = (n: CharmNoticeRow) => ({
  type: "notice",
  id: n.id,
  agentId: n.agentId,
  text: n.text,
  urgent: n.urgent,
  at: Math.floor(n.createdAt.getTime() / 1000),
});

const waiting = (orgId: string, userId: string, now: Date) =>
  and(eq(charmNotices.orgId, orgId), eq(charmNotices.userId, userId), gt(charmNotices.expiresAt, now));

/** What waits for a person that a Charm whose Ajustes say `pref` takes, oldest first. */
export async function waitingNotices(
  db: Database,
  orgId: string,
  userId: string,
  pref: string | null,
  now = new Date(),
): Promise<CharmNoticeRow[]> {
  if (!takesNotice(pref, true)) return [];
  return db
    .select()
    .from(charmNotices)
    .where(and(waiting(orgId, userId, now), pref === "urgent" ? eq(charmNotices.urgent, true) : undefined))
    .orderBy(asc(charmNotices.createdAt), asc(charmNotices.id));
}

/** One notice still waiting for this person, or null (seen, expired or someone else's). */
export async function waitingNotice(db: Database, orgId: string, userId: string, id: string, now = new Date()) {
  const [row] = await db
    .select()
    .from(charmNotices)
    .where(and(waiting(orgId, userId, now), eq(charmNotices.id, id)));
  return row ?? null;
}

/** A Charm says its person saw the notice: it leaves the queue. False when it wasn't there (an id of nothing). */
export async function seeCharmNotice(db: Database, p: { orgId: string; userId: string; id: string }) {
  const gone = await db
    .delete(charmNotices)
    .where(and(eq(charmNotices.orgId, p.orgId), eq(charmNotices.userId, p.userId), eq(charmNotices.id, p.id)))
    .returning({ id: charmNotices.id });
  return gone.length > 0;
}

/**
 * Puts a notice in the person's queue and tells their Charms: the expired ones go first, and past
 * `CHARM_NOTICES_WAITING_MAX` the oldest still waiting drops.
 */
export async function queueCharmNotice(
  db: Database,
  pubsub: PubSub | undefined,
  p: { orgId: string; userId: string; agentId: string; text: string; urgent: boolean; now?: Date },
): Promise<CharmNoticeRow> {
  const now = p.now ?? new Date();
  const mine = and(eq(charmNotices.orgId, p.orgId), eq(charmNotices.userId, p.userId));
  const row = await db.transaction(async (tx) => {
    await tx.delete(charmNotices).where(and(mine, lte(charmNotices.expiresAt, now)));
    const [made] = await tx
      .insert(charmNotices)
      .values({
        orgId: p.orgId,
        userId: p.userId,
        agentId: p.agentId,
        text: p.text,
        urgent: p.urgent,
        createdAt: now,
        expiresAt: new Date(now.getTime() + CHARM_NOTICE_WAIT_MS),
      })
      .returning();
    const past = await tx
      .select({ id: charmNotices.id })
      .from(charmNotices)
      .where(mine)
      .orderBy(desc(charmNotices.createdAt), desc(charmNotices.id))
      .offset(CHARM_NOTICES_WAITING_MAX);
    if (past.length)
      await tx.delete(charmNotices).where(
        inArray(
          charmNotices.id,
          past.map((n) => n.id),
        ),
      );
    return made;
  });
  if (!row) throw new Error("The notice was not saved.");
  await publishUserEvent(pubsub, p.orgId, p.userId, { type: CHARM_NOTICE_EVENT, id: row.id });
  return row;
}

/** The person's Charms in this workspace with this agent in their list, with what each takes. */
export async function charmsReaching(
  db: Database,
  orgId: string,
  userId: string,
  agentId: string,
): Promise<CharmPrefsRow[]> {
  const rows = await db
    .select()
    .from(gadgets)
    .where(and(eq(gadgets.orgId, orgId), eq(gadgets.userId, userId), isNull(gadgets.deletedAt)));
  const reaching: CharmPrefsRow[] = [];
  for (const g of rows) if ((await gadgetPeers(db, g)).some((p) => p.agentId === agentId)) reaching.push(g);
  return reaching;
}

/**
 * Whose Charm a notice goes to: the person behind the run (their request, through any chain of agents), else the one
 * who made the routine running it, which is how a routine tells its maker ("o fechamento do dia"). Nobody for an
 * agent's own work.
 */
async function noticePerson(ctx: Pick<ToolContext, "db" | "orgId" | "runId" | "triggerMessageId">) {
  if (ctx.runId) return accountablePerson(await runAuthorityById(ctx.db, ctx.orgId, ctx.runId));
  return personBehindCall(ctx);
}

/** Why no Charm of theirs takes this notice, and what can change it. */
function notTaken(charms: CharmPrefsRow[], urgent: boolean) {
  if (!urgent && charms.some((c) => c.notices === "urgent"))
    return "Not sent: their Charm takes only urgent notices (Ajustes › Avisos dos agentes: Só urgentes). Send it with urgent: true only if it truly can't wait; otherwise tell them here.";
  if (charms.some((c) => c.notices === "off"))
    return "Not sent: they turned agent notices off on their Charm (Ajustes › Avisos dos agentes). Tell them here instead; if they want notices on the Charm, they turn them on there.";
  return "Not sent: their Charm doesn't take notices yet (its firmware is from before them). Tell them here; once they update it (on the Charm: menu › Atualizar) and turn notices on in Ajustes, it can.";
}

const online = (c: CharmPrefsRow, now: Date) =>
  !!c.lastSeenAt && now.getTime() - c.lastSeenAt.getTime() < GADGET_ONLINE_MS;

/**
 * `charm_notify`: a short notice on the Charm of the person the run works for, even when the conversation isn't there.
 * Listed only when that person has a Charm with this agent in its list; it refuses, saying why and what changes it,
 * when their Charm doesn't take this notice.
 */
export function createCharmNotifyToolSource(deps: { pubsub?: PubSub } = {}): ToolSource {
  const tool: ToolDefinition = {
    name: CHARM_NOTIFY_TOOL,
    description:
      "A short notice on the person's Charm (their voice gadget; 'Charm', 'gadget', 'aparelho' name it), with your face, even when this conversation isn't on it: the one way to reach them there unasked. Use it when they asked to be told there ('me avisa no Charm quando terminar'), when a routine they made is meant to tell them, or for something they would clearly want to know now. It reaches them only if they turned agent notices on in the Charm's Ajustes ('Todos' takes any notice, 'Só urgentes' only urgent ones); otherwise it says why it wasn't sent. urgent: true only for what can't wait (it rings with the attention sound even in focus mode), never to get past their setting. text: up to 200 characters, one or two short sentences in their language, no markdown, the news itself ('Terminei o relatório de vendas: está no Drive'). A Charm that is off or away gets it when it connects, within 12 hours.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "What the Charm shows, up to 200 characters." },
        urgent: { type: "boolean", description: "Only for what can't wait: it rings even in focus mode." },
      },
      required: ["text"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: input.urgent === true ? "Urgent notice on the Charm" : "Notice on the Charm" }),
    async execute(input, ctx) {
      const person = await noticePerson(ctx);
      if (!person)
        return {
          content:
            "Nobody to notify: this run isn't for a person. Only a person's request, or a routine a person made, can send a notice to their Charm.",
          isError: true,
        };
      const charms = await charmsReaching(ctx.db, ctx.orgId, person, ctx.agentId);
      if (!charms.length) return { content: "This person has no Charm you can reach them on.", isError: true };
      const text = typeof input.text === "string" ? input.text.trim().replace(/\s+/g, " ") : "";
      if (!text) return { content: "The notice needs its text.", isError: true };
      const length = [...text].length;
      if (length > CHARM_NOTICE_TEXT_MAX)
        return {
          content: `Too long for the Charm's screen: ${length} characters, ${CHARM_NOTICE_TEXT_MAX} at most. Say it shorter.`,
          isError: true,
        };
      const urgent = input.urgent === true;
      const taking = charms.filter((c) => takesNotice(c.notices, urgent));
      if (!taking.length) return { content: notTaken(charms, urgent), isError: true };
      const now = new Date();
      const [same] = await ctx.db
        .select({ id: charmNotices.id })
        .from(charmNotices)
        .where(
          and(waiting(ctx.orgId, person, now), eq(charmNotices.agentId, ctx.agentId), eq(charmNotices.text, text)),
        );
      if (same)
        return {
          content: "The same notice is still on their Charm, not seen yet: not sent again.",
          data: { id: same.id },
        };
      const row = await queueCharmNotice(ctx.db, deps.pubsub, {
        orgId: ctx.orgId,
        userId: person,
        agentId: ctx.agentId,
        text,
        urgent,
        now,
      });
      const here = taking.filter((c) => online(c, now));
      const content = !here.length
        ? "Their Charm isn't connected now: the notice shows there when it connects, if within 12 hours."
        : !urgent && here.every((c) => c.focus)
          ? "Sent. They are in focus mode on the Charm: it waits there, quiet, until they leave focus."
          : "Sent: it shows on their Charm now, with your face.";
      return { content, data: { id: row.id } };
    },
  };
  return {
    name: "charm-notify",
    tools: async (ctx) => {
      const person = await noticePerson(ctx).catch(() => null);
      return person && (await charmsReaching(ctx.db, ctx.orgId, person, ctx.agentId)).length ? [tool] : [];
    },
  };
}
