import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { users } from "./auth";
import { organizations } from "./tenancy";

/**
 * A voice gadget paired to one person in one organization: a small device with a screen, a microphone and a speaker
 * that talks, for that person, to the agents they may talk to (the built-in right hand first, ADR 0137), each in
 * their own DM with it. Its token (`agg_…`) is
 * stored as SHA-256 only; removing the gadget sets `deleted_at` and its token stops working at once.
 */
export const gadgets = pgTable(
  "gadgets",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** The person it speaks for: messages go into their DM with the agent picked on the gadget. */
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text().notNull(),
    /** What the gadget said about itself: its board and firmware version. */
    model: text().notNull().default(""),
    firmware: text().notNull().default(""),
    /**
     * Its board, as its firmware names it (`waveshare-154`, `spotpear-154-muma`): each board gets its own firmware
     * file. Empty for gadgets that connected before firmware named its board, which were all `waveshare-154`.
     */
    board: text().notNull().default(""),
    tokenHash: text().unique(),
    lastSeenAt: timestamp({ withTimezone: true }),
    deletedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /**
     * Which agents' notices the Charm takes (its Ajustes, sent in `prefs`, ADR 0322): `off`, `urgent` or `all`. Null:
     * it never said (a firmware without notices), which takes none.
     */
    notices: text(),
    /** The Charm is in focus mode: only urgent notices ring there now, the rest wait on it (ADR 0322). */
    focus: boolean().notNull().default(false),
    /** "Resumo ao acordar": the first screen of the day brings the morning card (ADR 0322). */
    morning: boolean().notNull().default(false),
    /**
     * The places that have at least one of the Charm's networks (`casa`, `trabalho`), never the networks themselves.
     * Null: it never said (a firmware without places), which takes no reminder by place.
     */
    places: text().array(),
  },
  (t) => [index().on(t.orgId, t.userId), check("gadgets_notices", sql`${t.notices} in ('off', 'urgent', 'all')`)],
);

/**
 * A person waiting for their Charm: "Connect a Charm" open in the app, from the network it was opened on
 * (`requester_ip`). A Charm that presses "Ask to connect" from that network reaches this person alone, notified to
 * compare the code and accept (ADR 0295). Single use and short lived. It grants nothing by itself.
 */
export const gadgetInvites = pgTable(
  "gadget_invites",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /**
     * The internet the window was opened from, as the server sees it (`publicNetworkOf`): an IPv4 address, or an IPv6
     * one's /64 network.
     */
    requesterIp: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    /** When a Charm asked through it: it works once. */
    usedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.userId, t.createdAt), index().on(t.requesterIp, t.expiresAt)],
);

/**
 * Pairing a gadget, like connecting a computer (ADR 0036 §5): the gadget asks for a code and shows it with a QR code
 * to the confirm page; the person signed in there compares the code and accepts; the gadget polls until it gets its
 * token, once. `device_code` is stored as SHA-256 only. `org_id` and `user_id` are set on confirm.
 */
export const gadgetPairCodes = pgTable(
  "gadget_pair_codes",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid().references(() => organizations.id, { onDelete: "cascade" }),
    userId: text().references(() => users.id, { onDelete: "cascade" }),
    deviceCodeHash: text().notNull().unique(),
    /** 6 characters, normalized (no separator). Unique among pending codes. */
    userCode: text().notNull(),
    /** `pending`, `confirmed`, `denied` or `redeemed` (expiry comes from `expires_at`). */
    status: text().notNull().default("pending"),
    model: text().notNull().default(""),
    firmware: text().notNull().default(""),
    requesterIp: text().notNull().default(""),
    /** The gadget made on confirm; its token is issued when the gadget polls. */
    gadgetId: uuid(),
    /** The invitation the gadget sent: only its person is asked, and only they may accept. */
    inviteId: uuid().references(() => gadgetInvites.id, { onDelete: "set null" }),
    lastPolledAt: timestamp({ withTimezone: true }),
    decidedAt: timestamp({ withTimezone: true }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("gadget_pair_codes_pending_user_code").on(t.userCode).where(sql`${t.status} = 'pending'`),
    index().on(t.requesterIp, t.createdAt),
  ],
);

/**
 * "Call me on the Charm" (ADR 0295): a person told an agent, in their own words, that they are away and it should reach
 * them on their Charm. From `since`, what that agent asks of them (its approvals, questions and choices, its work in
 * the background, its threads and missions included) goes to their Charm too, and stays in the app. It ends when they
 * talk to that agent again anywhere but a Charm (a message after `since` without a Charm's `meta.via`), or when they
 * ask the agent to stop ("voltei") and it turns it off.
 */
export const gadgetReach = pgTable(
  "gadget_reach",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    since: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId, t.agentId] })],
);

/**
 * What a Charm's person said "Entendi" to (ADR 0295): a request that only the app finishes (`open_app`), acknowledged on
 * the Charm and still open in the app. Kept here, not in the server's memory, so a restart or a reconnection never
 * shows it on that Charm again. The newest few hundred per Charm; it grants and decides nothing.
 */
export const gadgetSeen = pgTable(
  "gadget_seen",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    gadgetId: uuid()
      .notNull()
      .references(() => gadgets.id, { onDelete: "cascade" }),
    /** The decision's id as the Charm had it (a message, an approval, a question). */
    decisionId: text().notNull(),
    seenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.gadgetId, t.decisionId] })],
);

/**
 * A reminder an agent set for a person on their Charm ("me lembra às 15h de ligar pro médico", ADR 0295): it rings on
 * the Charm at `at`, with the agent's face and the text, until the person says Ok or snoozes it ten minutes. The server
 * keeps it and sends it to the person's Charms (the nearest few, which the Charm keeps and rings by its own clock, with
 * or without a connection by then); what the person chose there comes back here. `status`: `pending` (waiting for its
 * time, or snoozed), `missed` (it went by without ringing, or rang and nobody stopped it: `missed_why`), `done` (Ok) or
 * `cancelled` (by the agent, or by the person asking it).
 */
export const charmReminders = pgTable(
  "charm_reminders",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    text: text().notNull(),
    /**
     * When it rings: as the agent set it, then moved by each snooze. Null while it waits for a place (`place`): a
     * snooze of one that rang there gives it a time.
     */
    at: timestamp({ withTimezone: true }),
    /** When the agent set it for (a snooze moves `at`, not this); null for one set for a place. */
    setFor: timestamp({ withTimezone: true }),
    /**
     * Where it rings instead of a time (ADR 0322): `casa` or `trabalho`, when the Charm arrives at a network of that
     * place. Only Charms that announced `places` get it.
     */
    place: text(),
    status: text().notNull().default("pending"),
    /** Why it was missed: `off` (the Charm was off at that time), `late` (it reached the Charm after its time), `unanswered`. */
    missedWhy: text(),
    snoozes: integer().notNull().default(0),
    doneAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index().on(t.orgId, t.userId, t.status, t.at),
    check("charm_reminders_place", sql`${t.place} in ('casa', 'trabalho')`),
    check("charm_reminders_rings", sql`${t.at} is not null or ${t.place} is not null`),
  ],
);

/**
 * A notice an agent sent to a person's Charm with `charm_notify` (ADR 0322): the one way an agent reaches the Charm
 * unasked, and only for a person who turned notices on there. It waits here until a Charm of theirs says it was seen
 * (the row is deleted then) or `expires_at` (12 hours), at most 10 per person; every connected Charm whose Ajustes take
 * it gets it at once and again on each connection.
 */
export const charmNotices = pgTable(
  "charm_notices",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    text: text().notNull(),
    /** Rings even in focus and on a Charm that takes only urgent notices. */
    urgent: boolean().notNull().default(false),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId, t.userId, t.createdAt)],
);

/**
 * What a Charm told about its person's day (ADR 0322): arriving at or leaving a place (`place`, `arrived`) and the
 * first screen of the day (`wake`). `at` is when it happened by the Charm's clock, or when it reached the server. Kept
 * 30 days; nothing but the morning card reads them yet.
 */
export const charmEvents = pgTable(
  "charm_events",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    gadgetId: uuid()
      .notNull()
      .references(() => gadgets.id, { onDelete: "cascade" }),
    kind: text().notNull(),
    place: text(),
    arrived: boolean(),
    at: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index().on(t.gadgetId, t.kind, t.at),
    check("charm_events_kind", sql`${t.kind} in ('place', 'wake')`),
    check("charm_events_place", sql`${t.place} in ('casa', 'trabalho')`),
  ],
);

/**
 * A screen an agent showed on a person's Charm (ADR 0321): a list to check off, a card, a step-by-step or named timers.
 * Kept because what the Charm sends back names items by id, maybe days later (back from a market without signal). The
 * newest 20 per person stay; a closed one stays among them, so a Charm that was off hears it closed when it connects.
 */
export const charmViews = pgTable(
  "charm_views",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    /** `list`, `card`, `steps` or `timers`. */
    kind: text().notNull(),
    title: text().notNull(),
    /** What the kind shows, as its frame carries it (items, lines, steps, timers), with the person's changes in. */
    body: jsonb().$type<Record<string, unknown>>().notNull(),
    closedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId, t.userId, t.updatedAt)],
);

/**
 * A conversation a Charm recorded (ADR 0320): its segments go to the speech engines as voice clips but post no message;
 * once it ended and every segment has its words, its minutes are posted as a card in the person's DM with the
 * recording's agent. `key` is the Charm's own id for it, unique per gadget, so frames sent again find the same row.
 */
export const charmRecordings = pgTable(
  "charm_recordings",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    gadgetId: uuid()
      .notNull()
      .references(() => gadgets.id, { onDelete: "cascade" }),
    /** Who posts the minutes, in the person's DM with it. */
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    channelId: uuid().notNull(),
    key: text().notNull(),
    state: text().$type<"live" | "paused" | "ended">().notNull().default("live"),
    /** How many segments the Charm says it recorded (`rec.stop`); null until it stops. */
    segments: integer(),
    startedAt: timestamp({ withTimezone: true }).notNull(),
    endedAt: timestamp({ withTimezone: true }),
    /** Last frame or segment: a recording silent for hours ends by itself. */
    lastActivityAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    recapMessageId: uuid(),
    title: text(),
    summary: text(),
    /** When the Charm was told its minutes were posted (`rec.done`). */
    toldAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex().on(t.gadgetId, t.key),
    index().on(t.state, t.lastActivityAt),
    index().on(t.orgId, t.userId),
    check("charm_recordings_state", sql`${t.state} in ('live', 'paused', 'ended')`),
  ],
);

/**
 * One segment of a Charm's recording (at most 30 s of speech). `held`: over the day's voice limit, its audio kept here
 * (`heldBlobKey`) until a clip may be made; `pending`: a clip waits for its words; `done`: its words are in `text`;
 * `dropped`: nothing could be made of it.
 */
export const charmRecordingSegments = pgTable(
  "charm_recording_segments",
  {
    recordingId: uuid()
      .notNull()
      .references(() => charmRecordings.id, { onDelete: "cascade" }),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    seq: integer().notNull(),
    /** When it was said by the Charm's clock; null when it had none. */
    saidAt: timestamp({ withTimezone: true }),
    /** Where in the recording it starts, as the Charm counted it. */
    offsetMs: integer(),
    durationMs: integer().notNull(),
    state: text().$type<"held" | "pending" | "done" | "dropped">().notNull(),
    clipId: uuid(),
    storageConfigId: uuid(),
    heldBlobKey: text(),
    text: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.recordingId, t.seq] }),
    index().on(t.orgId),
    check("charm_recording_segments_state", sql`${t.state} in ('held', 'pending', 'done', 'dropped')`),
  ],
);
