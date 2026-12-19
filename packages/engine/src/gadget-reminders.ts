import type { PubSub } from "@agenteschat/adapters";
import { and, asc, type Database, type Executor, eq, inArray, isNotNull, isNull, schema, sql } from "@agenteschat/db";
import { CHARM_PLACES, type CharmPlace, isCharmPlace } from "./charm-prefs";
import { zonedTime, zonedTimeForward } from "./cron";
import { publishUserEvent } from "./events";
import { charmPeer, charmReach, sentFromCharm } from "./gadget-reach";
import { gadgetCan } from "./gadgets";
import { typedPersonBehindCall } from "./requester";
import type { ToolDefinition, ToolSource } from "./tools/types";

const { agents, charmReminders, gadgets, messages, organizationMembers, organizationSettings } = schema;

/**
 * Reminders an agent sets for a person on their Charm (ADR 0295): "me lembra às 15h de ligar pro médico". The server
 * keeps them (`charm_reminders`) and sends the nearest few to the person's Charms, which keep them and ring them by
 * their own clock, with or without a connection by then. What the person does there (Ok, snooze ten minutes) and what
 * did not ring (the Charm was off, nobody stopped it) come back from the Charm and land here.
 *
 * Like the agent's requests, a reminder goes to the Charm only on the Charm's way: the person talked to the agent from
 * it, asked the agent to call them there, or asked for the reminder on the Charm in their own words.
 */

/** The user event that says a reminder changed: each of the person's Charms is sent what it must keep. */
export const CHARM_REMINDER_EVENT = "charm.reminder";
/** The firmware feature (`hello.features`) of a Charm that rings reminders. */
export const GADGET_FEATURE_REMINDER = "reminder";
export const CHARM_REMINDER_TOOL = "charm_reminder";
/** The longest text, as the Charm's screen holds it. */
export const CHARM_REMINDER_TEXT_MAX = 120;
/** Pending reminders a person may have at once (all agents). */
export const CHARM_REMINDERS_PENDING_MAX = 20;
/** How many the Charm keeps (its flash), the nearest first: the server sends the next one when there is room. */
export const CHARM_REMINDERS_ON_CHARM = 8;
export const CHARM_REMINDER_SNOOZE_MIN = 10;
/** The furthest ahead a reminder may be set. */
const MAX_AHEAD_MS = 366 * 86_400_000;
/** A reminder this close is still set (it rings at once on the Charm), anything earlier is in the past. */
const PAST_SLACK_MS = 30_000;

export type CharmReminderRow = typeof charmReminders.$inferSelect;
export type CharmReminderMissed = "off" | "late" | "unanswered";
const MISSED_WHYS: readonly CharmReminderMissed[] = ["off", "late", "unanswered"];

/** The person's time zone here: their own, else the workspace's, else UTC. Read for the person, never to grant. */
export async function personTimezone(db: Executor, orgId: string, userId: string): Promise<string> {
  const [me] = await db
    .select({ timezone: organizationMembers.timezone })
    .from(organizationMembers)
    .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, userId)));
  if (me?.timezone && validZone(me.timezone)) return me.timezone;
  const [org] = await db
    .select({ timezone: organizationSettings.timezone })
    .from(organizationSettings)
    .where(eq(organizationSettings.orgId, orgId));
  return org?.timezone && validZone(org.timezone) ? org.timezone : "UTC";
}

const validZone = (zone: string) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

/**
 * What a person's Charms keep now: the open ones (waiting, or missed and not yet seen), the ones that wait for a place
 * first (ADR 0322), then the nearest. `places`: the Charm takes reminders by place; one that doesn't is sent only those
 * with a time.
 */
export async function openCharmReminders(
  db: Executor,
  orgId: string,
  userId: string,
  limit = CHARM_REMINDERS_ON_CHARM,
  options: { places?: boolean } = {},
) {
  return db
    .select({ reminder: charmReminders, agentName: agents.name })
    .from(charmReminders)
    .innerJoin(agents, eq(agents.id, charmReminders.agentId))
    .where(
      and(
        eq(charmReminders.orgId, orgId),
        eq(charmReminders.userId, userId),
        inArray(charmReminders.status, ["pending", "missed"]),
        options.places ? undefined : isNotNull(charmReminders.at),
      ),
    )
    .orderBy(sql`${charmReminders.at} asc nulls first`, asc(charmReminders.createdAt))
    .limit(limit);
}

/**
 * The frame a Charm keeps a reminder by (`reminder`, `op:"set"`): its time, or the place it waits for (`place`, only to
 * a Charm that announced `places`). A snooze of one that rang at its place gives it a time, which the frame sends.
 */
export const reminderFrame = (r: CharmReminderRow, agentName: string) => ({
  type: "reminder",
  op: "set",
  id: r.id,
  ...(r.at ? { at: r.at.toISOString() } : { place: r.place }),
  text: r.text,
  agentId: r.agentId,
  agentName,
  ...(r.status === "missed" && r.missedWhy ? { missed: r.missedWhy } : {}),
});

/**
 * What the person did with a reminder on their Charm, or that it did not ring there: `ok` (done), `snooze` (rings
 * again at `at`, ten minutes from the choice) or `missed` (with why). One that is already done or cancelled stays so.
 * Null when the reminder is not this person's.
 */
export async function answerCharmReminder(
  db: Database,
  pubsub: PubSub | undefined,
  p: {
    orgId: string;
    userId: string;
    id: string;
    answer: "ok" | "snooze" | "missed";
    at?: Date | null;
    why?: string | null;
    now?: Date;
  },
): Promise<CharmReminderRow | null> {
  const now = p.now ?? new Date();
  const [row] = await db
    .select()
    .from(charmReminders)
    .where(and(eq(charmReminders.id, p.id), eq(charmReminders.orgId, p.orgId), eq(charmReminders.userId, p.userId)));
  if (!row) return null;
  let next: Partial<CharmReminderRow> | null = null;
  if (row.status === "pending" || row.status === "missed") {
    if (p.answer === "ok") next = { status: "done", doneAt: now, missedWhy: null };
    else if (p.answer === "snooze") {
      // The Charm's own time for it, when it is a sane one (its clock may be off by a little): else ten minutes on.
      const fallback = new Date(now.getTime() + CHARM_REMINDER_SNOOZE_MIN * 60_000);
      const at =
        p.at && Math.abs(p.at.getTime() - fallback.getTime()) <= CHARM_REMINDER_SNOOZE_MIN * 60_000 ? p.at : fallback;
      next = { status: "pending", at, missedWhy: null, snoozes: row.snoozes + 1 };
    } else if (row.status === "pending") {
      const why = MISSED_WHYS.find((w) => w === p.why) ?? "unanswered";
      next = { status: "missed", missedWhy: why };
    }
  }
  if (!next) {
    // Nothing changes, but the Charm waits for the server's word on what it reported: it gets it again.
    await publishUserEvent(pubsub, p.orgId, p.userId, { type: CHARM_REMINDER_EVENT, id: row.id });
    return row;
  }
  const [updated] = await db
    .update(charmReminders)
    .set({ ...next, updatedAt: now })
    .where(eq(charmReminders.id, row.id))
    .returning();
  await publishUserEvent(pubsub, p.orgId, p.userId, { type: CHARM_REMINDER_EVENT, id: row.id });
  return updated ?? row;
}

/**
 * Whether one of the person's Charms takes reminders by place (it said which places its networks are, ADR 0322), and
 * the places marked on any of them.
 */
async function charmPlaces(db: Database, orgId: string, userId: string) {
  const rows = await db
    .select({ places: gadgets.places })
    .from(gadgets)
    .where(and(eq(gadgets.orgId, orgId), eq(gadgets.userId, userId), isNull(gadgets.deletedAt)));
  const told = rows.flatMap((g) => (g.places ? [g.places] : []));
  return { takes: told.length > 0, places: [...new Set(told.flat())] as CharmPlace[] };
}

/** Whether one of the person's Charms rings reminders: it announced it, or runs a firmware that does (0.24.0+). */
async function charmRings(db: Database, orgId: string, userId: string) {
  const rows = await db
    .select({ id: gadgets.id, firmware: gadgets.firmware })
    .from(gadgets)
    .where(and(eq(gadgets.orgId, orgId), eq(gadgets.userId, userId), isNull(gadgets.deletedAt)));
  return {
    rings: rows.some((g) => gadgetCan(g.id, GADGET_FEATURE_REMINDER) || firmwareAtLeast(g.firmware, [0, 24, 0])),
    firmware: rows.map((g) => g.firmware).filter(Boolean)[0] ?? "",
  };
}

const firmwareAtLeast = (version: string, min: readonly [number, number, number]) => {
  const parts = /^(\d+)\.(\d+)\.(\d+)/.exec(version)?.slice(1).map(Number);
  if (!parts) return false;
  for (let i = 0; i < 3; i++) {
    const a = parts[i] ?? 0;
    const b = min[i] ?? 0;
    if (a !== b) return a > b;
  }
  return true;
};

/** `2026-12-12T15:00` (or with seconds) in `zone` → the instant; a time skipped by daylight saving moves forward. */
function localInstant(text: string, zone: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?$/.exec(text.trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  return zonedTime(y, mo, d, h, mi, zone) ?? zonedTimeForward(y, mo, d, h, mi, zone);
}

/** "sex., 12/12 às 15:00", in the person's zone: what the agent tells them back. */
const wallOf = (at: Date, zone: string) =>
  new Intl.DateTimeFormat("pt-BR", {
    timeZone: zone,
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(at);

/**
 * `charm_reminder`: the agent sets, lists and cancels the reminders it set for the person behind the run, on their
 * Charm. Listed only for a person with a Charm this agent may talk to them on.
 */
export function createCharmReminderToolSource(deps: { pubsub?: PubSub } = {}): ToolSource {
  const tool: ToolDefinition = {
    name: CHARM_REMINDER_TOOL,
    description:
      "Reminders that ring on the person's Charm (their voice gadget; 'Charm', 'gadget', 'aparelho' name it) at a time, with your face and a short text, until they say Ok or snooze 10 minutes. Use it when they ask you to remind them of something ('me lembra às 15h de ligar pro médico') and the request came from their Charm (then it is for that Charm: set it, without asking them which device), they asked you to call them there, or they asked for it on the Charm (set asked_for_charm then). The Charm keeps it, so it rings even if the Wi-Fi is down by then; not while the Charm is off (it shows as missed when it is back on). It can also wait for a place instead of a time ('quando eu chegar em casa, me lembra de tirar o lixo'): place casa or trabalho, and it rings when the Charm arrives at a Wi-Fi network the person marked as that place. action: set (at, the local time in their time zone as YYYY-MM-DDTHH:MM, or in_minutes, or place; text, up to 120 characters, in their language, written as the reminder itself: 'Ligar pro médico'), list (yours that are still open), cancel (id).",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["set", "list", "cancel"] },
        at: { type: "string", description: "set: the local time in the person's time zone, YYYY-MM-DDTHH:MM." },
        in_minutes: { type: "integer", minimum: 1, description: "set: instead of at, minutes from now." },
        place: {
          type: "string",
          enum: [...CHARM_PLACES],
          description: "set: instead of a time, the place where it rings: when the Charm arrives there.",
        },
        text: { type: "string", description: "set: what the Charm shows, up to 120 characters." },
        id: { type: "string", description: "cancel: the reminder's id (from set or list)." },
        asked_for_charm: {
          type: "boolean",
          description: "set: the person asked, in their own words, for this reminder on their Charm.",
        },
      },
      required: ["action"],
      additionalProperties: false,
    },
    describe: (input) => ({
      title:
        input.action === "cancel"
          ? "Cancel a Charm reminder"
          : input.action === "list"
            ? "Charm reminders"
            : "Charm reminder",
    }),
    async execute(input, ctx) {
      const person = await typedPersonBehindCall(ctx);
      if (!person) return { content: "Only the person, in their own words, can ask for a reminder.", isError: true };
      if (!(await charmPeer(ctx.db, ctx.orgId, person, ctx.agentId)))
        return { content: "This person has no Charm you can talk to them on.", isError: true };
      const zone = await personTimezone(ctx.db, ctx.orgId, person);
      const mine = and(
        eq(charmReminders.orgId, ctx.orgId),
        eq(charmReminders.userId, person),
        eq(charmReminders.agentId, ctx.agentId),
      );
      if (input.action === "list") {
        const rows = await ctx.db
          .select()
          .from(charmReminders)
          .where(and(mine, inArray(charmReminders.status, ["pending", "missed"])))
          .orderBy(asc(charmReminders.at));
        if (!rows.length) return { content: "No open reminders from you on their Charm." };
        return {
          content: rows
            .map(
              (r) =>
                `${r.id} · ${r.at ? `${wallOf(r.at, zone)} (${zone})` : `on arriving at ${r.place}`} · ${r.status === "missed" ? `missed (${r.missedWhy})` : "waiting"} · ${r.text}`,
            )
            .join("\n"),
        };
      }
      if (input.action === "cancel") {
        if (typeof input.id !== "string") return { content: "cancel needs the reminder's id.", isError: true };
        const [row] = await ctx.db
          .update(charmReminders)
          .set({ status: "cancelled", updatedAt: new Date() })
          .where(and(mine, eq(charmReminders.id, input.id), inArray(charmReminders.status, ["pending", "missed"])))
          .returning();
        if (!row) return { content: "No open reminder of yours with that id.", isError: true };
        await publishUserEvent(deps.pubsub, ctx.orgId, person, { type: CHARM_REMINDER_EVENT, id: row.id });
        return { content: `Cancelled: it leaves their Charm (${row.text}).` };
      }
      if (input.action !== "set") return { content: "action is set, list or cancel.", isError: true };
      // The Charm's way (ADR 0295): asked from it, while it calls them there, or asked for on it.
      const [trigger] = await ctx.db
        .select({ meta: messages.meta })
        .from(messages)
        .where(and(eq(messages.orgId, ctx.orgId), eq(messages.id, ctx.triggerMessageId)));
      const onCharmWay =
        sentFromCharm(trigger?.meta as Record<string, unknown> | undefined) ||
        input.asked_for_charm === true ||
        (await charmReach(ctx.db, ctx.orgId, person, ctx.agentId, deps.pubsub));
      if (!onCharmWay)
        return {
          content:
            "Not on the Charm's way: they asked from elsewhere, did not ask you to call them on the Charm, and did not ask for it on the Charm. Remind them where they asked (a routine or a message), or ask if they want it on the Charm.",
          isError: true,
        };
      const { rings, firmware } = await charmRings(ctx.db, ctx.orgId, person);
      if (!rings)
        return {
          content: `Their Charm runs firmware ${firmware || "older than 0.24.0"}, which does not ring reminders. Tell them to update it (on the Charm: menu › Atualizar) and set it again after.`,
          isError: true,
        };
      const text = typeof input.text === "string" ? input.text.trim().replace(/\s+/g, " ") : "";
      if (!text) return { content: "set needs the text the Charm shows.", isError: true };
      if ([...text].length > CHARM_REMINDER_TEXT_MAX)
        return {
          content: `The text has to fit the Charm's screen: up to ${CHARM_REMINDER_TEXT_MAX} characters.`,
          isError: true,
        };
      const now = new Date();
      const place = input.place === undefined ? null : isCharmPlace(input.place) ? input.place : undefined;
      if (place === undefined) return { content: `place is ${CHARM_PLACES.join(" or ")}.`, isError: true };
      if (place && (input.at !== undefined || input.in_minutes !== undefined))
        return { content: "set takes a place or a time, not both.", isError: true };
      const marked = place ? await charmPlaces(ctx.db, ctx.orgId, person) : null;
      if (marked && !marked.takes)
        return {
          content:
            "Their Charm doesn't ring reminders by place yet (its firmware is from before them). Tell them to update it (on the Charm: menu › Atualizar), or set it for a time.",
          isError: true,
        };
      const at = place
        ? null
        : typeof input.in_minutes === "number" && Number.isInteger(input.in_minutes) && input.in_minutes > 0
          ? new Date(now.getTime() + input.in_minutes * 60_000)
          : typeof input.at === "string"
            ? localInstant(input.at, zone)
            : null;
      if (!place && !at)
        return { content: `set needs at (YYYY-MM-DDTHH:MM, in ${zone}), in_minutes or place.`, isError: true };
      if (at && at.getTime() < now.getTime() - PAST_SLACK_MS)
        return { content: `${wallOf(at, zone)} (${zone}) has passed. Ask them for a time ahead.`, isError: true };
      if (at && at.getTime() > now.getTime() + MAX_AHEAD_MS) return { content: "Up to a year ahead.", isError: true };
      const [{ pending } = { pending: 0 }] = await ctx.db
        .select({ pending: sql<number>`count(*)::int` })
        .from(charmReminders)
        .where(
          and(
            eq(charmReminders.orgId, ctx.orgId),
            eq(charmReminders.userId, person),
            eq(charmReminders.status, "pending"),
          ),
        );
      if (pending >= CHARM_REMINDERS_PENDING_MAX)
        return {
          content: `They already have ${pending} reminders waiting on the Charm (${CHARM_REMINDERS_PENDING_MAX} at most). Cancel one first.`,
          isError: true,
        };
      const [row] = await ctx.db
        .insert(charmReminders)
        .values({ orgId: ctx.orgId, userId: person, agentId: ctx.agentId, text, at, setFor: at, place })
        .returning();
      if (!row) return { content: "The reminder was not saved.", isError: true };
      await publishUserEvent(deps.pubsub, ctx.orgId, person, { type: CHARM_REMINDER_EVENT, id: row.id });
      if (place)
        return {
          content: `Set for when they arrive at ${place === "casa" ? "home (Casa)" : "work (Trabalho)"}, id ${row.id}: it rings on their Charm with your face and the text when it connects to a Wi-Fi network they marked as that place, after being away from it for 10 minutes or more, even without internet. ${marked?.places.includes(place) ? "Tell them so in a few words." : `No network on their Charm is marked as ${place === "casa" ? "Casa" : "Trabalho"} yet: tell them to mark it (on the Charm: Wi-Fi, the network, Lugar), or it won't ring.`}`,
        };
      if (!at) return { content: "The reminder was not saved.", isError: true };
      return {
        content: `Set for ${wallOf(at, zone)} (${zone}), id ${row.id}. It rings on their Charm with your face and the text; they can say Ok or snooze 10 minutes. It is kept on the Charm (it rings without Wi-Fi then), but not while the Charm is off: then it shows as missed when it is back on. Tell them so in a few words.`,
      };
    },
  };
  return {
    name: "charm-reminder",
    tools: async (ctx) => {
      const person = await typedPersonBehindCall(ctx).catch(() => null);
      return person && (await charmPeer(ctx.db, ctx.orgId, person, ctx.agentId)) ? [tool] : [];
    },
  };
}
