import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { appGrants } from "./apps";
import { users } from "./auth";
import { channels } from "./chat";
import { organizations } from "./tenancy";

/**
 * External agents (ADR 0281): an agent row (`agents.external`) whose brain lives outside agentes.chat. This row holds
 * how it is reached and how it signs in: its own `/mcp` token for headless clients, and an outgoing wake webhook with a
 * bearer key (a Grok Bot routine's "POST to" and key). Connections made on the consent screen "as this agent" are
 * `app_grants` rows with `agent_id`.
 */
export const externalAgents = pgTable(
  "external_agents",
  {
    agentId: uuid()
      .primaryKey()
      .references(() => agents.id, { onDelete: "cascade" }),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** sha256 of its own `/mcp` token (`agx_…`, shown once). Null: none (OAuth connections still work). */
    tokenHash: text().unique(),
    /** The token's last four characters, to tell which one is in use. */
    tokenHint: text(),
    tokenCreatedAt: timestamp({ withTimezone: true }),
    /** Where a wake is POSTed with `Authorization: Bearer <key>`. Null: no outgoing webhook. */
    webhookUrl: text(),
    /** The bearer key, sealed with the workspace's key (envelope encryption, like every other secret). */
    webhookKeyCiphertext: text(),
    webhookWrappedDataKey: text(),
    webhookKekId: text(),
    /** The key's last four characters, for the settings page. */
    webhookKeyHint: text(),
    /** The last delivery's outcome, for the settings page. */
    webhookLastAt: timestamp({ withTimezone: true }),
    webhookLastError: text(),
    /** Its last call to `/mcp` as itself (any connection), bumped at most once a minute. */
    lastSeenAt: timestamp({ withTimezone: true }),
    /** Its last wake. */
    lastWakeAt: timestamp({ withTimezone: true }),
    createdByUserId: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId)],
);

/**
 * Its inbox: one row per message that woke it (a mention, a DM, a reply in a thread it is in), in the order they came
 * (UUIDv7 ids are the cursor). A wake carries the hop and stretch of the run that handed off to it, so what the agent
 * posts in answer stays within the agents' chain limits. Kept 30 days (`pruneExternalWakes`).
 */
export const externalAgentWakes = pgTable(
  "external_agent_wakes",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    /** The message that woke it (no foreign key: `messages` is partitioned, ADR 0009). */
    messageId: uuid().notNull(),
    channelId: uuid().notNull(),
    /** The thread it was in; null: the conversation's main timeline. */
    threadRootId: uuid(),
    reason: text().$type<"mention" | "dm" | "thread">().notNull(),
    /** Hop of a reply to it (the waking run's), and that run's stretch (ADR 0089). */
    hop: integer().notNull().default(1),
    stretchId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("external_agent_wakes_reason", sql`${t.reason} in ('mention', 'dm', 'thread')`),
    unique().on(t.agentId, t.messageId),
    index().on(t.agentId, t.id),
    index().on(t.createdAt),
    foreignKey({ columns: [t.orgId, t.channelId], foreignColumns: [channels.orgId, channels.id] }).onDelete("cascade"),
  ],
);

/**
 * A webhook subscription to an MCP event (SEP-3415, ADR 0281), made by `events/subscribe` on `/mcp` as an external
 * agent. Its id is derived from its key (principal, url, name, arguments), so a subscribe again refreshes it. Kept in
 * Postgres (several servers deliver), with a finite lifetime the client refreshes; an expired one is swept.
 */
export const mcpEventSubscriptions = pgTable(
  "mcp_event_subscriptions",
  {
    /** `sub_` and 32 hex characters of the sha256 of the key. */
    id: text().primaryKey(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    /** Who subscribed: `grant:<id>` (an OAuth connection as the agent) or `token:<agentId>` (its own token). */
    principal: text().notNull(),
    /** The connection it came from: revoking it ends the subscription. */
    grantId: uuid().references(() => appGrants.id, { onDelete: "cascade" }),
    name: text().notNull(),
    arguments: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    url: text().notNull(),
    /** The client's signing secret (`whsec_…`), sealed with the workspace's key. */
    secretCiphertext: text().notNull(),
    secretWrappedDataKey: text().notNull(),
    secretKekId: text().notNull(),
    /** The secret it replaced, signed with too until `previous_until` (a rotation's grace). */
    previousCiphertext: text(),
    previousWrappedDataKey: text(),
    previousKekId: text(),
    previousUntil: timestamp({ withTimezone: true }),
    /** The endpoint echoed a verification challenge (the anti-flooding handshake). */
    verifiedAt: timestamp({ withTimezone: true }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    /** Delivery suspended after failing for a while; a refresh turns it on again. */
    active: boolean().notNull().default(true),
    lastDeliveryAt: timestamp({ withTimezone: true }),
    /** A category (`timeout`, `http_4xx`…), never the endpoint's own answer. */
    lastError: text(),
    failedSince: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.agentId), index().on(t.principal), index().on(t.expiresAt)],
);
