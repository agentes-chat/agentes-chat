import { sql } from "drizzle-orm";
import { index, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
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
  },
  (t) => [index().on(t.orgId, t.userId)],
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
